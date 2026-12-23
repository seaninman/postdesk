import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, random } from '../server/store.mjs'
import { usageMeter } from '../server/usage.mjs'
import { createProviders } from '../server/providers.mjs'
import { createCloudApp } from '../cloud/http.mjs'

function setup(t, live = true) {
  const store = new Store({ live })
  t.after(() => store.db.close())
  return { store, meter: usageMeter(store) }
}
test('credits remain unknown until set, zero is valid, updates retain history and reject stale or invalid settings', (t) => {
  const { store, meter } = setup(t)
  assert.equal(meter.summary().balance, null)
  assert.deepEqual(meter.summary().thresholds, [25000, 10000, 5000])
  const balance = { action: 'balance', paid: 10000, free: 5000, revision: 0 }
  for (const free of [-1, 1.2, '5', null]) assert.throws(() => meter.update({ ...balance, free }))
  meter.update(balance)
  meter.record('1', 'reply')
  meter.record('1', 'link')
  assert.throws(() => meter.update(balance), { status: 409 })
  const alerts = { action: 'alerts', thresholds: [6000, 4000, 2000], revision: 3 }
  assert.throws(() => meter.update({ ...alerts, thresholds: [3, 3, 1] }))
  assert.equal(meter.update(alerts).spent, 215)
  const again = usageMeter(store)
  assert.deepEqual(again.summary().thresholds, alerts.thresholds)
  const fresh = again.update({ ...balance, revision: 4, paid: 0, free: 0 })
  assert.equal(fresh.balance.paid, 0)
  assert.equal(fresh.spent, 0)
  assert.equal(again.history().rows.length, 2)
})
test('X provider counts confirmed writes, expanded reads, uploads and metadata without retaining content', async (t) => {
  const { meter, store } = setup(t)
  const identity = { id: '123', name: 'Test', handle: '@test' }
  const tokens = { accessToken: random(), expiresAt: Date.now() + 3600000 }
  const account = store.connect('x', identity, tokens)
  const provider = createProviders({
    recordUsage: meter.record,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/2/tweets/789')
        return Response.json({
          data: { id: '789', author_id: '456', text: 'private text' },
          includes: {
            tweets: [{ id: '555' }],
            users: [{ id: '456', protected: false, name: 'Test', username: 'test' }],
          },
        })
      if (path === '/2/users/me') return Response.json({ data: identity })
      if (path.startsWith('/2/media/')) return Response.json({ data: { id: '902' } })
      if (init.body.includes('reject')) return new Response('', { status: 403 })
      return Response.json({ data: { id: '987' } })
    },
  })
  const post = { platform: 'x', identity, tokens, text: 'private text' }
  await provider.publish({
    ...post,
    images: [{ bytes: Buffer.from('fixture'), mime: 'image/jpeg', alt: 'fixture' }],
  })
  await provider.publish({ ...post, replyTo: '789', text: 'https://example.com' })
  await assert.rejects(provider.publish({ ...post, text: 'reject' }))
  await provider.xUser(tokens)
  for (let i = 0; i < 2; i++) await provider.checkReply({ id: '789', remote: identity.id, tokens })
  const { rows } = meter.history()
  assert(rows.every((r) => r.account === account))
  assert.equal(rows.find((r) => r.activity === 'read').units, 4)
  assert.equal(rows.find((r) => r.activity === 'read').cost, 10)
  assert.equal(rows.find((r) => r.activity === 'user').cost, 20)
  assert.equal(rows.find((r) => r.activity === 'upload').units, 1)
  assert.equal(rows.find((r) => r.activity === 'replyLink').cost, 200)
  assert.equal(meter.summary().spent, 250)
  assert(!JSON.stringify(rows).includes('private text'))
  store.run("UPDATE xReads SET day='2000-01-01'")
  meter.record('123', 'read', '789')
  assert.equal(meter.summary().spent, 255)
})
test('simulation is free and metering errors do not change publication results', async (t) => {
  const demo = setup(t, false)
  demo.meter.record('1', 'post')
  assert.deepEqual(demo.meter.history().rows, [])
  const { store, meter } = setup(t)
  store.tx = () => {
    throw new Error('unavailable')
  }
  const p = createProviders({
    recordUsage: meter.record,
    fetchImpl: async () => Response.json({ data: { id: '789' } }),
  })
  const posted = await p.publish({
    platform: 'x',
    identity: { id: '123' },
    tokens: { accessToken: random(), expiresAt: Date.now() + 3600000 },
    text: 'example',
  })
  assert.equal(posted.id, '789')
  assert(meter.summary().incomplete)
})
test('usage requires an owner and rejects agent and cross-origin writes', async (t) => {
  const { store } = setup(t),
    origin = 'https://example.org'
  const app = createCloudApp({ store, origin, env: { OWNER_PASSWORD: random() } })
  const request = (headers, body) =>
    app.fetch(
      new Request(origin + '/api/usage', {
        method: body ? 'POST' : 'GET',
        headers,
        body: body && JSON.stringify(body),
      }),
    )
  assert.equal((await request({})).status, 401)
  assert.equal((await request({ authorization: 'Bearer ' + random() })).status, 403)
  assert.equal(
    (await request({ origin: 'https://bad.example', 'x-postdesk': 'owner' }, { action: 'balance' }))
      .status,
    403,
  )
})

test('credit requests use one existing grant and reject malformed or inconsistent balances', async () => {
  const token = random()
  const data = {
    prepaid_balance: -0.005,
    free_balance: 4.02,
    total_balance: 4.015,
    free_grants: [
      { amount: 1, expires_at: '2030-04-01T00:00:00Z' },
      { amount: 3.02, expires_at: '2030-01-01T00:00:00Z' },
    ],
  }
  const p = createProviders({
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.x.com/2/usage/credits')
      assert.equal(init.headers.Authorization, 'Bearer ' + token)
      assert.equal(init.redirect, 'error')
      assert.equal(init.method, 'GET')
      return Response.json({ data })
    },
  })
  assert.deepEqual(await p.credits({ accessToken: token }), {
    paid: -5,
    free: 4020,
    total: 4015,
    expires: '2030-01-01T00:00:00.000Z',
  })
  for (const bad of [null, '4.015', -12, 8.05]) {
    data.total_balance = bad
    await assert.rejects(p.credits({ accessToken: token }), /invalid balance/)
  }
})
test('hourly sync is opt-in, durable, preserves the ledger and pauses after a failure', async (t) => {
  const { store, meter } = setup(t)
  const accountId = store.connect(
    'x',
    { id: '42', name: 'Writer', handle: '@test' },
    { accessToken: random(), expiresAt: Date.now() + 10000000 },
  )
  let reads = 0
  const providers = createProviders({
    fetchImpl: async () => {
      reads++
      if (reads === 3) return new Response('private provider details', { status: 403 })
      return Response.json({ data: { prepaid_balance: 12, free_balance: 1, total_balance: 13 } })
    },
  })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  await meter.refresh(providers)
  const body = { accountId, revision: 0, confirm: true, hourly: true }
  await assert.rejects(meter.refresh(providers, { ...body, accountId: 500 }))
  assert.equal(reads, 0)
  const one = await meter.refresh(providers, body)
  assert.equal(one.sync.nextAt, Date.now() + 3600000)
  meter.record('42', 'post')
  const again = usageMeter(store)
  t.mock.timers.tick(3599999)
  await again.refresh(providers)
  assert.equal(reads, 1)
  t.mock.timers.tick(1)
  await Promise.all([again.refresh(providers), again.refresh(providers)])
  assert.equal(reads, 2)
  assert.equal(again.summary().spent, 0)
  assert.equal(again.history().rows[0].cost, 15)
  t.mock.timers.tick(3600000)
  await again.refresh(providers)
  assert.equal(again.due(), null)
  assert.equal(again.summary().balance.total, 13000)
  assert.match(again.summary().sync.error, /403/)
  assert(!JSON.stringify(again.summary()).includes('private provider details'))
  t.mock.timers.tick(3600000)
  await again.refresh(providers)
  assert.equal(reads, 3)
})
test('a publication racing a balance check cannot lose its cost or trigger retries', async (t) => {
  const { store, meter } = setup(t)
  const accountId = store.connect(
    'x',
    { id: '123', name: 'Writer', handle: '@fixture' },
    { accessToken: random(), expiresAt: Date.now() + 3600000 },
  )
  const provider = {
    credits: async () => {
      meter.record('123', 'post')
      return { total: 2000, paid: 1000, free: 1000 }
    },
  }
  const result = await meter.refresh(provider, { accountId, revision: 0, confirm: true, hourly: true })
  assert.equal(result.balance, null)
  assert.equal(result.spent, 15)
  assert.equal(result.sync.nextAt, null)
  assert.match(result.sync.error, /Activity changed/)
})
