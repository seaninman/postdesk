import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createCloudApp } from '../cloud/http.mjs'
import { makeMcp, mcpOptions } from '../server/mcp.mjs'
import { Store, random } from '../server/store.mjs'

const origin = 'https://workspace.example'
function fixture(t, options = {}) {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const password = random()
  const env = { OWNER_PASSWORD: password }
  const sessions = new Map(),
    flows = new Map(),
    limits = new Map()
  const create = (overrides = {}) =>
    createCloudApp({ store, env, origin, sessions, flows, limits, ...options, ...overrides })
  let app = create()
  let cookie = ''
  async function request(path, body, extra = {}) {
    const response = await app.fetch(
      new Request(new URL(path, origin), {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'x-postdesk': 'owner', 'content-type': 'application/json', cookie, ...extra },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
    assert.equal(response.headers.get('cache-control'), 'no-store')
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    return response
  }
  const login = async () => {
    const r = await request('/api/login', { password })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Max-Age=43200; Secure/)
    assert.ok(cookie && !sessions.has(cookie.split('=')[1]))
  }
  return {
    store,
    request,
    login,
    restart: (overrides) => {
      app = create(overrides)
    },
    password,
    flows,
  }
}

test('cloud requires live HTTPS and an existing password, with no first-visitor enrollment', async (t) => {
  const { request, restart, login, password } = fixture(t)
  assert.throws(() => restart({ origin: 'http://workspace.example' }), /HTTPS/)
  assert.throws(() => restart({ env: {} }), /OWNER_PASSWORD/)
  assert.throws(() => restart({ store: { live: false } }), /live mode/)
  assert.deepEqual(await (await request('/api/setup')).json(), { required: false })
  assert.equal((await request('/api/state')).status, 401)
  assert.equal((await request('/api/setup', { password })).status, 409)
  assert.equal((await request('/api/login', { password: random() })).status, 401)
  await login()
  assert.equal((await request('/api/grant', {}, { origin: 'https://untrusted.example' })).status, 403)
  assert.equal((await request('https://untrusted.example/api/state')).status, 403)
  restart()
  assert.equal((await request('/api/state')).status, 200)
  restart({ env: { OWNER_PASSWORD: random() } })
  assert.equal((await request('/api/state')).status, 401)
})

test('cloud issues agent keys once and accepts only scoped draft operations after eviction', async (t) => {
  const { store, request, login, restart, password } = fixture(t)
  await login()
  const id = store.addBrowser('One', '@one')
  const other = store.addBrowser('Two', '@two')
  const grant = await (await request('/api/grant', { name: 'Writer', accountIds: [id] })).json()
  assert.deepEqual(Object.keys(grant), ['token'])
  const { token } = grant
  const agent = store.agent(token)
  assert.ok(store.get('SELECT digest FROM agents WHERE id=?', agent.id).digest !== token)
  restart()
  const state = await (await request('/api/state')).text()
  assert.ok(!state.includes(token) && !state.includes(password))
  const bearer = { authorization: 'Bearer ' + token }
  const draft = { platforms: { x: { posts: [{ text: 'Sample' }] } } }
  assert.equal((await request('/api/delivery', { enabled: true }, bearer)).status, 403)
  assert.equal((await request('/v2/social-sets/' + other + '/drafts', draft, bearer)).status, 403)
  const result = await request('/v2/social-sets/' + id + '/drafts', draft, bearer)
  assert.equal((await result.json()).status, 'draft')
  assert.equal((await request('/api/revoke', { id: agent.id })).status, 200)
  assert.equal((await request('/v2/social-sets', null, bearer)).status, 401)
  assert.equal((await request('/api/logout', {})).status, 200)
  assert.equal((await request('/api/state')).status, 401)
})

test('cloud OAuth state is single-use across eviction, and callback URLs use the workspace origin', async (t) => {
  const providers = {
    configured: () => true,
    authorize: ({ state, redirectUri }) => {
      assert.equal(redirectUri, origin + '/oauth/x/callback')
      return 'https://provider.example/authorize?state=' + state
    },
    exchange: async () => ({
      identity: { id: '123', name: 'Sample', handle: '@sample' },
      tokens: { accessToken: random(), expiresAt: Date.now() + 3600000 },
    }),
  }
  const { login, request, restart, flows, store } = fixture(t, { providers })
  await login()
  const { link } = await (await request('/api/connect', { platform: 'x' })).json()
  const state = new URL(link).searchParams.get('state')
  assert.ok(state && !flows.has(state))
  restart()
  const callback = '/oauth/x/callback?state=' + state + '&code=example'
  const result = await request(callback)
  assert.equal(result.headers.get('location'), '/?connection=success')
  assert.equal((await request(callback)).status, 403)
  assert.equal(store.accounts().length, 1)
  assert.equal((await request('/api/delivery', { enabled: true })).status, 200)
  const d = store.create({ targets: [{ accountId: 1, posts: [{ text: 'Submit for alarm' }] }] })
  const approval = await request('/api/change', {
    id: d.id,
    version: d.version,
    action: 'approve',
    at: 'now',
  })
  assert.equal((await approval.json()).status, 'scheduled')
})

test('MCP keeps Cloudflare Access files separate from Postdesk credentials and refuses insecure origins', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'postdesk-access-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    POSTDESK_URL: origin,
    POSTDESK_TOKEN_FILE: join(dir, 'writer'),
    POSTDESK_ACCESS_CLIENT_ID_FILE: join(dir, 'id'),
    POSTDESK_ACCESS_CLIENT_SECRET_FILE: join(dir, 'secret'),
  }
  const writer = random(),
    id = random(),
    secret = random()
  writeFileSync(env.POSTDESK_TOKEN_FILE, writer, { mode: 0o600 })
  writeFileSync(env.POSTDESK_ACCESS_CLIENT_ID_FILE, id, { mode: 0o600 })
  writeFileSync(env.POSTDESK_ACCESS_CLIENT_SECRET_FILE, secret, { mode: 0o600 })
  await assert.rejects(
    mcpOptions({ ...env, POSTDESK_ACCESS_CLIENT_SECRET_FILE: undefined }),
    /both service token files/,
  )
  await assert.rejects(mcpOptions({ ...env, POSTDESK_URL: 'http://127.0.0.1:4317' }), /HTTPS/)
  let sent = false
  const server = makeMcp({
    ...(await mcpOptions(env)),
    fetchImpl: async (url, { headers, redirect }) => {
      sent =
        redirect === 'error' &&
        url.origin === origin &&
        headers.Authorization === 'Bearer ' + writer &&
        headers['CF-Access-Client-Id'] === id &&
        headers['CF-Access-Client-Secret'] === secret
      return Response.json({ results: [] })
    },
  })
  const client = new Client({ name: 'access-test', version: '1.0.0' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await server.connect(left)
  await client.connect(right)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  const result = await client.callTool({ name: 'list_social_sets', arguments: {} })
  assert.equal(result.isError, false)
  assert.ok(sent)
})

test('cloud media rechecks grant revocation during async processing and redacts failures', async (t) => {
  const { store, login, request, restart, password } = fixture(t)
  const account = store.addBrowser('Fixture', '@fixture')
  const key = random()
  const id = store.grant('Test', [account], key)
  const headers = { 'content-type': 'video/mp4', authorization: 'Bearer ' + key }
  restart({
    uploadVideo: async (req, agent, recheck) => {
      assert.equal(agent.id, id)
      await req.arrayBuffer()
      store.revoke(id)
      recheck()
      throw new Error('Revoked grant retained upload access')
    },
  })
  assert.equal((await request('/v2/media', {}, headers)).status, 401)
  await login()
  restart({
    serveMedia() {
      throw new Error(password)
    },
  })
  const r = await request('/api/media/9')
  assert.equal(r.status, 500)
  assert.ok(!(await r.text()).includes(password))
})

test('cloud login attempt budget survives durable map copies and eviction', async (t) => {
  const values = new Map()
  const limits = {
    get: (key) => structuredClone(values.get(key)),
    set: (key, value) => values.set(key, structuredClone(value)),
  }
  const { request, restart } = fixture(t, { limits })
  for (let i = 0; i < 8; i++) {
    assert.equal((await request('/api/login', { password: random() })).status, 401)
    restart()
  }
  assert.equal((await request('/api/login', { password: random() })).status, 429)
})

test('public previews require an owner session and a matching saved reply', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++
    assert.equal(url.hostname, 'publish.x.com')
    return Response.json({ url: 'https://x.com/parent/status/1234', html: '<p>Original post</p>' })
  })
  const { request, store, login } = fixture(t)
  const accountId = store.addBrowser('One', '@one')
  const draft = store.create({ targets: [{ accountId, replyTo: '1234', posts: [{ text: 'Private' }] }] })
  const path = '/api/reply-preview'
  const body = { draftId: draft.id, id: '1234' }
  assert.equal((await request(path, body)).status, 401)
  await login()
  assert.equal((await request(path, body, { authorization: 'Bearer agent' })).status, 403)
  assert.equal((await request(path, { ...body, id: '1235' })).status, 409)
  assert.equal(calls, 0)
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await request(path, body)).json(), {
      preview: { id: '1234', handle: '@parent', text: 'Original post' },
    })
  assert.equal(calls, 1)
  assert.deepEqual(store.draft(draft.id), draft)
})

test('only an explicit owner check can enable immediate replies for a specific account and original', async (t) => {
  let reads = 0
  const providers = {
    configured: () => true,
    checkReply: async ({ id, remote }) => {
      reads++
      return { eligible: remote === '789', preview: { id, handle: '@parent', text: 'Original from API' } }
    },
  }
  const { request, login, store, restart, password } = fixture(t, { providers })
  const accountId = store.connect(
    'x',
    { id: '789', name: 'Writer', handle: '@writer' },
    { accessToken: random() },
  )
  const other = store.connect(
    'x',
    { id: '999', name: 'Other', handle: '@other' },
    { accessToken: random() },
  )
  const target = {
    accountId,
    replyTo: '5678',
    posts: [{ text: 'My reply' }],
    replyPreview: { id: '5678', handle: '@author', text: '@writer' },
  }
  const d = store.create({ targets: [target] })
  const path = '/api/check-reply'
  const body = { id: '5678', accountId, draftId: d.id, version: d.version, confirmPaid: true }
  await login()
  assert.equal((await request(path, body)).status, 403)
  restart({ env: { OWNER_PASSWORD: password, X_REPLY_CHECKS: 'true' } })
  assert.equal((await request(path, body, { authorization: 'Bearer agent' })).status, 403)
  assert.equal((await request(path, { ...body, confirmPaid: false })).status, 422)
  assert.equal((await request(path, { ...body, version: 0 })).status, 409)
  assert.equal((await request(path, { ...body, accountId: other })).status, 409)
  assert.equal(reads, 0)
  const validate = (target) => store.validate({ targets: [target] }, null, 'api')
  assert.throws(() => validate(target), /Replies are disabled/)
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await (await request(path, body)).json(), { eligible: true })
  assert.equal(reads, 1)
  assert.deepEqual(store.draft(d.id), d)
  assert.doesNotThrow(() => validate(target))
  assert.throws(() => validate({ ...target, accountId: other }), /Replies are disabled/)
  assert.throws(
    () => validate({ ...target, replyTo: '5679', replyPreview: undefined }),
    /Replies are disabled/,
  )
  const preview = await (await request('/api/reply-preview', body)).json()
  assert.equal(preview.preview.text, 'Original from API')
  assert.ok(
    !Buffer.from(store.get('SELECT preview FROM replyChecks').preview).includes('Original from API'),
  )
  const second = store.create({ targets: [{ ...target, accountId: other }] })
  assert.deepEqual(
    await (await request(path, { ...body, draftId: second.id, accountId: other })).json(),
    { eligible: false },
  )
  assert.throws(() => validate({ ...target, accountId: other }), /Replies are disabled/)
  assert.throws(
    () => store.change(d.id, d.version, 'approve', new Date(Date.now() + 86400000).toISOString()),
    /reply check expires/,
  )
  assert.equal(
    store.change(d.id, d.version, 'approve', new Date(Date.now() + 60000).toISOString()).status,
    'scheduled',
  )
  const pending = store.create({ targets: [{ ...target, replyPreview: undefined, replyTo: '7777' }] })
  const manual = store.handoff(pending.id, pending.version)
  assert.deepEqual(
    await (
      await request(path, { ...body, id: '7777', version: manual.version, draftId: manual.id })
    ).json(),
    { eligible: true },
  )
  assert.deepEqual(store.draft(manual.id), manual)
  assert.throws(() => store.change(manual.id, manual.version, 'approve', 'now'), { status: 409 })
  store.run('UPDATE replyChecks SET expires=0')
  assert.throws(() => validate(target), /Replies are disabled/)
})
