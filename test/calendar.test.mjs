import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime, Settings } from 'luxon'
import { random, Store } from '../server/store.mjs'
import { createCloudApp } from '../cloud/http.mjs'
import { postingTimes, localMinute } from '../server/calendar.mjs'

const zone = 'America/Chicago'
const daily = (times) => Array.from({ length: 7 }, () => times)
const data = { targets: [{ accountId: 1, posts: [{ text: 'Future post' }] }] }
function fixture(t, live = false) {
  const store = new Store({ live, zone })
  t.after(() => store.db.close())
  store.connect('x', { id: '1', name: 'Test', handle: '@demo' }, { accessToken: random() })
  return store
}

test('legacy daily times and weekly slots stay sorted and reject malformed schedules atomically', (t) => {
  const store = fixture(t)
  assert.deepEqual(store.account(1).weeklySlots, daily(['09:00', '15:00']))
  store.slots(1, ['12:00', '06:00', '06:00'])
  assert.deepEqual(store.account(1).slots, ['06:00', '12:00'])
  const week = [[], [], ['14:00', '08:00', '14:00'], [], [], [], []]
  store.slots(1, undefined, week)
  for (const invalid of [
    daily([]),
    [],
    null,
    daily(['24:00']),
    daily(['07:60']),
    daily(Array(13).fill('07:00')),
    daily(9),
    daily(['7:00']),
  ])
    assert.throws(() => store.slots(1, undefined, invalid), { status: 422 })
  assert.throws(() => store.slots(1, ['08:00'], week), { status: 422 })
  assert.deepEqual(store.account(1).weeklySlots, [[], [], ['08:00', '14:00'], [], [], [], []])
  store.slots(1, ['10:15'])
  assert.deepEqual(store.account(1).weeklySlots, daily(['10:15']))
})

test('DST gaps and repeated times are skipped, while the next day retains the same local hour', () => {
  for (const [date, time] of [
    ['2030-03-10', '02:30'],
    ['2030-11-03', '01:30'],
  ]) {
    assert.equal(localMinute(date + 'T' + time, zone), null)
    const day = DateTime.fromISO(date, { zone })
    const list = [...postingTimes(daily([time, '12:00']), day, 2)]
    assert.equal(list.length, 3)
    assert.equal(list[0].toFormat('HH:mm'), '12:00')
    assert.equal(list[1].toFormat('HH:mm'), time)
    assert.equal(list[1].toISODate(), day.plus({ days: 1 }).toISODate())
  }
})

test('next available time respects occupied plans, scheduled posts, weekday rules and account scope', (t) => {
  const store = fixture(t)
  const reset = Settings.now
  t.after(() => {
    Settings.now = reset
  })
  Settings.now = () => Date.parse('2030-04-01T13:00:00Z')
  store.connect('linkedin', { id: '2', name: 'LinkedIn', handle: 'LinkedIn' })
  store.slots(1, undefined, [['09:00', '12:00'], [], [], [], ['11:00'], [], []])
  assert.equal(store.nextSlot([1]), '2030-04-01T14:00:00.000Z')
  const draft = store.create({ ...data, planAt: store.nextSlot([1]) })
  assert.equal(store.nextSlot([1]), '2030-04-01T17:00:00.000Z')
  const other = store.create({ targets: [{ accountId: 2, posts: [{ text: 'Other' }] }] })
  store.change(other.id, other.version, 'approve', store.nextSlot([1]))
  assert.equal(store.nextSlot([1]), '2030-04-01T17:00:00.000Z')
  assert.equal(store.nextSlot([1, 2]), '2030-04-05T16:00:00.000Z')
  assert.equal(store.draft(draft.id).status, 'draft')
})

test('reschedule requires a future undelivered schedule, owner, enabled delivery and matching version', async (t) => {
  const store = fixture(t, true)
  const draft = store.create(data)
  const original = '2099-01-01T13:00:00Z'
  const at = '2099-01-02T14:00:00+02:00'
  assert.throws(() => store.change(draft.id, draft.version, 'reschedule', at), { status: 409 })
  const { id, version } = store.change(draft.id, draft.version, 'approve', original)
  for (const invalid of ['now', null, '1990-01-01T00:00:00Z', '2099-02-02T12:00'])
    assert.throws(() => store.change(id, version, 'reschedule', invalid), { status: 422 })
  const origin = 'https://example.test'
  const password = random()
  const env = { OWNER_PASSWORD: password }
  const sessions = new Map()
  let cloud = createCloudApp({ store, env, origin, sessions, paused: true })
  let cookie = ''
  const request = async (path, body, extra = {}) =>
    cloud.fetch(
      new Request(origin + path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { origin, 'x-postdesk': 'owner', 'content-type': 'application/json', cookie, ...extra },
      }),
    )
  const change = () => request('/api/change', { id, version, action: 'reschedule', at })
  assert.equal((await change()).status, 401)
  const login = await request('/api/login', { password })
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await change()).status, 409)
  cloud = createCloudApp({ store, env, origin, sessions, paused: false })
  const auth = { authorization: 'Bearer ' + random() }
  assert.equal((await request('/api/slots', { id: 1, slots: ['09:00'] }, auth)).status, 403)
  assert.equal(
    (await request('/api/change', { id, version, action: 'reschedule', at }, auth)).status,
    403,
  )
  assert.equal((await request('/api/slots', { id: 1, weeklySlots: daily(['11:00']) })).status, 200)
  assert.deepEqual(store.account(1).slots, ['11:00'])
  const moved = await (await change()).json()
  assert.equal(moved.status, 'scheduled')
  assert.equal(moved.scheduledAt, '2099-01-02T12:00:00.000Z')
  assert.deepEqual(moved.targets, draft.targets)
  assert.equal((await change()).status, 409)
  store.run("UPDATE drafts SET receipts='[{}]' WHERE id=?", id)
  assert.throws(() => store.change(id, moved.version, 'reschedule', original), { status: 409 })
  store.run("UPDATE drafts SET receipts='[]',scheduledAt='2000-01-01T12:00:00Z' WHERE id=?", id)
  assert.throws(() => store.change(id, moved.version, 'reschedule', original), { status: 409 })
  assert.equal(store.change(id, moved.version, 'cancel').status, 'draft')
})
