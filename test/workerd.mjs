import { Store } from '../server/store.mjs'
import { migrate } from '../scripts/cloud-migrate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { build } from 'esbuild'

const origin = 'https://workspace.example'
const cfg = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
const bundled = await build({
  entryPoints: [cfg.main],
  write: false,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser'],
  external: ['cloudflare:*', 'node:*', 'punycode'],
})
const script = bundled.outputFiles[0].text
const random = () => randomBytes(32).toString('base64')

function fixture(t, outboundService = () => new Response(null, { status: 403 })) {
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-workerd-'))
  const bindings = { OWNER_PASSWORD: random(), WORKSPACE_KEY: random(), PUBLIC_ORIGIN: origin }
  let runtime,
    cookie = ''
  async function start(overrides = {}) {
    await runtime?.dispose()
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        resourcePersistencePath: folder,
        workers: [
          {
            name: 'app',
            compatibilityDate: cfg.compatibility_date,
            compatibilityFlags: cfg.compatibility_flags,
            modules: true,
            script,
            bindings: { ...bindings, ...overrides },
            r2Buckets: ['MEDIA'],
            durableObjects: { WORKSPACE: { className: 'Workspace', useSQLite: true } },
            outboundService,
          },
        ],
      }),
    )
  }
  t.after(async () => {
    await runtime?.dispose()
    rmSync(folder, { force: true, recursive: true })
  })
  async function request(path, data, status = 200, agent) {
    const headers = agent
      ? { authorization: 'Bearer ' + agent }
      : { cookie, origin, 'x-postdesk': 'owner' }
    headers.host = new URL(origin).host
    if (data) headers['Content-Type'] = 'application/json'
    const res = await runtime.dispatchFetch(origin + path, {
      headers,
      redirect: 'manual',
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
    })
    if (res.headers.has('Set-Cookie')) cookie = res.headers.get('Set-Cookie').split(';')[0]
    assert.equal(res.status, status, path + ' returned ' + res.status)
    if (status === 303) return res.headers.get('Location')
    return res.json()
  }
  const login = () => request('/api/login', { password: bindings.OWNER_PASSWORD })
  return {
    start,
    request,
    login,
    bindings,
    folder,
    dispatch: (...args) => runtime.dispatchFetch(...args),
    read: (path, headers) => runtime.dispatchFetch(origin + path, { headers: { cookie, ...headers } }),
  }
}

test('workerd checks owner, scoped drafts, encrypted settings and persistence across restart', async (t) => {
  const { start, request, login } = fixture(t)
  await start()
  await request('/api/state', null, 401)
  await login()
  assert.equal((await request('/api/state')).paused, true)
  const { id } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  assert.equal(id, 1)
  const { token } = await request('/api/grant', { accountIds: [id], name: 'Test writer' })
  assert.ok(token)
  const draft = await request(
    '/v2/social-sets/1/drafts',
    { platforms: { x: { posts: [{ text: 'Cloud draft' }] } } },
    200,
    token,
  )
  assert.equal(draft.status, 'draft')
  await request('/api/state', null, 403, token)
  await start()
  const state = await request('/api/state')
  assert.equal(state.drafts[0].targets[0].posts[0].text, 'Cloud draft')
  assert.equal(state.mediaEnabled, false)
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const gone = await request('/api/change', { id: draft.id, version: draft.version, action: 'trash' })
  assert.equal(gone.status, 'trashed')
  await request('/api/change', { id: draft.id, version: gone.version, action: 'purge' })
  await start()
  assert.equal((await request('/api/state')).providers.x.configured, true)
  assert.equal((await request('/api/state')).drafts.length, 0)
  await start({ OWNER_PASSWORD: random() })
  await request('/api/state', null, 401)
  await start({ WORKSPACE_KEY: random() })
  await request('/api/state', null, 503)
})
test('approved jobs survive a restart and alarms deliver once to an isolated X stub', async (t) => {
  const writes = []
  let creditChecks = 0
  const { start, request, login } = fixture(t, async (req) => {
    if (new URL(req.url).pathname === '/2/usage/credits') {
      creditChecks++
      assert.equal(req.method, 'GET')
      return Response.json({
        data: { total_balance: 7.75, prepaid_balance: 3.25, free_balance: 4.5, free_grants: [] },
      })
    }
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
    if (path === '/2/users/me')
      return Response.json({ data: { name: 'Test', username: 'example', id: '54321' } })
    if (path === '/2/tweets') {
      writes.push(await req.json())
      return Response.json({ data: { id: '98765' } })
    }
    return new Response(null, { status: 403 })
  })
  await start()
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  const state = new URL(link).searchParams.get('state')
  await start()
  const callback = '/oauth/x/callback?code=fixture&state=' + state
  assert.equal(await request(callback, null, 303), '/?connection=success')
  await request(callback, null, 403)
  await request('/api/delivery', { enabled: true })
  const { id, version } = await request('/api/create', {
    data: { targets: [{ accountId: 1, posts: [{ text: 'Cloud test' }] }] },
  })
  assert.equal(writes.length, 0)
  const at = new Date(Date.now() + 1100).toISOString()
  await request('/api/change', { id, version, action: 'approve', at })
  await start()
  for (let n = 0; n < 60 && !writes.length; n++) await new Promise((resolve) => setTimeout(resolve, 100))
  const posted = (await request('/api/state')).drafts[0]
  assert.equal(posted.status, 'posted')
  assert.equal(posted.receipts[0].id, '98765')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].text, 'Cloud test')
  const usage = (await request('/api/state')).usage
  assert.equal(usage.spent, 25)
  assert.equal(usage.balance, null)
  const { rows } = await request('/api/usage')
  assert.equal(rows.find((r) => r.activity === 'post').cost, 15)
  assert.equal(rows.find((r) => r.activity === 'user').account, 1)
  await request('/api/usage', { action: 'balance', revision: usage.revision, paid: 7000, free: 300 })
  await start()
  const refreshed = (await request('/api/state')).usage
  assert.equal(refreshed.balance.paid, 7000)
  assert.equal(refreshed.spent, 0)
  assert.equal((await request('/api/usage')).rows.length, 2)
  const refresh = { action: 'refresh', accountId: 1, revision: refreshed.revision, hourly: false }
  await request('/api/usage', refresh, 422)
  assert.equal(creditChecks, 0)
  const synced = await request('/api/usage', { ...refresh, confirm: true })
  assert.equal(synced.balance.total, 7750)
  assert.equal(synced.sync.nextAt, null)
  await start()
  assert.equal((await request('/api/state')).usage.balance.source, 'x')
  await request('/api/usage', { ...refresh, confirm: true, revision: synced.revision }, 429)
  assert.equal(creditChecks, 1)
  assert.equal(writes.length, 1)
})

test('offline migration commits metadata and private R2 bytes, then disables import', async (t) => {
  const { start, request, login, bindings, folder, dispatch, read } = fixture(t)
  const snapshot = join(folder, 'source.sqlite')
  const store = new Store({
    path: snapshot,
    key: Buffer.from(bindings.WORKSPACE_KEY, 'base64'),
    live: true,
  })
  const accountId = store.connect(
    'x',
    { id: '456', handle: '@author', name: 'Test' },
    { accessToken: random() },
  )
  const image = randomBytes(2_300_000)
  const { id } = store.insertImage(image, 'image/png', 'Test')
  store.create({ targets: [{ accountId, posts: [{ text: 'Private draft', mediaIds: [id] }] }] })
  store.db.close()
  const token = random()
  await start({ MIGRATION_TOKEN: token, POSTDESK_PAUSED: 'true' })
  await request('/api/state', null, 404)
  const receipt = await migrate({ snapshot, origin, token, fetchImpl: dispatch })
  assert.deepEqual(receipt, { accounts: 1, media: 1, drafts: 1 })
  await start()
  await request('/_migration', {}, 404)
  await request('/api/media/' + id, null, 401)
  await login()
  const state = await request('/api/state')
  assert.equal(state.paused, true)
  assert.equal(state.accounts[0].handle, '@author')
  assert.equal(state.drafts.length, 1)
  const res = await read('/api/media/' + id, { Range: 'bytes=17-52' })
  assert.equal(res.status, 206)
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(image.subarray(17, 53)))
  const d = state.drafts[0]
  const gone = await request('/api/change', { id: d.id, version: d.version, action: 'trash' })
  await request('/api/change', { id: d.id, version: gone.version, action: 'purge' })
  await request('/api/media/' + id, null, 404)
})

test('the button deployment fails closed with missing secrets and rejects alternate origins', async (t) => {
  const { start, dispatch } = fixture(t)
  const hosted = 'https://postdesk.fixture.workers.dev/api/setup'
  await start({ PUBLIC_ORIGIN: '', OWNER_PASSWORD: '' })
  assert.equal((await dispatch(hosted)).status, 503)
  await start({ PUBLIC_ORIGIN: '', WORKSPACE_KEY: '' })
  assert.equal((await dispatch(hosted)).status, 503)
  await start({ PUBLIC_ORIGIN: '' })
  const setup = await dispatch(hosted)
  assert.equal(setup.status, 200)
  assert.equal((await setup.json()).required, false)
  assert.equal((await dispatch('https://other.fixture.workers.dev/api/setup')).status, 404)
  assert.equal((await dispatch('http://postdesk.fixture.workers.dev/api/setup')).status, 404)
  await start()
  assert.equal((await dispatch(hosted)).status, 404)
})

test('workerd loads public reply context without passing the owner session or draft text', async (t) => {
  let count = 0
  const { start, request, login } = fixture(t, async (r) => {
    count++
    const u = new URL(r.url)
    assert.equal(u.origin + u.pathname, 'https://publish.x.com/oembed')
    assert.equal(u.searchParams.get('url'), 'https://x.com/i/status/1234')
    assert.equal(r.method, 'GET')
    assert.ok(!r.headers.has('cookie') && !r.headers.has('authorization') && !r.body)
    return Response.json({ url: 'https://x.com/parent/status/1234', html: '<p>Public context</p>' })
  })
  await start()
  await login()
  const { id: accountId } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { id: draftId } = await request('/api/create', {
    data: { targets: [{ accountId, replyTo: '1234', posts: [{ text: 'Private reply' }] }] },
  })
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await request('/api/reply-preview', { draftId, id: '1234' }), {
      preview: { id: '1234', handle: '@parent', text: 'Public context' },
    })
  assert.equal(count, 1)
})

test('paid check survives eviction and only explicit owner approval sends an eligible reply', async (t) => {
  const writes = []
  let reads = 0
  const { start, request, login } = fixture(t, async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
    if (path === '/2/users/me')
      return Response.json({ data: { id: '894', name: 'Writer', username: 'writer' } })
    if (path === '/2/tweets/1234') {
      reads++
      return Response.json({
        data: {
          id: '1234',
          author_id: '654',
          text: 'Question for @writer',
          entities: { mentions: [{ id: '894' }] },
        },
        includes: { users: [{ id: '654', name: 'Parent', username: 'parent', protected: false }] },
      })
    }
    if (path === '/2/tweets') {
      writes.push(await req.json())
      return Response.json({ data: { id: '54321' } })
    }
    return new Response(null, { status: 403 })
  })
  const settings = { X_REPLY_CHECKS: 'true' }
  await start(settings)
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  const state = new URL(link).searchParams.get('state')
  await request('/oauth/x/callback?code=fixture&state=' + state, null, 303)
  await request('/api/delivery', { enabled: true })
  const { id, version } = await request('/api/create', {
    data: { targets: [{ accountId: 1, replyTo: '1234', posts: [{ text: 'Answer' }] }] },
  })
  const approve = { id, version, action: 'approve', at: 'now' }
  await request('/api/change', approve, 422)
  const check = { id: '1234', draftId: id, version, accountId: 1, confirmPaid: true }
  assert.deepEqual(await request('/api/check-reply', check), { eligible: true })
  await start(settings)
  assert.deepEqual(await request('/api/check-reply', check), { eligible: true })
  assert.equal((await request('/api/reply-preview', check)).preview.text, 'Question for @writer')
  assert.equal(reads, 1)
  assert.equal(writes.length, 0)
  await request('/api/change', approve)
  for (let i = 0; i < 60 && !writes.length; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].text, 'Answer')
  const { rows } = await request('/api/usage')
  assert.equal(rows.find((r) => r.activity === 'read').units, 1)
  assert.equal(rows.find((r) => r.activity === 'reply').cost, 15)
  assert.deepEqual(writes[0].reply, { in_reply_to_tweet_id: '1234' })
})

test('browser replies stay unverified across Worker restarts and are reversible without external calls', async (t) => {
  let external = 0
  const { start, login, request } = fixture(t, () => {
    external++
    return new Response(null, { status: 403 })
  })
  await start()
  await login()
  const { id: accountId } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { token } = await request('/api/grant', { accountIds: [accountId], name: 'Writer' })
  const d = await request('/api/create', {
    data: { targets: [{ accountId, replyTo: '1234', posts: [{ text: 'Reply' }] }] },
  })
  const pending = await request('/api/handoff', { id: d.id, version: d.version })
  const action = { id: d.id, version: pending.version, action: 'opened' }
  await request('/api/change', action, 403, token)
  const opened = await request('/api/change', action)
  assert.equal(opened.status, 'opened')
  await start()
  const saved = (await request('/api/state')).drafts[0]
  assert.deepEqual(saved, opened)
  assert.equal(saved.postedAt, null)
  assert.deepEqual(saved.receipts, [])
  const back = await request('/api/change', { id: saved.id, version: saved.version, action: 'resume' })
  assert.equal(back.status, 'draft')
  assert.deepEqual(back.targets, d.targets)
  assert.equal(external, 0)
})
