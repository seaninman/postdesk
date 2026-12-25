import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { makeMcp } from '../server/mcp.mjs'
import { review } from '../server/review.mjs'
import { suggestions } from '../server/suggestions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCloudApp } from '../cloud/http.mjs'
import { Store, random, worker } from '../server/store.mjs'
import { routeAgent } from '../server/agents.mjs'
import { setScheduleAccess } from '../server/agent-schedule.mjs'

const weekdays = [['09:15'], ['14:45'], ['10:00'], ['10:00'], ['11:15'], [], []]
const schedule = '/1/queue/schedule'
const one = { accountId: 1, posts: [{ text: 'Keep this draft intact' }] }
const two = { accountId: 2, posts: [{ text: 'Member post' }] }

function fixture(t) {
  const store = new Store({ live: true, zone: 'America/New_York' })
  t.after(() => store.db.close())
  for (const [i, platform] of ['x', 'linkedin', 'x'].entries())
    store.connect(
      platform,
      { id: String(i + 1), handle: '@demo' + i, name: 'Fixture' },
      { accessToken: random() },
    )
  const token = random(),
    other = random()
  const id = store.grant('Writer', [1, 2], token)
  store.grant('Second', [1], other)
  const permission = (accountId = 1, enabled = true) =>
    setScheduleAccess(store, { id, accountId, enabled, confirm: true })
  const call = (path, body, method = 'GET', agent = store.agent(token)) =>
    routeAgent({
      url: new URL('https://example.test/v2/social-sets' + path),
      agent,
      method,
      body,
      store,
    })
  return { store, id, token, other, permission, call }
}

test('Posting time access requires owner confirmation and a separately granted account', async (t) => {
  const { store, id, token, other, permission, call } = fixture(t)
  assert.equal((await call('/1')).manage_schedule, undefined)
  await assert.rejects(call(schedule), { status: 403 })
  assert.throws(() => permission(3), { status: 403 })
  assert.throws(() => setScheduleAccess(store, { id, accountId: 1, enabled: true }), { status: 422 })
  permission()
  assert.throws(() => permission(), { status: 409 })
  assert.equal((await call('/1')).manage_schedule, true)
  assert.equal((await call('/2')).manage_schedule, undefined)
  assert.deepEqual(store.agent(token).autoPublish, {})
  await assert.rejects(call(schedule, null, 'GET', store.agent(other)), { status: 403 })
  await assert.rejects(call('/2/queue/schedule'), { status: 403 })
  await assert.rejects(call('/3/queue/schedule'), { status: 403 })
  const old = store.agent(token)
  permission(1, false)
  await assert.rejects(call(schedule, null, 'GET', old), { status: 403 })
  permission(2)
  store.linkedInDraftAccess({ id, accountId: 2, enabled: false, confirm: true })
  store.linkedInDraftAccess({ id, accountId: 2, enabled: true, confirm: true })
  await assert.rejects(call('/2/queue/schedule'), { status: 403 })
  permission()
  store.revoke(id)
  await assert.rejects(call(schedule, null, 'GET', old), { status: 403 })
  assert.equal(store.get('SELECT count(*) AS n FROM agentSchedules').n, 0)
})

test('Weekly replacements need a matching revision, protect owner edits and never move an existing post', async (t) => {
  const { store, permission, call } = fixture(t)
  const d = store.create({ targets: [one] })
  const existing = store.change(d.id, d.version, 'approve', '2099-01-01T10:00:00Z')
  permission()
  const before = await call(schedule)
  assert.equal(before.timezone, 'America/New_York')
  assert.deepEqual(before.weekly_slots, Array(7).fill(['09:00', '15:00']))
  const put = (weekly_slots, revision = before.revision) =>
    call(schedule, { weekly_slots, revision }, 'PUT')
  for (const bad of [
    [],
    Array(7).fill([]),
    [['9:00'], ...weekdays.slice(1)],
    [['24:00'], ...weekdays.slice(1)],
    [Array(13).fill('10:30'), ...weekdays.slice(1)],
  ])
    await assert.rejects(put(bad), { status: 422 })
  await assert.rejects(
    call(schedule, { weekly_slots: weekdays, revision: before.revision, publish_at: 'now' }, 'PUT'),
    { status: 422 },
  )
  assert.deepEqual(await call(schedule), before)
  const revised = await put(weekdays)
  assert.notEqual(revised.revision, before.revision)
  assert.deepEqual(store.account(1).weeklySlots, weekdays)
  assert.deepEqual(store.draft(d.id), existing)
  await assert.rejects(put(weekdays), { status: 409 })
  store.slots(1, ['11:00'])
  await assert.rejects(put(weekdays, revised.revision), { status: 409 })
  const afterOwnerEdit = await call(schedule)
  permission(1, false)
  permission()
  await assert.rejects(put(weekdays, afterOwnerEdit.revision), { status: 409 })
  assert.deepEqual(store.account(1).slots, ['11:00'])
})

test('Next free slot applies only to the writer’s unapproved draft and respects private reservations on all destinations', async (t) => {
  const { store, token, other, permission, call } = fixture(t)
  const own = store.create({ targets: [one, two], tags: ['ready'], title: 'Review' }, store.agent(token))
  const first = store.nextSlot([1, 2])
  const hidden = store.create({ targets: [two], planAt: first })
  const expected = store.nextSlot([1, 2])
  const plan = (sid, d, version = 1, agent = store.agent(token)) =>
    call('/' + sid + '/drafts/' + d.id + '/next-slot', { version }, 'POST', agent)
  await assert.rejects(plan(1, own), { status: 403 })
  permission()
  await assert.rejects(plan(1, own), { status: 403 })
  permission(2)
  await assert.rejects(plan(2, own), { status: 404 })
  await assert.rejects(plan(2, hidden), { status: 404 })
  await assert.rejects(plan(1, own, 3), { status: 409 })
  await assert.rejects(
    call('/1/drafts/' + own.id + '/next-slot', { version: 1, publish_at: 'now' }, 'POST'),
    { status: 422 },
  )
  const result = await plan(1, own)
  assert.deepEqual(result, {
    social_set_id: 1,
    draft_id: own.id,
    version: 2,
    status: 'planned',
    plan_at: expected,
  })
  assert.notEqual(first, result.plan_at)
  const draft = store.draft(own.id)
  assert.equal(draft.status, 'draft')
  assert.equal(draft.scheduledAt, null)
  assert.equal(draft.planAt, expected)
  assert.deepEqual(draft.targets, own.targets)
  assert.deepEqual(draft.tags, own.tags)
  assert.equal(draft.title, own.title)
  await assert.rejects(plan(1, own, 2), { status: 409 })
  const different = store.create({ targets: [one] }, store.agent(other))
  await assert.rejects(plan(1, different), { status: 404 })
  let sends = 0
  await worker(store, {
    publish: () => {
      sends++
    },
  })()
  assert.equal(sends, 0)
  const scheduled = store.change(own.id, draft.version, 'approve', '2099-02-03T00:00:00Z')
  await assert.rejects(plan(1, own, scheduled.version), { status: 409 })
  permission(1, false)
  assert.deepEqual(store.draft(own.id), scheduled)
})

test('Cloud HTTP rejects permission writes by a writer and explicitly permits schedule reads and PUT only after owner grant', async (t) => {
  const { store, id, token } = fixture(t)
  const origin = 'https://example.test',
    password = random()
  const app = createCloudApp({
    store,
    origin,
    env: { OWNER_PASSWORD: password },
    sessions: new Map(),
    paused: true,
  })
  let cookie = ''
  const request = (path, method, body, writer = false) =>
    app.fetch(
      new Request(origin + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(writer ? { authorization: 'Bearer ' + token } : { cookie, origin, 'x-postdesk': 'owner' }),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  const path = '/v2/social-sets' + schedule
  const grant = (writer) =>
    request('/api/agent-schedule', 'POST', { id, accountId: 1, enabled: true, confirm: true }, writer)
  assert.equal((await grant(false)).status, 401)
  assert.equal((await grant(true)).status, 403)
  assert.equal((await request(path, 'GET', null, true)).status, 403)
  const login = await request('/api/login', 'POST', { password })
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await grant(false)).status, 200)
  const { revision } = await (await request(path, 'GET', null, true)).json()
  const update = await request(path, 'PUT', { revision, weekly_slots: weekdays }, true)
  assert.equal(update.status, 200)
  assert.deepEqual((await update.json()).weekly_slots, weekdays)
  assert.equal((await request(path, 'DELETE', {}, true)).status, 405)
  assert.equal((await request('/api/slots', 'POST', { id: 1, slots: ['07:15'] }, true)).status, 403)
})

test('Proposing a slot cannot dismiss a pending owner revision request', async (t) => {
  const { store, call, token, permission } = fixture(t)
  permission()
  const d = store.create({ targets: [one] }, store.agent(token))
  const comment = review(store, d.id, 'POST', { version: 1, text: 'Please revise.' }).comments[0]
  const result = suggestions(store, d.id, 'POST', {
    action: 'request',
    version: 1,
    comment_id: comment.id,
  })
  await assert.rejects(
    call('/1/drafts/' + d.id + '/next-slot', { version: 1 }, 'POST'),
    /pending revision request/,
  )
  assert.deepEqual(suggestions(store, d.id, 'GET').request, result.request)
  assert.deepEqual(store.draft(d.id), d)
})

test('MCP reads, replaces and proposes slots without acquiring publishing access', async (t) => {
  const { store, token, permission } = fixture(t)
  const origin = 'https://example.test'
  const app = createCloudApp({
    store,
    origin,
    env: { OWNER_PASSWORD: random() },
    sessions: new Map(),
    paused: true,
  })
  const server = makeMcp({
    token,
    origin,
    fetchImpl: (url, options) => app.fetch(new Request(url, options)),
  })
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  const call = (name, args) => client.callTool({ name, arguments: { social_set_id: 1, ...args } })
  assert.equal((await call('get_posting_schedule')).isError, true)
  permission()
  const parse = (res) => {
    assert.equal(res.isError, false)
    return JSON.parse(res.content[0].text)
  }
  const { revision } = parse(await call('get_posting_schedule'))
  assert.deepEqual(
    parse(await call('update_posting_schedule', { revision, weekly_slots: weekdays })).weekly_slots,
    weekdays,
  )
  const d = store.create({ targets: [one] }, store.agent(token))
  const slot = parse(await call('plan_next_slot', { draft_id: d.id, version: d.version }))
  assert.equal(slot.status, 'planned')
  assert.equal(store.draft(d.id).planAt, slot.plan_at)
  assert.equal(store.draft(d.id).scheduledAt, null)
  assert.deepEqual(store.agent(token).autoPublish, {})
})
