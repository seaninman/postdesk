import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { uploadVideo } from './video.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, extname, resolve } from 'node:path'
import { scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { random, check, digest } from './core.mjs'
import { createRouter } from './router.mjs'
import { Readable } from 'node:stream'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.zip': 'application/zip',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}
const fileRoot = new URL('../dist/', import.meta.url)
const safeEqual = (a, b) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)))
const hashPassword = promisify(scrypt)
const hashOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }

function serveMedia(store, id, req) {
  const { size, mime } = store.mediaInfo(id)
  let start = 0,
    end = size - 1
  const range = req.headers.range
  const headers = { 'Accept-Ranges': 'bytes' }
  if (mime === 'application/pdf') headers['Content-Disposition'] = 'attachment; filename="postdesk.pdf"'
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
    if (match?.[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]))
    else start = size
    if (start > end) {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': 'bytes */' + size },
      })
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  const body =
    req.method === 'HEAD'
      ? null
      : Readable.toWeb(Readable.from(store.mediaRange(id, mime, start, end), { objectMode: false }))
  return new Response(body, {
    status: range === undefined ? 200 : 206,
    headers: {
      ...headers,
      'Content-Type': mime,
      'Content-Length': String(end - start + 1),
    },
  })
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
  paused,
  providers,
  env = process.env,
}) {
  const app = createRouter({
    store,
    origin,
    paused,
    providers,
    env,
    owner: ownerAuth(store, origin, ownerPassword),
    serveAsset(name) {
      const file = readFileSync(new URL(name, fileRoot))
      return new Response(file, {
        headers: { 'Content-Type': types[extname(name)] || 'application/octet-stream' },
      })
    },
    serveMedia: (id, req) => serveMedia(store, id, req),
    uploadVideo: (req, agent, recheck) =>
      uploadVideo(req, folder, (fd, size) => store.insertVideo(fd, size, recheck())),
    saveGrant({ name, accountIds }) {
      const token = random(),
        dir = join(folder, 'agents')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const file = store.tx(() => {
        const id = store.grant(name, accountIds, token)
        const path = resolve(dir, 'agent-' + id + '-' + random().slice(0, 6) + '.key')
        writeFileSync(path, token, { mode: 0o600, flag: 'wx' })
        return path
      })
      return { file }
    },
  })
  const server = createServer(async (req, res) => {
    try {
      const response = await app.route({
        headers: req.headers,
        method: req.method,
        url: req.url,
        raw: req,
        body: req.iterator({ destroyOnReturn: false }),
        localSetup:
          req.socket.remoteAddress === '127.0.0.1' &&
          !req.headers.forwarded &&
          !Object.keys(req.headers).some((name) => name.startsWith('x-forwarded-')),
      })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) await pipeline(response.body, res)
      else res.end()
    } catch {
      res.destroy()
    }
  })
  app.cleanup()
  const timer = setInterval(() => {
    app.cleanup()
    app.syncAnalytics().catch(() => console.error('Could not check the analytics schedule.'))
    app.syncBalance().catch(() => console.error('Could not check the X credit schedule.'))
  }, 60000)
  const delivery = setInterval(
    () => app.syncWebhooks().catch(() => console.error('Webhook delivery deferred')),
    5000,
  )
  delivery.unref()
  server.on('close', () => clearInterval(delivery))
  timer.unref()
  server.on('close', () => clearInterval(timer))
  return { server, tick: app.tick, isPaused: app.isPaused }
}
