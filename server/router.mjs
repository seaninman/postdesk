import { hostedMcp } from './hosted-mcp.mjs'
import { setScheduleAccess } from './agent-schedule.mjs'
import { suggestions } from './suggestions.mjs'
import { webhooks } from './webhooks.mjs'
import { linkedInPages } from './linkedin-pages.mjs'
import { linkedInAnalytics } from './linkedin-analytics.mjs'
import { review } from './review.mjs'
import { publicReplies } from './reply-preview.mjs'
import { Buffer } from 'node:buffer'
import { random, check, digest, worker } from './core.mjs'
import { setPublishing } from './auto-publish.mjs'
import { routeAgent } from './agents.mjs'
import { analyticsMeter } from './analytics.mjs'
import { usageMeter } from './usage.mjs'
import { workspaceProviders } from './workspace.mjs'

export const securityHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob: https://pbs.twimg.com/profile_images/ https://pbs.twimg.com/media/ https://pbs.twimg.com/ext_tw_video_thumb/ https://pbs.twimg.com/amplify_video_thumb/ https://pbs.twimg.com/tweet_video_thumb/; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
}

export function createRouter({
  store,
  origin,
  owner,
  env,
  paused: pauseOverride,
  providers: customProviders,
  sessions = new Map(),
  flows = new Map(),
  limits = new Map(),
  saveGrant,
  uploadVideo,
  serveMedia,
  serveAsset,
  immediate = true,
}) {
  const websiteAnalytics = !!store.live && typeof env?.WEBSITE_REPORTS?.fetch === 'function'
  const publicReply = publicReplies()
  const checking = new Set()
  store.checksEnabled = store.live && env?.X_REPLY_CHECKS === 'true'
  const secure = new URL(origin).protocol === 'https:'
  const hooks = (store.webhooks = webhooks(store, env))
  const usage = usageMeter(store)
  const { providers, saveX, saveLinkedIn } = workspaceProviders(store, env, customProviders, usage.record)
  const analytics = analyticsMeter(store, providers, usage.record)
  const pages = linkedInPages(store, providers.linkedInPage, origin, flows)
  const insights = linkedInAnalytics(store, providers.linkedInMetrics, origin, flows)
  const deliveryLocked = pauseOverride !== undefined
  let linkedInRevision = 0
  let paused =
    pauseOverride ??
    (store.live && store.get("SELECT value FROM config WHERE name='delivery'")?.value !== 'enabled')
  const isPaused = () => paused
  const tick = worker(store, providers, isPaused)
  const callback = (p) => origin + '/oauth/' + p + '/callback'
  let uploading = false
  const live = store.live
  const sessionId = (key) => digest(JSON.stringify([origin, owner.revision, key]))
  function limit(key, n) {
    const old = limits.get(key)
    const entry = old?.until > Date.now() ? old : { count: 0, until: Date.now() + 60000 }
    entry.count++
    limits.set(key, entry)
    check(entry.count <= n, 'Slow down and try again in a minute', 429)
  }
  async function route(req) {
    let response
    try {
      response = await dispatch(req)
    } catch (err) {
      const known = Number.isInteger(err.status) && err.status >= 400 && err.status < 500
      response = Response.json(
        { error: known ? err.message : 'Request failed. Check the server configuration.' },
        { status: known ? err.status : 500 },
      )
    }
    for (const [name, value] of Object.entries(securityHeaders)) response.headers.set(name, value)
    return response
  }
  async function dispatch(req) {
    const headers = new Headers()
    const send = (data, status = 200) => Response.json(data, { status, headers })
    const redirect = (url) => new Response(null, { status: 303, headers: { Location: url } })
    check(req.headers.host === new URL(origin).host, 'Invalid host', 403)
    check(!req.headers.origin || req.headers.origin === origin, 'Invalid origin', 403)
    const url = new URL(req.url, origin),
      path = url.pathname,
      method = req.method,
      media = /^\/api\/media\/(\d+)$/.exec(path),
      read = method === 'GET' || (media && method === 'HEAD')
    check(url.origin === origin, 'Invalid request', 403)
    if (
      serveAsset &&
      read &&
      (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(path) || ['/', '/icon.svg'].includes(path))
    ) {
      const name = path === '/' ? 'index.html' : path.slice(1)
      return serveAsset(name)
    }
    const external = path.startsWith('/v2/')
    const auth = req.headers.authorization
    const session = sessionId((req.headers.cookie || '').match(/(?:^|; *)pd_session=([\w-]+)/)?.[1])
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
      if (!['/api/login', '/api/setup'].includes(path)) check(loggedIn, 'Sign in to your workspace', 401)
    }
    function recheck() {
      if (external) return store.agent(auth.slice(7))
      check(!live || sessions.get(session) > Date.now(), 'Session expired', 401)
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
        return send(await uploadVideo(req.raw, agent, recheck))
      } finally {
        uploading = false
      }
    }
    if (path === '/v2/mcp' && method !== 'POST')
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })
    let body = {}
    if (!read) {
      check(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''), 'JSON required', 415)
      const chunks = []
      let size = 0
      for await (const part of req.body) {
        size += part.length
        check(
          size <= (path.endsWith('/media') || path === '/v2/mcp' ? 6800000 : 1000000),
          'Payload too large',
          413,
        )
        chunks.push(part)
      }
      try {
        body = JSON.parse(Buffer.concat(chunks))
      } catch {
        check(false, 'Invalid JSON', 400)
      }
      check(body && typeof body === 'object' && !Array.isArray(body), 'Expected a JSON object', 400)
    }
    if (!read && !external && !['/api/login', '/api/setup'].includes(path)) recheck()
    if (external) {
      agent = recheck()
      if (path === '/v2/mcp')
        return hostedMcp({ url, body, headers: req.headers, store, recheck, isPaused })
      if (path === '/v2/media' && method === 'POST') return send(await store.media(body, agent, recheck))
      return send(
        await routeAgent({
          method,
          url,
          body,
          agent,
          store,
          paused,
          idempotencyKey: req.headers['idempotency-key'],
        }),
      )
    }
    if (path === '/api/webhooks') return send(read ? hooks.status() : hooks.update(body))
    if (path === '/api/suggestions')
      return send(suggestions(store, Number(url.searchParams.get('id')), method, body))
    if (path === '/api/review')
      return send(
        review(
          store,
          Number(url.searchParams.get('id')),
          method,
          body,
          null,
          url.searchParams.get('revision'),
        ),
      )
    if (path === '/api/check-reply' && !read) {
      check(store.checksEnabled, 'Reply checks disabled', 403)
      const { draftId, id, accountId, version } = body
      check(
        Number.isSafeInteger(draftId) &&
          Number.isSafeInteger(accountId) &&
          typeof id === 'string' &&
          body.confirmPaid === true,
        'Confirm the X lookup first',
      )
      const verify = () => {
        recheck()
        const d = store.draft(draftId)
        check(
          d.version === version &&
            ['draft', 'manual'].includes(d.status) &&
            d.targets.some((t) => t.accountId === accountId && t.replyTo === id),
          'Reply changed. Review the current draft.',
          409,
        )
      }
      verify()
      const a = store.get(
        "SELECT * FROM accounts WHERE id=? AND method='api' AND platform='x'",
        accountId,
      )
      check(a, 'Connect the X account first.')
      const cached = store.replyCheck(accountId, id)
      if (cached) return send({ eligible: cached.eligible })
      const key = accountId + ':' + id
      check(!checking.has(key), 'Already checking this post', 409)
      limit('check-reply', 12)
      checking.add(key)
      try {
        const tokens = await store.tokensFor(a, providers)
        verify()
        const result = await providers.checkReply({ id, remote: a.remote, tokens })
        verify()
        check(result?.preview?.id === id, 'No public post returned. Use Reply on X.')
        store.cacheReply(accountId, id, result)
        return send({ eligible: result.eligible })
      } catch (err) {
        if (err.uncertain === false) check(false, err.message, 422)
        throw err
      } finally {
        checking.delete(key)
      }
    }
    if (path === '/api/reply-preview' && !read) {
      check(
        live && Number.isSafeInteger(body.draftId) && typeof body.id === 'string',
        'Invalid reference',
        404,
      )
      const linked = () =>
        store
          .draft(body.draftId)
          .targets.find(
            (t) => t.replyTo === body.id && (!body.accountId || t.accountId === body.accountId),
          )
      const target = linked()
      check(target, 'Reply target changed', 409)
      const cached = store.replyCheck(target.accountId, body.id)
      if (cached) return send({ preview: cached.preview })
      limit('reply-preview', 90)
      const preview = await publicReply(body.id)
      recheck()
      check(linked(), 'Reply target changed', 409)
      return send({ preview })
    }
    if (path === '/api/setup' && read) return send({ required: owner.required() })
    if ((path === '/api/login' || path === '/api/setup') && !read && live) {
      limit('login', 8)
      check(typeof body.password === 'string', 'Enter the owner password', 401)
      if (path === '/api/setup') {
        check(owner.required(), 'Owner is already configured', 409)
        check(req.localSetup, 'Initial setup requires a direct connection on this computer', 403)
        await owner.setup(body.password)
      } else check(await owner.verify(body.password), 'Incorrect password', 401)
      const key = random()
      sessions.set(sessionId(key), Date.now() + 12 * 3600000)
      headers.set(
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
      headers.set('Set-Cookie', 'pd_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax')
      return send({ ok: true })
    }
    if (read && path === '/oauth/linkedin-page/callback') {
      const connected = await pages.finish(url, session, recheck)
      return redirect('/?connection=' + (connected ? 'success' : 'linkedin-page'))
    }
    if (path === '/api/linkedin-page' && !read) {
      limit('linkedin-page', 6)
      return send(pages.start(body, session))
    }
    if (read && path === '/oauth/linkedin-analytics/callback') {
      const id = await insights.finish(url, session, recheck)
      return redirect('/?connection=insights&member=' + (id || 'failed'))
    }
    if (path === '/api/linkedin-analytics') {
      if (read)
        return send(
          insights.report(
            Number(url.searchParams.get('accountId')),
            Number(url.searchParams.get('days') ?? 30),
          ),
        )
      if (body.action === 'connect') limit('linkedin-insights', 6)
      const result = await insights.update(body, session, recheck)
      recheck()
      return send(result)
    }
    const oauth = /^\/oauth\/(x|linkedin)\/callback$/.exec(path)
    if (oauth && read && live) {
      const state = digest(url.searchParams.get('state') || ''),
        flow = flows.get(state),
        code = url.searchParams.get('code')
      flows.delete(state)
      check(
        flow && flow.session === session && flow.platform === oauth[1] && flow.until > Date.now(),
        'Connection expired. Start again.',
        403,
      )
      if (!code) {
        if (
          flow.platform === 'linkedin' &&
          ['invalid_scope', 'unauthorized_scope_error', 'invalid_redirect_uri'].includes(
            url.searchParams.get('error'),
          )
        )
          return redirect('/?connection=linkedin-setup')
        return redirect('/?connection=cancelled')
      }
      try {
        const revision = linkedInRevision
        const { identity, tokens } = await providers.exchange({ ...flow, code })
        if (flow.platform === 'linkedin' && revision !== linkedInRevision)
          return redirect('/?connection=linkedin-setup')
        check(sessions.get(session) > Date.now(), 'Session expired', 403)
        if (flow.expected && flow.expected.toLowerCase() !== identity.handle.toLowerCase())
          return redirect('/?connection=mismatch')
        if (flow.member && flow.member !== identity.id) return redirect('/?connection=linkedin-mismatch')
        store.connect(flow.platform, identity, tokens)
      } catch {
        return redirect(
          flow.platform === 'linkedin' ? '/?connection=linkedin-setup' : '/?connection=failed',
        )
      }
      return redirect('/?connection=success')
    }
    if (path === '/api/website-analytics') {
      check(websiteAnalytics && read, 'Website analytics unavailable', 404)
      const days = Number(url.searchParams.get('days') ?? '30')
      check([7, 30, 90].includes(days), 'Choose a 7, 30 or 90 day report.', 400)
      // Use the private service binding without forwarding owner cookies or credentials.
      const response = await env.WEBSITE_REPORTS.fetch('https://reports.internal/report?days=' + days)
      check(response.ok, 'Report unavailable', 502)
      const report = await response.json()
      recheck()
      return send(report)
    }
    if (path === '/api/analytics') {
      if (read) {
        const report = analytics.report({
          days: Number(url.searchParams.get('days') ?? 30),
          accountId: url.searchParams.has('accountId') ? Number(url.searchParams.get('accountId')) : null,
        })
        // Plan requests the combined account-keyed suggestion map with no filters.
        if (!url.search) Object.assign(report.suggestedTimes, insights.suggestedTimes())
        return send(report)
      }
      await analytics.update(body, recheck)
      recheck()
      return send(analytics.summary())
    }
    if (path === '/api/usage') {
      if (read) return send(usage.history())
      if (body.action === 'refresh') {
        const result = await usage.refresh(providers, body, recheck)
        recheck()
        return send(result)
      }
      return send(usage.update(body))
    }
    if (path === '/api/state' && read)
      return send({
        live,
        paused,
        deliveryLocked,
        mediaLimits: store.mediaLimits,
        mediaUsed: store.mediaLimits
          ? store.get('SELECT coalesce(sum(size),0) AS used FROM media WHERE key IS NULL').used
          : undefined,
        mediaEnabled: store.mediaEnabled ?? true,
        ...(websiteAnalytics && { websiteAnalytics: true }),
        canSetX: !!saveX,
        canSetLinkedIn: !!saveLinkedIn,
        usage: usage.summary(),
        accounts: store.accounts(),
        removedBrowsers: store.accounts(true),
        agents: store.agents(),
        drafts: store.drafts(),
        suggested: store
          .all(
            'SELECT s.draft FROM draftSuggestions s JOIN drafts d ON d.id=s.draft AND d.version=s.version WHERE s.proposal IS NOT NULL',
          )
          .map((r) => r.draft),
        launches: store.all('SELECT * FROM launchLinks ORDER BY root,delay,child'),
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
        conversations: Object.fromEntries(
          store
            .all(
              'SELECT draft,count(*) AS n FROM draftComments WHERE parent IS NULL AND resolved=0 GROUP BY draft',
            )
            .map((r) => [r.draft, r.n]),
        ),
        replyExpiry: store.checksEnabled
          ? Object.fromEntries(
              store
                .all(
                  'SELECT account,post,expires FROM replyChecks WHERE eligible=1 AND expires>?',
                  Date.now(),
                )
                .map((r) => [r.account + ':' + r.post, r.expires]),
            )
          : {},
        replyChecks: store.checksEnabled
          ? Object.fromEntries(
              store
                .all('SELECT account,post,eligible FROM replyChecks WHERE expires>?', Date.now())
                .map((r) => [r.account + ':' + r.post, Boolean(r.eligible)]),
            )
          : null,
        quotes: store.quotes,
      })
    if (media && read) return serveMedia(Number(media[1]), req.raw)
    const avatar = /^\/api\/photos\/([1-9]\d*)$/.exec(path)
    if (read && avatar) {
      const row = store.get(
        'SELECT bytes FROM accountPhotos WHERE account=? AND revision=?',
        Number(avatar[1]),
        url.searchParams.get('v'),
      )
      check(row, 'Profile photo unavailable', 404)
      const first = new Uint8Array(row.bytes)[0]
      const mime = first === 0xff ? 'image/jpeg' : first === 0x89 ? 'image/png' : 'image/webp'
      return new Response(row.bytes, { headers: { 'Content-Type': mime } })
    }
    if (read && path === '/api/slot') {
      const ids = (url.searchParams.get('ids') || '').split(',').map(Number)
      ids.forEach((i) => store.account(i))
      return send({ at: store.nextSlot(ids) })
    }
    if (!read) {
      const { id, version, action, at, platform } = body
      if (path === '/api/media') return send(await store.media(body, undefined, recheck))
      if (path === '/api/calendar') return send(store.calendar(body, session, paused))
      if (path === '/api/create') return send(store.create(body.data))
      if (path === '/api/save') return send(store.update(id, body.data, version))
      if (path === '/api/handoff') return send(store.handoff(id, version))
      if (path === '/api/change') {
        check(
          !paused || !['approve', 'reschedule'].includes(action),
          'Publishing paused by the operator',
          409,
        )
        if (action === 'purge') return send(store.purgeDraft(id, version))
        const changed = store.change(id, version, action, at)
        if (immediate && action === 'approve' && at === 'now') await tick()
        return send(store.draft(changed.id))
      }
      if (path === '/api/slots') {
        store.slots(id, body.slots, body.weeklySlots)
        return send({ ok: true })
      }
      if (path === '/api/linkedin-photo') {
        check(live && Number.isSafeInteger(id), 'Choose a connected LinkedIn member.')
        const profile = () =>
          store.get(
            "SELECT * FROM accounts WHERE id=? AND platform='linkedin' AND method='api' AND remote NOT LIKE 'organization:%'",
            id,
          )
        const account = profile()
        check(account, 'Connect the LinkedIn profile first.')
        limit('linkedin-photo', 6)
        try {
          const tokens = await store.tokensFor(account, providers)
          recheck()
          const photo = await providers.refreshLinkedInPhoto({ remote: account.remote, tokens })
          recheck()
          check(profile()?.remote === account.remote, 'Account changed. Refresh your settings.', 409)
          check(photo, 'No supported photo available from LinkedIn. Your existing picture is unchanged.')
          store.savePhoto(id, photo)
          return send({ ok: true })
        } catch (err) {
          if (err.uncertain === false) check(false, err.message, 422)
          throw err
        }
      }
      if (path === '/api/linkedin-drafts') return send(store.linkedInDraftAccess(body))
      if (path === '/api/agent-schedule') return send(setScheduleAccess(store, body))
      if (path === '/api/grant') return send(saveGrant(body))
      if (path === '/api/agent-publishing') return send(setPublishing(store, body))
      if (path === '/api/revoke') {
        store.revoke(id)
        return send({ ok: true })
      }
      if (path === '/api/remove-browser')
        return send(store.removeBrowser(id, body.destination, body.reviewed))
      if (path === '/api/linkedin-app') {
        check(live && saveLinkedIn, 'LinkedIn credentials are managed by the server.', 403)
        check(
          !store.get(`SELECT 1 FROM drafts d, json_each(d.data,'$.targets') t
          JOIN accounts a ON a.id=json_extract(t.value,'$.accountId')
          WHERE a.platform='linkedin' AND a.remote NOT LIKE 'organization:%' AND d.status IN ('scheduled','sending','waiting') LIMIT 1`),
          'Finish or cancel queued LinkedIn posts before changing the LinkedIn app.',
          409,
        )
        saveLinkedIn(body)
        linkedInRevision++
        for (const [key, flow] of flows) if (flow.platform === 'linkedin') flows.delete(key)
        return send({ ok: true })
      }
      if (path === '/api/x-app') {
        check(live && saveX, 'X credentials are managed by the server.', 403)
        check(
          !store.get("SELECT 1 FROM drafts WHERE status IN ('scheduled','sending','waiting')"),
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
            store
              .accounts()
              .some((a) => a.method === 'api' && (a.page || providers.configured(a.platform))),
            'Connect an API profile first.',
            409,
          )
          check(
            !store.get("SELECT 1 FROM drafts WHERE status IN ('scheduled','sending','waiting')"),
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
        const expected = platform === 'x' && body.browserId != null ? store.account(body.browserId) : null
        if (expected) check(expected.method === 'browser', 'Select a browser profile')
        let member
        if (platform === 'linkedin' && body.reconnectId != null) {
          check(Number.isSafeInteger(body.reconnectId), 'Choose a LinkedIn profile.')
          member = store.get(
            "SELECT remote FROM accounts WHERE platform='linkedin' AND method='api' AND remote NOT LIKE 'organization:%' AND id=?",
            body.reconnectId,
          )?.remote
          check(member, 'Choose a LinkedIn profile.')
        }
        const state = random(),
          flow = {
            member,
            expected: expected?.handle,
            session,
            platform,
            redirectUri: callback(platform),
            verifier: random(),
            until: Date.now() + 600000,
          }
        const link = providers.authorize({ ...flow, state })
        flows.set(digest(state), flow)
        return send({ link })
      }
    }
    check(false, 'Not found', 404)
  }
  const cleanup = () => {
    try {
      store.purgeExpired()
      store.run('DELETE FROM replyChecks WHERE expires<=?', Date.now())
    } catch {
      console.error('Trash cleanup failed. Check workspace storage before the next sweep.')
    }
    for (const map of [flows, sessions, limits])
      for (const [key, value] of map) if ((value.until ?? value) < Date.now()) map.delete(key)
  }
  return {
    route,
    tick,
    isPaused,
    cleanup,
    nextAnalytics: () => {
      const times = [analytics.due(), insights.due()].filter(Boolean)
      return times.length ? Math.min(...times) : null
    },
    syncAnalytics: async () => {
      try {
        await analytics.tick()
      } finally {
        await insights.tick()
      }
    },
    nextWebhook: hooks.due,
    syncWebhooks: hooks.tick,
    nextBalance: usage.due,
    syncBalance: () => usage.refresh(providers),
  }
}
