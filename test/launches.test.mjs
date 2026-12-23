import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, random, worker } from '../server/store.mjs'
import { reservations } from '../server/calendar.mjs'
import { DateTime } from 'luxon'

const minute = 60000
const at = (n) => new Date(Date.now() + n * minute).toISOString()
function fixture(t, quotes = false) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-03T11:00Z') })
  const store = new Store({ live: true, quotes })
  t.after(() => store.db.close())
  const draft = (id, platform = 'x') => {
    const accountId = store.connect(
      platform,
      { id, name: 'Test', handle: '@sample' + id },
      { accessToken: random() },
    )
    return store.create({ targets: [{ accountId, posts: [{ text: 'Post ' + id }] }] })
  }
  const root = draft('1'),
    quote = draft('2'),
    post = draft('3', 'linkedin')
  const links = [
    { id: quote.id, version: quote.version, delay: 30, kind: quotes ? 'quote' : 'manual' },
    { id: post.id, version: post.version, delay: 0, kind: 'post' },
  ]
  const submit = (changes = {}, paused = false) =>
    store.calendar(
      {
        action: 'launch',
        id: root.id,
        version: root.version,
        at: at(5),
        confirm: true,
        links,
        ...changes,
      },
      'owner',
      paused,
    )
  const calls = []
  const providers = {
    async publish(data) {
      calls.push(data)
      return { id: String(999 + calls.length) }
    },
  }
  const tick = worker(store, providers)
  const current = (d) => store.draft(d.id)
  return { store, submit, root, post, quote, links, current, calls, tick, providers }
}

test('launch approval and moves are atomic, versioned and reserve linked times', (t) => {
  const { store, submit, root, post, quote, links, current } = fixture(t)
  assert.throws(() => submit({ confirm: false }))
  assert.throws(() => submit({}, true))
  for (const invalid of [
    { delay: -1 },
    { delay: 10081 },
    { delay: 1.5 },
    { kind: 'quote' },
    { version: 99 },
  ])
    assert.throws(() => submit({ links: [links[1], { ...links[0], ...invalid }] }))
  assert.equal(current(root).status, 'draft')
  assert.equal(current(post).version, post.version)
  assert.equal(store.all('SELECT * FROM launchLinks').length, 0)
  submit()
  const version = current(root).version
  assert.throws(() => store.change(root.id, version, 'cancel'), { status: 409 })
  assert.throws(
    () => store.calendar({ action: 'move', id: root.id, version, at: at(60) }, 'owner', false),
    { status: 409 },
  )
  assert.throws(() => store.update(quote.id, { targets: quote.targets }, current(quote).version), {
    status: 409,
  })
  assert.throws(() => store.change(post.id, current(post).version, 'approve', 'now'), { status: 409 })
  submit({ action: 'moveLaunch', version, at: at(20) })
  assert.equal(current(quote).scheduledAt, at(50))
  assert.equal(current(post).scheduledAt, at(20))
  assert.equal(reservations(store.drafts(), [quote.targets[0].accountId])(DateTime.fromISO(at(50))), true)
  assert.throws(() => submit({ action: 'cancelLaunch', version }), { status: 409 })
  submit({ action: 'cancelLaunch', version: current(root).version }, true)
  for (const d of [root, post, quote]) {
    assert.equal(current(d).status, 'draft')
    assert.equal(current(d).scheduledAt, null)
  }
  assert.equal(store.all('SELECT * FROM launchLinks').length, 0)
})

test('a manual quote is a planned draft with the original ID and no automated delivery', async (t) => {
  const { submit, root, quote, post, current, calls, tick, store } = fixture(t)
  submit()
  store.quotes = true
  t.mock.timers.tick(7 * minute)
  await tick()
  assert.equal(current(root).status, 'posted')
  assert.equal(current(post).status, 'posted')
  assert.equal(current(quote).status, 'draft')
  assert.equal(current(quote).targets[0].quoteId, '1000')
  assert.equal(current(quote).planAt, at(30))
  t.mock.timers.tick(31 * minute)
  await tick()
  assert.deepEqual(
    calls.map((c) => c.platform),
    ['x', 'linkedin'],
  )
})

test('Enterprise quotes use original receipt and delay measured from completed delivery', async (t) => {
  const { submit, quote, current, calls, tick } = fixture(t, true)
  submit()
  t.mock.timers.tick(8 * minute)
  await tick()
  assert.equal(current(quote).scheduledAt, at(30))
  t.mock.timers.tick(29 * minute)
  await tick()
  assert.equal(calls.length, 2)
  t.mock.timers.tick(minute)
  await tick()
  assert.equal(calls[2].quoteId, '1000')
  assert.equal(current(quote).status, 'posted')
})

test('lost Enterprise permission drops linked quote back to manual review', async (t) => {
  const { submit, quote, current, store, tick } = fixture(t, true)
  submit()
  store.quotes = false
  t.mock.timers.tick(5 * minute)
  await tick()
  assert.equal(current(quote).status, 'draft')
  assert.equal(current(quote).targets[0].quoteId, '1000')
})

test('failed, ambiguous or unusable provider receipts hold every linked post for owner review', async (t) => {
  const { submit, root, post, quote, current, calls, tick, providers } = fixture(t)
  providers.publish = async () => {
    calls.push('attempted')
    throw new Error('ambiguous')
  }
  submit()
  t.mock.timers.tick(5 * minute)
  await tick()
  t.mock.timers.tick(40 * minute)
  await tick()
  assert.equal(current(root).status, 'uncertain')
  assert.equal(current(post).status, 'waiting')
  assert.equal(current(quote).status, 'waiting')
  assert.equal(calls.length, 1)
  submit({ action: 'cancelLaunch', version: current(root).version })
  assert.equal(current(root).status, 'uncertain')
  assert.equal(current(post).status, 'draft')
  assert.equal(current(quote).status, 'draft')
})

test('an invalid X receipt cannot turn a linked quote into a standalone scheduled post', async (t) => {
  const { submit, root, post, quote, current, tick, providers } = fixture(t, true)
  providers.publish = async () => ({ id: 'bad ID' })
  submit()
  t.mock.timers.tick(5 * minute)
  await tick()
  assert.equal(current(root).status, 'posted')
  assert.equal(current(post).status, 'waiting')
  assert.equal(current(quote).status, 'waiting')
})

test('a move cannot extend a linked reply beyond its X eligibility window', (t) => {
  const { store, root, quote, links, submit, current } = fixture(t)
  store.checksEnabled = true
  const target = { ...quote.targets[0], replyTo: '1234' }
  store.cacheReply(target.accountId, target.replyTo, { eligible: true, preview: { id: target.replyTo } })
  const updated = store.update(quote.id, { targets: [target] }, quote.version)
  submit({ links: [{ ...links[0], kind: 'post', version: updated.version }] })
  const version = current(root).version
  assert.throws(() => submit({ action: 'moveLaunch', version, at: at(24 * 60 - 20) }), /expires/)
  assert.equal(current(root).scheduledAt, at(5))
  assert.equal(current(quote).scheduledAt, at(35))
})
