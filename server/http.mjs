import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { uploadVideo } from './video.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, extname, resolve } from 'node:path'
import { scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { random, check, digest, worker } from './store.mjs'
import { routeAgent } from './agents.mjs'
import { workspaceProviders } from './workspace.mjs'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}
const fileRoot = new URL('../dist/', import.meta.url)
const safeEqual = (a, b) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)))
const hashPassword = promisify(scrypt)
const hashOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }

async function serveMedia(store, id, req, res) {
  const { size, mime } = store.mediaInfo(id)
  let start = 0,
    end = size - 1
  const range = req.headers.range
  res.setHeader('Accept-Ranges', 'bytes')
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
    if (match?.[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]))
    else start = size
    if (start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size })
      return res.end()
    }
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  res.writeHead(range === undefined ? 200 : 206, {
    'Content-Type': mime,
    'Content-Length': end - start + 1,
  })
  if (req.method === 'HEAD') return res.end()
  await pipeline(store.mediaRange(id, mime, start, end), res)
}

function ownerAuth(store, origin, ownerPassword) {
  if (!store.live) return { required: () => false }
  const local = /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin)
  if (ownerPassword != null) {
    check(ownerPassword.length >= 20, 'Use an owner password with at least 20 characters')
    // Mark the workspace even if no accounts have been added. Removing the
    // password file setting must never re-enable initial enrollment.
    store.run("INSERT OR REPLACE INTO config VALUES('owner','file')")
    return { required: () => false, verify: (password) => safeEqual(password, ownerPassword) }
  }
  check(local, 'An HTTPS deployment requires OWNER_PASSWORD_FILE')
  const read = () => store.get("SELECT value FROM config WHERE name='owner'")?.value
  const required = () => read() === 'pending'
  // Earlier versions used an external password. Missing records fail closed.
  check(required() || read()?.startsWith('scrypt:'), 'Restore OWNER_PASSWORD_FILE for this workspace')
  async function derive(password, salt) {
    const hash = await hashPassword(password, salt, 32, hashOptions)
    return 'scrypt:' + salt + ':' + hash.toString('base64url')
  }
  return {
    required,
    async setup(password) {
      check(required(), 'Owner is already configured', 409)
      check(password.trim().length >= 20, 'Use an owner password with at least 20 characters')
      const record = await derive(password, random())
      const result = store.run("UPDATE config SET value=? WHERE name='owner' AND value='pending'", record)
      check(result.changes === 1, 'Owner is already configured', 409)
    },
    async verify(password) {
      const record = read()
      if (!record?.startsWith('scrypt:')) return false
      return safeEqual(record, await derive(password, record.split(':')[1]))
    },
  }
}
export function createApp({
  store,
  folder,
  origin,
  ownerPassword,
  paused: pauseOverride,
  providers: customProviders,
  env = process.env,
}) {
  const sessions = new Map(),
    flows = new Map(),
    limits = new Map()
  const secure = new URL(origin).protocol === 'https:'
  const { providers, saveX } = workspaceProviders(store, env, customProviders)
  const deliveryLocked = pauseOverride !== undefined
  let paused =
    pauseOverride ??
    (store.live && store.get("SELECT value FROM config WHERE name='delivery'")?.value !== 'enabled')
  const isPaused = () => paused
  const tick = worker(store, providers, isPaused)
  const callback = (p) => origin + '/oauth/' + p + '/callback'
  let uploading = false
  const live = store.live
  const owner = ownerAuth(store, origin, ownerPassword)
  function limit(key, n) {
    const old = limits.get(key)
    const entry = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60000 }
    limits.set(key, entry)
    check(++entry.count <= n, 'Slow down and try again in a minute', 429)
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    )
    const send = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const redirect = (url) => {
      res.writeHead(303, { Location: url })
      res.end()
    }
    try {
      check(req.headers.host === new URL(origin).host, 'Invalid host', 403)
      check(!req.headers.origin || req.headers.origin === origin, 'Invalid origin', 403)
      const url = new URL(req.url, origin),
        path = url.pathname,
        method = req.method,
        media = /^\/api\/media\/(\d+)$/.exec(path),
        read = method === 'GET' || (media && method === 'HEAD')
      check(url.origin === origin, 'Invalid request', 403)
      if (read && (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path) || ['/', '/icon.svg'].includes(path))) {
        const name = path === '/' ? 'index.html' : path.slice(1)
        const file = readFileSync(new URL(name, fileRoot))
        res.writeHead(200, { 'Content-Type': types[extname(name)] || 'application/octet-stream' })
        return res.end(file)
      }
      const external = path.startsWith('/v2/')
      const auth = req.headers.authorization
      const session = (req.headers.cookie || '').match(/(?:^|; *)pd_session=([\w-]+)/)?.[1]
      const loggedIn = !live || sessions.get(session) > Date.now()
      let agent
      if (external) {
        check(auth?.startsWith('Bearer '), 'Agent token required', 401)
        agent = store.agent(auth.slice(7))
        limit('a' + agent.id, 120)
      } else {
        check(!auth, 'Owner session required', 403)
        if (!read)
          check(
            method === 'POST' && req.headers.origin === origin && req.headers['x-postdesk'] === 'owner',
            'Owner action required',
            403,
          )
        if (!['/api/login', '/api/setup'].includes(path))
          check(loggedIn, 'Sign in to your workspace', 401)
      }
      if (
        method === 'POST' &&
        (path === '/api/media' || path === '/v2/media') &&
        /^video\/mp4(?:;|$)/i.test(req.headers['content-type'] || '')
      ) {
        store.checkVideoGrant(agent)
        check(!uploading, 'A video upload is already in progress. Try again shortly.', 429)
        uploading = true
        try {
          const result = await uploadVideo(req, folder, (fd, size) => {
            if (external) agent = store.agent(auth.slice(7))
            else check(!live || sessions.get(session) > Date.now(), 'Session expired', 401)
            return store.insertVideo(fd, size, agent)
          })
          return send(result)
        } finally {
          uploading = false
        }
      }
      let body = {}
      if (!read) {
        check(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''), 'JSON required', 415)
        const chunks = []
        let size = 0
        for await (const part of req) {
          size += part.length
          check(size <= (path.endsWith('/media') ? 6800000 : 1000000), 'Payload too large', 413)
          chunks.push(part)
        }
        try {
          body = JSON.parse(Buffer.concat(chunks))
        } catch {
          check(false, 'Invalid JSON', 400)
        }
        check(body && typeof body === 'object' && !Array.isArray(body), 'Expected a JSON object', 400)
      }
      if (external) {
        agent = store.agent(auth.slice(7))
        if (path === '/v2/media' && method === 'POST') return send(await store.media(body, agent))
        return send(
          await routeAgent({
            method,
            url,
            body,
            agent,
            store,
            idempotencyKey: req.headers['idempotency-key'],
          }),
        )
      }
      if (path === '/api/setup' && read) return send({ required: owner.required() })
      if ((path === '/api/login' || path === '/api/setup') && !read && live) {
        limit('login', 8)
        check(typeof body.password === 'string', 'Enter the owner password', 401)
        if (path === '/api/setup') {
          check(owner.required(), 'Owner is already configured', 409)
          check(
            req.socket.remoteAddress === '127.0.0.1' &&
              !req.headers.forwarded &&
              !Object.keys(req.headers).some((name) => name.startsWith('x-forwarded-')),
            'Initial setup requires a direct connection on this computer',
            403,
          )
          await owner.setup(body.password)
        } else check(await owner.verify(body.password), 'Incorrect password', 401)
        const key = random()
        sessions.set(key, Date.now() + 12 * 3600000)
        res.setHeader(
          'Set-Cookie',
          'pd_session=' +
            key +
            '; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200' +
            (secure ? '; Secure' : ''),
        )
        return send({ ok: true })
      }
      if (path === '/api/logout' && !read) {
        sessions.delete(session)
        res.setHeader('Set-Cookie', 'pd_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax')
        return send({ ok: true })
      }
      const oauth = /^\/oauth\/(x|linkedin)\/callback$/.exec(path)
      if (oauth && read && live) {
        const state = url.searchParams.get('state'),
          flow = flows.get(state),
          code = url.searchParams.get('code')
        flows.delete(state)
        check(
          flow && flow.session === session && flow.platform === oauth[1] && flow.until > Date.now(),
          'Connection expired. Start again.',
          403,
        )
        if (!code) return redirect('/?connection=cancelled')
        try {
          const { identity, tokens } = await providers.exchange({ ...flow, code })
          check(sessions.get(session) > Date.now(), 'Session expired', 403)
          if (flow.expected && flow.expected.toLowerCase() !== identity.handle.toLowerCase())
            return redirect('/?connection=mismatch')
          store.connect(flow.platform, identity, tokens)
        } catch {
          return redirect('/?connection=failed')
        }
        return redirect('/?connection=success')
      }
      if (path === '/api/state' && read)
        return send({
          live,
          paused,
          deliveryLocked,
          canSetX: !!saveX,
          accounts: store.accounts(),
          removedBrowsers: store.accounts(true),
          agents: store.agents(),
          drafts: store.drafts(),
          zone: store.zone,
          media: store.all('SELECT id,mime,alt FROM media'),
          events: store.all('SELECT * FROM events ORDER BY id DESC LIMIT 200'),
          providers: Object.fromEntries(
            ['x', 'linkedin'].map((p) => [
              p,
              { configured: live && providers.configured(p), callback: callback(p) },
            ]),
          ),
          replies: store.replies,
          quotes: store.quotes,
        })
      if (media && read) return await serveMedia(store, Number(media[1]), req, res)
      const avatar = /^\/api\/photos\/([1-9]\d*)$/.exec(path)
      if (read && avatar) {
        const row = store.get(
          'SELECT bytes FROM accountPhotos WHERE account=? AND revision=?',
          Number(avatar[1]),
          url.searchParams.get('v'),
        )
        check(row, 'Profile photo unavailable', 404)
        res.writeHead(200, { 'Content-Type': 'image/webp' })
        return res.end(row.bytes)
      }
      if (read && path === '/api/slot') {
        const ids = (url.searchParams.get('ids') || '').split(',').map(Number)
        ids.forEach((i) => store.account(i))
        return send({ at: store.nextSlot(ids) })
      }
      if (!read) {
        const { id, version, action, at, platform } = body
        if (path === '/api/media') return send(await store.media(body))
        if (path === '/api/create') return send(store.create(body.data))
        if (path === '/api/save') return send(store.update(id, body.data, version))
        if (path === '/api/handoff') return send(store.handoff(id, version))
        if (path === '/api/change') {
          check(!paused || action !== 'approve', 'Publishing paused by the operator', 409)
          if (action === 'purge') return send(store.purgeDraft(id, version))
          const changed = store.change(id, version, action, at)
          if (action === 'approve' && at === 'now') await tick()
          return send(store.draft(changed.id))
        }
        if (path === '/api/slots') {
          store.slots(id, body.slots)
          return send({ ok: true })
        }
        if (path === '/api/grant') {
          const token = random(),
            dir = join(folder, 'agents')
          mkdirSync(dir, { recursive: true, mode: 0o700 })
          const file = store.tx(() => {
            const id = store.grant(body.name, body.accountIds, token)
            const path = resolve(dir, 'agent-' + id + '-' + random().slice(0, 6) + '.key')
            writeFileSync(path, token, { mode: 0o600, flag: 'wx' })
            return path
          })
          return send({ file })
        }
        if (path === '/api/revoke') {
          store.revoke(id)
          return send({ ok: true })
        }
        if (path === '/api/remove-browser')
          return send(store.removeBrowser(id, body.destination, body.reviewed))
        if (path === '/api/x-app') {
          check(live && saveX, 'X credentials are managed by the server.', 403)
          check(
            !store.get("SELECT 1 FROM drafts WHERE status IN ('scheduled','sending')"),
            'Finish or cancel queued delivery before changing the X app.',
            409,
          )
          saveX(body)
          for (const [key, flow] of flows) if (flow.platform === 'x') flows.delete(key)
          return send({ ok: true })
        }
        if (path === '/api/delivery') {
          check(live && !deliveryLocked, 'Delivery is managed by the server.', 403)
          check(typeof body.enabled === 'boolean', 'Choose a delivery setting')
          if (body.enabled) {
            check(
              store.accounts().some((a) => a.method === 'api' && providers.configured(a.platform)),
              'Connect an API profile first.',
              409,
            )
            check(
              !store.get("SELECT 1 FROM drafts WHERE status IN ('scheduled','sending')"),
              'Review and cancel queued deliveries before enabling the worker.',
              409,
            )
          }
          store.run(
            "INSERT OR REPLACE INTO config VALUES('delivery',?)",
            body.enabled ? 'enabled' : 'paused',
          )
          paused = !body.enabled
          return send({ paused })
        }
        if (path === '/api/connect') {
          check(['x', 'linkedin'].includes(platform), 'Choose a network')
          if (!live) {
            check(
              typeof body.name === 'string' && body.name.trim() && body.name.length <= 60,
              'Enter a name',
            )
            const handle =
              platform === 'x' ? '@' + String(body.handle).trim().replace(/^@/, '') : body.name.trim()
            check(platform !== 'x' || /^@[a-zA-Z0-9_]{1,15}$/.test(handle), 'Use a valid X handle')
            check(
              !store
                .accounts()
                .some((a) => a.platform === platform && a.handle.toLowerCase() === handle.toLowerCase()),
              'That profile is already in the demo',
            )
            return send({ id: store.connect(platform, { id: handle, name: body.name.trim(), handle }) })
          }
          const connection = body.method ?? 'api'
          if (platform === 'x' && connection === 'browser')
            return send({ id: store.addBrowser(body.name, body.handle) })
          check(connection === 'api', 'Choose a valid connection method')
          check(providers.configured(platform), 'Configure the provider first')
          const expected =
            platform === 'x' && body.browserId != null ? store.account(body.browserId) : null
          if (expected) check(expected.method === 'browser', 'Select a browser profile')
          const state = random(),
            flow = {
              expected: expected?.handle,
              session,
              platform,
              redirectUri: callback(platform),
              verifier: random(),
              until: Date.now() + 600000,
            }
          const link = providers.authorize({ ...flow, state })
          flows.set(state, flow)
          return send({ link })
        }
      }
      check(false, 'Not found', 404)
    } catch (err) {
      if (res.headersSent || res.destroyed) return res.destroy()
      const known = Number.isInteger(err.status) && err.status >= 400 && err.status < 500
      send(
        { error: known ? err.message : 'Request failed. Check the server configuration.' },
        known ? err.status : 500,
      )
    }
  })
  const cleanup = () => {
    try {
      store.purgeExpired()
    } catch {
      console.error('Trash cleanup failed. Check workspace storage before the next sweep.')
    }
    for (const map of [flows, sessions, limits])
      for (const [key, value] of map) if ((value.until ?? value) < Date.now()) map.delete(key)
  }
  cleanup()
  const timer = setInterval(cleanup, 60000)
  timer.unref()
  server.on('close', () => clearInterval(timer))
  return { server, tick, isPaused }
}
