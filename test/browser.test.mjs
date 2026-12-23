import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/http.mjs'
import { Store, random, worker } from '../server/store.mjs'

const target = (accountId, text = 'Hello') => ({ accountId, posts: [{ text }] })
const draft = (id, text) => ({ targets: [target(id, text)] })
const tokens = () => ({ accessToken: random(), expiresAt: Date.now() + 3600000 })

async function http(t, store, options = {}) {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  const origin = 'http://127.0.0.1:' + port
  const { server, tick } = createApp({ store, origin, ...options })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  let cookie = ''
  return {
    tick,
    async request(path, data, status = 200, headers = {}) {
      const response = await fetch(origin + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          origin,
          'x-postdesk': 'owner',
          'content-type': 'application/json',
          cookie,
          ...headers,
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: 'manual',
      })
      const result = await response.json()
      assert.ok(
        [status].flat().includes(response.status),
        path + ' returned ' + response.status + ' ' + (result.error || ''),
      )
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
      return result
    },
  }
}
function workspace(t) {
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-owner-test-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'test.sqlite'),
    key = randomBytes(32)
  return () => new Store({ live: true, key, path })
}

test('local enrollment is single-use, resists concurrent setup, and survives restart without plaintext', async (t) => {
  const open = workspace(t)
  const store = open()
  const { request } = await http(t, store)
  assert.equal((await request('/api/setup')).required, true)
  await request('/api/state', null, 401)
  await request('/api/setup', { password: 'short' }, 422)
  const password = random()
  await request('/api/setup', { password }, 403, { 'x-forwarded-for': '127.0.0.1' })
  await request('/api/setup', { password }, 403, { origin: 'https://example.com' })
  const attempts = await Promise.all([
    request('/api/setup', { password }, [200, 409]),
    request('/api/setup', { password }, [200, 409]),
  ])
  assert.equal(attempts.filter((r) => r.ok).length, 1)
  assert.equal((await request('/api/setup')).required, false)
  const record = store.get("SELECT value FROM config WHERE name='owner'")
  assert.equal(record.value.startsWith('scrypt:'), true)
  assert.equal(record.value.includes(password), false)
  assert.equal((await request('/api/state')).paused, true)
  await request('/api/setup', { password: random() }, 409)
  await request('/api/logout', {})
  await request('/api/state', null, 401)
  store.db.close()
  const reopened = open()
  const again = await http(t, reopened)
  assert.equal((await again.request('/api/setup')).required, false)
  await again.request('/api/login', { password: random() }, 401)
  await again.request('/api/login', { password })
  await again.request('/api/state')
  reopened.db.close()
})

test('missing external password never opens a populated workspace for enrollment', async (t) => {
  const open = workspace(t)
  const store = open()
  await http(t, store, { ownerPassword: random() })
  store.addBrowser('Owner', 'owner')
  store.db.close()
  const reopened = open()
  const local = { store: reopened, origin: 'http://127.0.0.1:4317' }
  assert.throws(() => createApp(local), /Restore OWNER_PASSWORD_FILE/)
  reopened.run("DELETE FROM config WHERE name='owner'")
  assert.throws(() => createApp(local), /Restore OWNER_PASSWORD_FILE/)
  reopened.db.close()
  const fresh = new Store({ live: true })
  assert.throws(() => createApp({ store: fresh, origin: 'https://example.com' }), /OWNER_PASSWORD_FILE/)
  fresh.db.close()
})

test('explicit browser X profiles need no tokens, stay isolated from the API and enforce owner confirmation', async (t) => {
  const store = new Store({ live: true })
  const password = random()
  const calls = []
  const providers = {
    configured: () => true,
    authorize() {
      calls.push('oauth')
    },
    publish() {
      calls.push('publish')
    },
  }
  const { request, tick } = await http(t, store, { ownerPassword: password, providers })
  await request('/api/login', { password })
  const first = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'One',
    handle: 'one',
  })
  await request('/api/connect', { platform: 'x', method: 'browser', name: 'Two', handle: '@two' })
  await request(
    '/api/connect',
    { platform: 'x', method: 'browser', name: 'One duplicate', handle: '@ONE' },
    409,
  )
  await request(
    '/api/connect',
    { platform: 'x', method: 'browser', name: 'Invalid', handle: 'http://x.com' },
    422,
  )
  const { accounts } = await request('/api/state')
  assert.deepEqual(
    accounts.map((a) => [a.handle, a.method]),
    [
      ['@one', 'browser'],
      ['@two', 'browser'],
    ],
  )
  assert.equal(store.get('SELECT COUNT(*) AS n FROM accounts WHERE secret IS NOT NULL').n, 0)
  const key = random()
  store.grant('Writer', [first.id], key)
  const agent = { authorization: 'Bearer ' + key }
  const d = await request(
    '/v2/social-sets/' + first.id + '/drafts',
    { platforms: { x: { posts: [{ text: 'A post to review' }] } } },
    200,
    agent,
  )
  const id = d.id,
    version = d.version
  await request('/api/handoff', { id, version }, 403, agent)
  await request('/api/handoff', { id, version: version - 1 }, 409)
  const frozen = await request('/api/handoff', { id, version })
  assert.equal(frozen.status, 'manual')
  assert.equal(frozen.postedAt, null)
  assert.deepEqual(frozen.receipts, [])
  await tick()
  assert.equal(store.draft(id).status, 'manual')
  await request('/api/save', { id, version: frozen.version, data: draft(first.id, 'Changed') }, 409)
  const change = { id, version: frozen.version, action: 'confirm' }
  await request('/api/change', change, 422)
  for (const at of [
    'https://x.com/two/status/3',
    'https://x.com.example.com/one/status/3',
    'http://x.com/one/status/3',
    'https://x.com/one/status/id',
  ]) {
    await request('/api/change', { ...change, at }, 422)
  }
  const at = 'https://x.com/ONE/status/1234567890123456789?s=20'
  await request('/api/change', { ...change, at }, 403, agent)
  const confirmed = await request('/api/change', { ...change, at })
  assert.equal(confirmed.status, 'posted')
  assert.throws(() => store.change(id, confirmed.version, 'resume'), { status: 409 })
  assert.equal(confirmed.receipts[0].method, 'browser')
  assert.equal(confirmed.receipts[0].url, at.split('?')[0])
  await request('/api/change', { ...change, at }, 409)
  assert.deepEqual(calls, [])
  store.db.close()
})

test('browser handoff supports manual transfer of quote, reply, thread and media, and can be resumed', () => {
  const store = new Store({ live: true })
  const id = store.addBrowser('Profile', '@writer')
  const photo = store.insertImage(Buffer.from('fixture'), 'image/png', 'Demo')
  const data = {
    targets: [
      {
        accountId: id,
        quoteId: '9876',
        madeWithAi: true,
        posts: [{ text: 'Quote', mediaIds: [photo.id] }, { text: 'Follow-up' }],
      },
    ],
  }
  const d = store.create(data)
  const frozen = store.handoff(d.id, d.version)
  assert.deepEqual(frozen.targets, d.targets)
  assert.deepEqual(store.handoff(d.id, frozen.version), frozen)
  assert.throws(() => store.change(d.id, frozen.version, 'approve', 'now'), { status: 409 })
  assert.throws(() => store.change(d.id, frozen.version, 'opened'), { status: 422 })
  const resumed = store.change(d.id, frozen.version, 'resume')
  assert.equal(resumed.status, 'draft')
  assert.throws(() => store.handoff(d.id, frozen.version), { status: 409 })
  const edited = store.update(
    d.id,
    { targets: [{ ...target(id, 'Reply'), replyTo: '1234' }] },
    resumed.version,
  )
  const pending = store.handoff(d.id, edited.version)
  assert.equal(pending.targets[0].replyTo, '1234')
  assert.throws(
    () => store.change(d.id, pending.version, 'confirm', 'https://x.com/writer/status/1234'),
    /original post/,
  )
  assert.equal(store.draft(d.id).status, 'manual')
  assert.throws(() => store.change(d.id, edited.version, 'opened'), { status: 409 })
  const opened = store.change(d.id, pending.version, 'opened')
  assert.equal(opened.status, 'opened')
  assert.equal(opened.postedAt, null)
  assert.deepEqual(opened.receipts, [])
  assert.throws(() => store.change(d.id, opened.version, 'approve', 'now'), { status: 409 })
  assert.throws(() => store.change(d.id, opened.version, 'opened'), { status: 409 })
  const restored = store.change(d.id, opened.version, 'resume')
  assert.equal(restored.status, 'draft')
  assert.deepEqual(restored.targets, edited.targets)
  store.db.close()
})

test('API opt-in uses a separate profile even with the same handle and cannot deliver browser-only targets', async () => {
  const store = new Store({ live: true })
  const browser = store.addBrowser('Product', '@product')
  const api = store.connect('x', { id: '100', name: 'Product', handle: '@product' }, tokens())
  const linkedin = store.connect('linkedin', { id: '200', name: 'Owner', handle: 'Owner' }, tokens())
  assert.deepEqual(
    store.accounts().map((a) => a.method),
    ['browser', 'api', 'api'],
  )
  assert.notEqual(browser, api)
  assert.throws(
    () => store.create({ targets: [target(browser), target(linkedin)] }),
    /separate LinkedIn draft/,
  )
  const calls = []
  const tick = worker(store, {
    async publish({ identity }) {
      calls.push(identity.id)
      return { id: String(calls.length) }
    },
  })
  const manual = store.create(draft(browser, 'Browser only'))
  assert.throws(() => store.change(manual.id, manual.version, 'approve', 'now'), { status: 409 })
  store.run(
    "UPDATE drafts SET status='scheduled',scheduledAt=? WHERE id=?",
    new Date().toISOString(),
    manual.id,
  )
  await tick()
  assert.equal(store.draft(manual.id).status, 'failed')
  assert.deepEqual(calls, [])
  const apiDraft = store.create(draft(api, 'Use the browser even for OAuth'))
  assert.equal(store.handoff(apiDraft.id, apiDraft.version).status, 'manual')
  const cross = store.create({ targets: [target(api, 'API post'), target(linkedin)] })
  assert.throws(() => store.handoff(cross.id, cross.version))
  store.change(cross.id, cross.version, 'approve', 'now')
  await tick()
  assert.deepEqual(calls, ['100', '200'])
  store.db.close()
})

test('older OAuth profiles retain their grants during the method migration', async (t) => {
  const open = workspace(t)
  const old = open()
  const id = old.connect('x', { id: '100', name: 'Product', handle: '@sample' }, tokens())
  const d = old.create(draft(id))
  old.db.exec("ALTER TABLE accounts DROP COLUMN method; DELETE FROM config WHERE name='owner'")
  old.db.close()
  const store = open()
  assert.equal(store.account(id).method, 'api')
  const ids = []
  store.change(d.id, d.version, 'approve', 'now')
  await worker(store, {
    publish: async ({ identity }) => {
      ids.push(identity.id)
      return { id: '1111' }
    },
  })()
  assert.deepEqual(ids, ['100'])
  assert.equal(store.draft(d.id).status, 'posted')
  assert.throws(
    () => createApp({ store, origin: 'http://127.0.0.1:4317' }),
    /Restore OWNER_PASSWORD_FILE/,
  )
  store.db.close()
})

test('X OAuth is the default and the encrypted workspace app survives restart without exposing credentials', async (t) => {
  const open = workspace(t)
  const password = random()
  const credentials = { clientId: random(), clientSecret: random() }
  let store = open()
  let { request } = await http(t, store, { ownerPassword: password, env: {} })
  await request('/api/x-app', credentials, 401)
  await request('/api/login', { password })
  await request('/api/x-app', { clientId: 'invalid id', clientSecret: '' }, 422)
  await request('/api/x-app', credentials)
  const saved = store.get("SELECT value FROM config WHERE name='x-app'").value
  for (const privateField of Object.values(credentials)) assert.ok(!saved.includes(privateField))
  store.db.close()
  store = open()
  const app = await http(t, store, { ownerPassword: password, env: {} })
  await app.request('/api/login', { password })
  const state = await app.request('/api/state')
  assert.ok(state.providers.x.configured && state.paused)
  for (const v of Object.values(credentials)) assert.ok(!JSON.stringify(state).includes(v))
  const link = new URL((await app.request('/api/connect', { platform: 'x' })).link)
  assert.equal(link.searchParams.get('client_id'), credentials.clientId)
  assert.equal(link.searchParams.get('redirect_uri'), state.providers.x.callback)
  assert.ok(!link.href.includes(credentials.clientSecret))
  await app.request('/api/delivery', { enabled: true }, 409)
  const x = store.connect('x', { id: '12', name: 'Example', handle: '@example' }, tokens())
  await app.request('/api/x-app', { clientId: random(), clientSecret: random() }, 409)
  const token = random()
  store.grant('Agent', [x], token)
  for (const path of ['/api/delivery', '/api/x-app'])
    await app.request(path, {}, 403, { authorization: 'Bearer ' + token })
  await app.request('/api/delivery', { enabled: true })
  assert.equal((await app.request('/api/state')).paused, false)
  await app.request('/api/delivery', { enabled: false })
  assert.equal((await app.request('/api/state')).paused, true)
  store.db.close()
})

test('operator overrides cannot be changed by local settings', async (t) => {
  const store = new Store({ live: true })
  const password = random()
  const { request } = await http(t, store, {
    ownerPassword: password,
    paused: true,
    env: { X_CLIENT_ID: random(), X_CLIENT_SECRET: random() },
  })
  await request('/api/login', { password })
  const state = await request('/api/state')
  assert.ok(state.deliveryLocked && state.paused && !state.canSetX)
  await request('/api/x-app', { clientId: random(), clientSecret: random() }, 403)
  await request('/api/delivery', { enabled: true }, 403)
  store.db.close()
})

test('owner can remove a browser profile and move only reviewed drafts to its matching API grant', async (t) => {
  const store = new Store({ live: true })
  const password = random()
  const { request } = await http(t, store, { ownerPassword: password })
  const source = store.addBrowser('One', '@one')
  const destination = store.connect('x', { id: '12', name: 'One', handle: '@ONE' }, tokens())
  const wrong = store.connect('x', { id: '13', name: 'Another', handle: '@another' }, tokens())
  const entry = store.create(draft(source, 'Keep me'))
  const payload = { id: source, destination, reviewed: [{ id: entry.id, version: entry.version }] }
  const remove = '/api/remove-browser'
  await request(remove, payload, 401)
  await request('/api/login', { password })
  await request(remove, { ...payload, id: destination }, 409)
  await request(remove, { ...payload, destination: wrong }, 409)
  await request(remove, { ...payload, reviewed: [] }, 409)
  const token = random()
  const agent = store.grant('Writer', [source], token)
  await request(remove, payload, 403, { authorization: 'Bearer ' + token })
  await request(remove, payload, 409)
  store.revoke(agent)
  const changed = store.update(entry.id, draft(source, 'Revised'), entry.version)
  await request(remove, payload, 409)
  assert.equal(store.draft(entry.id).targets[0].accountId, source)
  payload.reviewed[0].version = changed.version
  assert.deepEqual(await request(remove, payload), { moved: 1 })
  assert.equal(store.accounts().length, 2)
  assert.throws(() => store.create(draft(source)), /Account not found/)
  const moved = store.draft(entry.id)
  assert.equal(moved.status, 'draft')
  assert.equal(moved.targets[0].posts[0].text, 'Revised')
  assert.equal(moved.targets[0].accountId, destination)
  assert.equal(store.addBrowser('Restored', '@One'), source)
  assert.equal(store.draft(entry.id).targets[0].accountId, destination)
  store.db.close()
})
test('removing a browser profile preserves previous receipts and blocks unresolved handoffs', () => {
  const store = new Store({ live: true })
  const id = store.addBrowser('One', '@one')
  const d = store.create(draft(id))
  const frozen = store.handoff(d.id, d.version)
  assert.throws(() => store.removeBrowser(id, null, []), /pending handoffs/)
  const posted = store.change(d.id, frozen.version, 'confirm', 'https://x.com/one/status/123')
  store.removeBrowser(id, null, [])
  assert.deepEqual(store.draft(d.id).receipts, posted.receipts)
  assert.equal(store.accounts(true)[0].handle, '@one')
  store.db.close()
})

test('Trash and permanent deletion require owner access and the reviewed version', async (t) => {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const password = random(),
    key = random()
  const { request } = await http(t, store, { ownerPassword: password })
  const account = store.addBrowser('Test', '@test')
  store.grant('Writer', [account], key)
  const { id, version } = store.create(draft(account))
  const trash = { id, version, action: 'trash' }
  const path = '/api/change'
  const agent = { authorization: 'Bearer ' + key }
  await request(path, trash, 401)
  await request('/api/login', { password })
  await request(path, trash, 403, agent)
  await request(path, { ...trash, action: 'purge' }, 409)
  const gone = await request(path, trash)
  const purge = { id, version: gone.version, action: 'purge' }
  await request(path, purge, 403, agent)
  await request(path, { ...purge, version }, 409)
  assert.deepEqual(await request(path, purge), { deleted: id })
  await request(path, purge, 404)
})

test('LinkedIn credentials stay encrypted and independent of operator-supplied X settings and partial overrides', async (t) => {
  const open = workspace(t)
  const password = random()
  const pair = { clientId: random(), clientSecret: random() }
  const env = { X_CLIENT_ID: random(), X_CLIENT_SECRET: random() }
  const store = open()
  const app = await http(t, store, { ownerPassword: password, env })
  await app.request('/api/login', { password })
  const initial = await app.request('/api/state')
  assert.ok(!initial.canSetX && initial.canSetLinkedIn && !initial.providers.linkedin.configured)
  await app.request('/api/linkedin-app', pair)
  const saved = store.get("SELECT value FROM config WHERE name='linkedin-app'").value
  for (const v of Object.values(pair)) assert.ok(!saved.includes(v))
  const current = await app.request('/api/state')
  assert.ok(current.providers.linkedin.configured && current.providers.x.configured)
  store.db.close()
  const again = open()
  t.after(() => again.db.close())
  const locked = await http(t, again, { ownerPassword: password, env: { LINKEDIN_CLIENT_ID: random() } })
  await locked.request('/api/login', { password })
  const state = await locked.request('/api/state')
  assert.ok(!state.canSetLinkedIn && !state.providers.linkedin.configured && state.canSetX)
  await locked.request('/api/linkedin-app', pair, 403)
})
