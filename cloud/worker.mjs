import { DurableObject } from 'cloudflare:workers'
import { CloudStore, DurableMap } from './store.mjs'
import { createCloudApp } from './http.mjs'
import { importWorkspace } from './import.mjs'
import { securityHeaders } from '../server/router.mjs'

function unavailable(status = 503) {
  return Response.json(
    { error: status === 503 ? 'Workspace unavailable. Check Worker configuration.' : 'Not found.' },
    { status, headers: securityHeaders },
  )
}

function allowed(url, env) {
  if (url.protocol !== 'https:') return false
  return env.PUBLIC_ORIGIN ? url.origin === env.PUBLIC_ORIGIN : url.hostname.endsWith('.workers.dev')
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!allowed(url, env)) return unavailable(404)
    try {
      if (/^\/(api|oauth|v2|_migration)(\/|$)/.test(url.pathname)) {
        // A single owner per Worker. No client input can select a second workspace.
        return await env.WORKSPACE.getByName('primary').fetch(request)
      }
      if (!['GET', 'HEAD'].includes(request.method)) return unavailable(404)
      const asset = await env.ASSETS.fetch(request)
      const response = new Response(asset.body, asset)
      for (const [name, value] of Object.entries(securityHeaders)) {
        if (name === 'Cache-Control' && url.pathname.startsWith('/assets/')) continue
        response.headers.set(name, value)
      }
      return response
    } catch {
      return unavailable()
    }
  },
}

export class Workspace extends DurableObject {
  init(origin) {
    if (this.app) return
    const env = this.env
    if (typeof env.OWNER_PASSWORD !== 'string' || env.OWNER_PASSWORD.trim().length < 20)
      throw Error('Configuration required')
    const store = (this.store = new CloudStore(this.ctx.storage, env))
    const saved = store.get("SELECT value FROM config WHERE name='origin'")?.value
    this.origin = env.PUBLIC_ORIGIN || saved || origin
    if (!this.origin) throw Error('Missing origin')
    if (saved !== this.origin) store.run("INSERT OR REPLACE INTO config VALUES('origin',?)", this.origin)
    this.app = createCloudApp({
      store,
      env,
      origin: this.origin,
      paused:
        (env.POSTDESK_PAUSED && env.POSTDESK_PAUSED !== 'false') || env.MIGRATION_TOKEN
          ? true
          : undefined,
      sessions: new DurableMap(store, 'sessions'),
      flows: new DurableMap(store, 'flows'),
      limits: new DurableMap(store, 'limits'),
      uploadVideo: (...args) => store.video(...args),
      serveMedia: (...args) => store.serveMedia(...args),
    })
  }
  // Only the next job needs a timer. Timers survive eviction and the store
  // quarantines interrupted deliveries on cold start before another claim.
  async schedule() {
    const times = []
    const hook = this.app.nextWebhook()
    if (hook) times.push(hook)
    const nextAnalytics = this.app.nextAnalytics()
    if (nextAnalytics) times.push(nextAnalytics)
    const nextBalance = this.app.nextBalance()
    if (nextBalance) times.push(nextBalance)
    if (!this.app.isPaused()) {
      const due = this.store.get(
        "SELECT min(scheduledAt) AS time FROM drafts WHERE status='scheduled'",
      ).time
      if (due) times.push(Date.parse(due))
    }
    const expiry = this.store.get('SELECT min(expires) AS time FROM replyChecks').time
    if (expiry) times.push(expiry)
    const trash = this.store.get("SELECT min(updatedAt) AS time FROM drafts WHERE status='trashed'").time
    if (trash) times.push(Date.parse(trash) + 30 * 86400000)
    if (this.store.get('SELECT 1 FROM pendingRemoval LIMIT 1')) times.push(Date.now() + 60000)
    if (this.store.get('SELECT 1 FROM transient LIMIT 1'))
      times.push(Math.ceil((Date.now() + 1000) / 3600000) * 3600000)
    if (!times.length) return this.ctx.storage.deleteAlarm()
    return this.ctx.storage.setAlarm(Math.max(Date.now() + 50, Math.min(...times)))
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (!allowed(url, this.env)) return unavailable(404)
    this.init(url.origin)
    if (url.origin !== this.origin) return unavailable(404)
    if (this.env.MIGRATION_TOKEN) {
      if (!this.env.MEDIA || this.env.POSTDESK_PAUSED !== 'true') return unavailable()
      const result = await importWorkspace(request, this.store, this.env)
      if (result.ok && request.headers.get('x-migration-step') === 'commit')
        await this.ctx.storage.setAlarm(Date.now() + 60000)
      return result
    }
    if (url.pathname.startsWith('/_migration')) return unavailable(404)
    const response = await this.app.fetch(request)
    if (
      request.method === 'POST' &&
      (response.ok || url.pathname === '/api/login' || url.pathname.endsWith('/media'))
    )
      await this.schedule()
    return response
  }
  async alarm() {
    this.init()
    if (this.env.MIGRATION_TOKEN) {
      await this.ctx.storage.setAlarm(Date.now() + 3600000)
      return
    }
    // Put a recovery alarm in place before provider I/O. A processor failure
    // or an interrupted delivery must not strand the rest of the queue.
    await this.ctx.storage.setAlarm(Date.now() + 60000)
    this.app.cleanup()
    await this.app.tick()
    try {
      await this.app.syncBalance()
    } catch {
      console.error('Could not check the X credit schedule.')
    }
    try {
      await this.app.syncAnalytics()
    } catch {
      console.error('Could not check the analytics schedule.')
    }
    try {
      await this.store.collect()
    } catch {
      // The SQL outbox survives an R2 outage. Keep the next post on time.
      console.error('Private media cleanup deferred')
    }
    try {
      await this.app.syncWebhooks()
    } catch {
      console.error('Webhook delivery deferred')
    }
    await this.schedule()
  }
}
