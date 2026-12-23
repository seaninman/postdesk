import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { Store, worker, random } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'
import { once } from 'node:events'
import { createServer } from 'node:net'

const part = (accountId, ...text) => ({ accountId, posts: text.map((text) => ({ text, mediaIds: [] })) })
const body = (...targets) => ({ title: 'Example', targets })
const auth = () => ({ accessToken: random(), expiresAt: Date.now() + 3600000 })
function populated(options = {}) {
  const store = new Store({ live: true, ...options })
  for (const [platform, id, name] of [
    ['x', '782', 'Sundial'],
    ['x', '951', 'Paperplane'],
    ['linkedin', 'abc', 'Personal'],
  ]) {
    store.connect(platform, { id, name, handle: name }, auth())
  }
  return store
}
const ok = async () => ({ id: '123', url: 'https://example.com/post' })
test('a mismatched revision cannot authorize changed content, and a planned time never dispatches', async () => {
  const s = populated()
  const agent = { id: 1, name: 'Writer', accountIds: [1] }
  const d = s.create({ ...body(part(1, 'First')), planAt: '2025-01-01T01:00:00Z' }, agent)
  let calls = 0
  const tick = worker(s, {
    publish() {
      calls++
      return ok()
    },
  })
  await tick()
  assert.equal(calls, 0)
  const update = s.update(d.id, body(part(1, 'Replacement')), d.version, agent)
  assert.throws(() => s.change(d.id, d.version, 'approve', 'now'), { status: 409 })
  s.change(d.id, update.version, 'approve', 'now')
  assert.throws(() => s.update(d.id, body(part(1, 'More')), update.version + 1, agent), { status: 409 })
  await Promise.all([tick(), tick()])
  await tick()
  assert.equal(calls, 1)
  assert.equal(s.draft(d.id).status, 'posted')
})
test('agent keys are account-scoped, isolated and revocable', async () => {
  const s = populated(),
    key = random()
  const id = s.grant('Agent', [1], key)
  const agent = s.agent(key)
  const draft = s.create(body(part(1, 'Scoped')), agent, 'stable')
  assert.equal(s.create(body(part(1, 'Scoped')), agent, 'stable').id, draft.id)
  assert.throws(() => s.create(body(part(1, 'Other')), agent, 'stable'), { status: 409 })
  assert.throws(() => s.update(draft.id, body(part(2, 'Other')), draft.version, agent), { status: 403 })
  assert.throws(() => s.create(body(part(3, 'Private')), agent), { status: 403 })
  assert.throws(() => s.draft(draft.id, { ...agent, id: 999 }), { status: 404 })
  assert.equal(s.drafts({ ...agent, id: 999 }).length, 0)
  const img = s.insertImage(Buffer.from('private'), 'image/png', '', 999)
  assert.throws(
    () => s.create(body({ accountId: 1, posts: [{ text: 'hi', mediaIds: [img.id] }] }), agent),
    { status: 403 },
  )
  s.revoke(id)
  assert.throws(() => s.agent(key), { status: 401 })
})
test('reconnecting keeps the remote identity and rotates only its own encrypted grant', async () => {
  const s = populated()
  const replacement = auth()
  assert.equal(s.connect('x', { id: '782', name: 'Changed', handle: 'new' }, replacement), 1)
  const secret = s.get('SELECT secret FROM accounts WHERE id=1').secret
  assert.equal(Buffer.from(secret).includes(replacement.accessToken), false)
  assert.equal(s.accounts().length, 3)
  assert.equal(JSON.stringify(s.accounts()).includes('secret'), false)
  const sent = []
  const tick = worker(s, {
    async publish({ identity, tokens, platform, replyTo }) {
      sent.push([identity.id, tokens.accessToken === replacement.accessToken, platform, replyTo])
      return { id: String(sent.length) }
    },
  })
  for (const data of [body(part(1, 'One', 'Two'), part(3, 'LinkedIn')), body(part(2, 'Other'))]) {
    const d = s.create(data)
    s.change(d.id, d.version, 'approve', 'now')
  }
  await tick()
  assert.deepEqual(sent, [
    ['782', true, 'x', undefined],
    ['782', true, 'x', '1'],
    ['abc', false, 'linkedin', undefined],
    ['951', false, 'x', undefined],
  ])
})
test('credential renewal is saved, and repeated dispatch uses renewed credentials', async () => {
  const s = populated()
  s.connect(
    'x',
    { id: '951', name: 'Two', handle: 'two' },
    { ...auth(), expiresAt: 0, refreshToken: random() },
  )
  let count = 0
  const tick = worker(s, {
    async refresh() {
      count++
      return auth()
    },
    publish: ok,
  })
  for (const txt of ['A', 'B']) {
    const d = s.create(body(part(2, txt)))
    s.change(d.id, d.version, 'approve', 'now')
    await tick()
    assert.equal(s.draft(d.id).status, 'posted')
  }
  assert.equal(count, 1)
})
test('partial success retries only confirmed outstanding posts with prior thread parent', async () => {
  const s = populated(),
    calls = []
  const d = s.create(body(part(1, 'First', 'Second'), part(3, 'Personal')))
  const tick = worker(s, {
    async publish({ text, replyTo }) {
      calls.push([text, replyTo])
      if (calls.length === 2) throw Object.assign(new Error('Provider rejected'), { uncertain: false })
      return ok()
    },
  })
  s.change(d.id, d.version, 'approve', 'now')
  await tick()
  const failed = s.draft(d.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.receipts.length, 1)
  assert.throws(() => s.change(d.id, failed.version, 'edit'))
  s.change(d.id, failed.version, 'approve', 'now')
  await tick()
  assert.equal(s.draft(d.id).status, 'posted')
  assert.deepEqual(calls, [
    ['First', undefined],
    ['Second', '123'],
    ['Second', '123'],
    ['Personal', undefined],
  ])
})
test('unknown outcome stops without auto retry, leaked error details or approval replay', async () => {
  const s = populated(),
    d = s.create(body(part(1, 'Example')))
  s.change(d.id, d.version, 'approve', 'now')
  let writes = 0
  const tick = worker(s, {
    async publish() {
      writes++
      throw new Error('sensitive runtime failure')
    },
  })
  await tick()
  await tick()
  const current = s.draft(d.id)
  assert.equal(writes, 1)
  assert.equal(current.status, 'uncertain')
  assert.doesNotMatch(current.error, /sensitive/)
  assert.throws(() => s.change(current.id, current.version, 'approve', 'now'))
})
test('duplicate text cannot be queued on two X profiles, unsupported targets fail before dispatch', () => {
  const s = populated(),
    d = s.create(body(part(1, 'Unique text')))
  s.change(d.id, d.version, 'approve', 'now')
  const reject = (target) => {
    const other = s.create(body(target))
    assert.throws(() => s.change(other.id, other.version, 'approve', 'now'))
  }
  reject(part(2, ' unique   TEXT '))
  reject({ ...part(1, 'reply'), replyTo: '1' })
  reject({ ...part(1, 'quote'), quoteId: '1' })
  reject(part(1, 'a'.repeat(281)))
  reject(part(3, 'a'.repeat(3001)))
  assert.throws(() => s.create(body(part(1, 'A'), part(2, 'B'))))
  assert.throws(() => s.create(body(part(3, 'A', 'B'))))
})
test('a canceled schedule is no longer eligible for dispatch and a missed window needs review', async () => {
  const s = populated(),
    d = s.create(body(part(1, 'Scheduled')))
  const at = s.nextSlot([1])
  const queued = s.change(d.id, d.version, 'approve', at)
  assert.notEqual(s.nextSlot([1]), at)
  const canceled = s.change(d.id, queued.version, 'cancel')
  assert.equal(canceled.status, 'draft')
  assert.equal(s.nextSlot([1]), at)
  s.change(d.id, canceled.version, 'approve', 'now')
  s.run("UPDATE drafts SET scheduledAt='2020-01-01T00:00:00Z'")
  await worker(s, { publish: ok })()
  assert.equal(s.draft(d.id).status, 'failed')
  assert.equal(s.draft(d.id).receipts.length, 0)
})
test('database survives restart, separates live mode and quarantines interrupted writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pd-test-')),
    path = join(dir, 'state.sqlite'),
    key = randomBytes(32)
  try {
    const store = populated({ path, key })
    store.create(body(part(2, 'retained')))
    store.run("UPDATE drafts SET status='sending'")
    store.db.close()
    const reopened = new Store({ path, key, live: true })
    assert.equal(reopened.draft(1).status, 'uncertain')
    assert.equal(reopened.draft(1).targets[0].posts[0].text, 'retained')
    reopened.db.close()
    assert.throws(() => new Store({ path, key, live: false }), /mode/)
    assert.throws(() => new Store({ path, live: true }), /key/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('simulation never uses provider adapters, even with valid credentials', async () => {
  const s = populated({ live: false }),
    d = s.create(body(part(1, 'demo'), part(3, 'demo')))
  s.change(d.id, d.version, 'approve', 'now')
  let calls = 0
  await worker(s, {
    publish() {
      calls++
    },
  })()
  assert.equal(calls, 0)
  assert.equal(s.draft(d.id).receipts.length, 2)
  assert.equal(s.draft(d.id).status, 'posted')
})
test('live HTTP owner boundary, same-origin checks and one-use OAuth state', async () => {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port,
    origin = 'http://127.0.0.1:' + port
  socket.close()
  const store = new Store({ live: true }),
    password = random()
  let flow
  const providers = {
    configured: () => true,
    authorize(args) {
      flow = args
      return 'https://example.com/authorize'
    },
    exchange: async () => ({
      identity: { id: '220', name: 'Sample', handle: '@sample' },
      tokens: auth(),
    }),
  }
  const { server } = createApp({ store, origin, ownerPassword: password, providers })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  try {
    const headers = { origin, 'content-type': 'application/json', 'x-postdesk': 'owner' }
    const request = (path, data, more) =>
      fetch(origin + path, {
        method: data ? 'POST' : 'GET',
        headers: { ...headers, ...more },
        body: data && JSON.stringify(data),
        redirect: 'manual',
      })
    assert.equal((await request('/api/state')).status, 401)
    assert.equal(
      (await request('/api/login', { password }, { origin: 'https://example.com' })).status,
      403,
    )
    const login = await request('/api/login', { password })
    assert.equal(login.status, 200)
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    assert.equal((await request('/api/connect', { platform: 'x', method: 'api' })).status, 200)
    assert.equal((await request('/oauth/x/callback?state=wrong&code=1')).status, 403)
    const path = '/oauth/x/callback?code=1&state=' + flow.state
    assert.equal((await request(path)).status, 303)
    assert.equal((await request(path)).status, 403)
    assert.equal(store.accounts().length, 1)
    const pausedDraft = store.create(body(part(1, 'Must stay local')))
    const approval = await request('/api/change', {
      id: pausedDraft.id,
      version: pausedDraft.version,
      action: 'approve',
      at: 'now',
    })
    assert.equal(approval.status, 409)
    assert.equal(store.draft(pausedDraft.id).status, 'draft')
    const key = random()
    store.grant('Scoped', [1], key)
    assert.equal(
      (await request('/api/change', { action: 'approve' }, { authorization: 'Bearer ' + key })).status,
      403,
    )
    assert.equal((await request('/v2/social-sets')).status, 401)
    assert.equal(
      (
        await request(
          '/v2/social-sets/1/drafts',
          { publish_at: 'now' },
          { authorization: 'Bearer ' + key },
        )
      ).status,
      403,
    )
    const result = await request('/api/state')
    assert.equal(result.status, 200)
    assert.doesNotMatch(await result.text(), /accessToken|secret|refreshToken|digest/)
    await request('/api/logout', {})
    assert.equal((await request('/api/state')).status, 401)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('concurrent owner and delivery requests rotate an expiring OAuth grant only once', async (t) => {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const id = store.connect(
    'x',
    { id: '1001', handle: '@test', name: 'Test' },
    { accessToken: 'old', expiresAt: 0 },
  )
  const account = store.get('SELECT * FROM accounts WHERE id=?', id)
  let rotations = 0
  const providers = {
    refresh: async () => ({ accessToken: 'next' + ++rotations, expiresAt: Date.now() + 3600000 }),
  }
  const calls = await Promise.all([
    store.tokensFor(account, providers),
    store.tokensFor(account, providers),
  ])
  assert.deepEqual(calls[0], calls[1])
  assert.deepEqual(await store.tokensFor(account, providers), calls[0])
  assert.equal(rotations, 1)
})
