import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, worker, random } from '../server/store.mjs'
import { setPublishing } from '../server/auto-publish.mjs'
import { routeAgent } from '../server/agents.mjs'

const post = (text) => ({ platforms: { x: { posts: [{ text }] } } })
const now = (text) => ({ ...post(text), publish_at: 'now' })

function fixture(t) {
  const store = new Store({ live: true, replies: true, quotes: true })
  t.after(() => store.db.close())
  for (const [i, platform] of ['x', 'x', 'linkedin', 'x'].entries())
    store.connect(
      platform,
      { id: String(i + 1), handle: '@profile' + i, name: 'Test' },
      { accessToken: random(), expiresAt: Date.now() + 3600000 },
    )
  store.addBrowser('Browser', '@browser')
  const key = random(),
    other = random()
  const id = store.grant('Writer', [1, 2, 3, 5], key)
  store.grant('Other', [1], other)
  const request = (body, idem, account = 1, token = key, paused = false) =>
    routeAgent({
      store,
      agent: store.agent(token),
      paused,
      method: 'POST',
      url: new URL('https://workspace.example/v2/social-sets/' + account + '/drafts'),
      body,
      idempotencyKey: idem,
    })
  const allow = (cap = 2, accountId = 1, confirm = true) =>
    setPublishing(store, { id, accountId, cap, confirm })
  return { store, id, allow, request, other }
}

test('only the selected writer and X API profile can explicitly submit an original post', async (t) => {
  const { store, allow, request, other } = fixture(t)
  await assert.rejects(request(now('No'), 'first'), { status: 403 })
  for (const account of [3, 4, 5]) assert.throws(() => allow(1, account), { status: 403 })
  for (const cap of [1.5, -1, 26, '1', null]) assert.throws(() => allow(cap), { status: 422 })
  assert.throws(() => allow(1, 1, false), { status: 422 })
  const draft = await request(post('Review me'), 'draft')
  allow()
  await assert.rejects(request(now('Review me'), 'draft'), { status: 409 })
  assert.equal(store.draft(draft.id).status, 'draft')
  assert.equal((await request(post('Another draft'))).status, 'draft')
  await assert.rejects(request(now('Missing key')), { status: 422 })
  await assert.rejects(request(now('Other account'), 'other', 2), { status: 403 })
  await assert.rejects(request(now('Different writer'), 'other', 1, other), { status: 403 })
  await assert.rejects(request(now('Paused'), 'pause', 1, undefined, true), { status: 409 })
  const link = 'https://x.com/sample/status/123'
  for (const body of [
    { ...now('Proposed'), plan_at: '2099-01-01T12:00:00Z' },
    { ...now('Schedule'), publish_at: '2099-01-01T12:00:00Z' },
    {
      ...now('Reply'),
      platforms: { x: { posts: [{ text: 'Reply' }], settings: { reply_to_url: link } } },
    },
    { ...now('Quote'), platforms: { x: { posts: [{ text: 'Quote', quote_post_url: link }] } } },
    { ...now('Thread'), platforms: { x: { posts: [{ text: 'One' }, { text: 'Two' }] } } },
    {
      ...now('Cross'),
      platforms: { ...post('Cross').platforms, linkedin: { account_id: 3, posts: [{ text: 'Other' }] } },
    },
    ...[
      { article: { title: 'Title' } },
      { poll: { options: ['Yes', 'No'], duration_minutes: 60 } },
      { reply_settings: 'following' },
      { posts: [{ text: 'Photos', media_ids: [1, 2, 3, 4, 5] }] },
    ].map((options) => ({ ...now('New'), platforms: { x: { posts: [{ text: 'New' }], ...options } } })),
    now('a'.repeat(281)),
  ])
    await assert.rejects(request(body, 'invalid'), (e) => [403, 422].includes(e.status))
  assert.equal(store.drafts().length, 2)
})

test('atomic quota, delivery, duplicate detection and idempotency survive retries and toggles', async (t) => {
  const { store, allow, request } = fixture(t)
  allow(1)
  const body = now('One original https://example.org')
  const queued = await request(body, 'original')
  assert.equal(queued.status, 'scheduled')
  assert.equal((await request(body, 'original')).id, queued.id)
  await assert.rejects(request(post('One original https://example.org'), 'original'), { status: 409 })
  await assert.rejects(request(now('New post'), 'new'), { status: 429 })
  assert.equal(store.drafts().length, 1)
  const sends = []
  const tick = worker(store, {
    publish: async (data) => {
      sends.push(data)
      return { id: '987' }
    },
  })
  await tick()
  assert.equal((await request(body, 'original')).status, 'posted')
  await tick()
  assert.deepEqual(
    sends.map((s) => s.identity.handle),
    ['@profile0'],
  )
  allow(0)
  allow(1)
  await assert.rejects(request(now('New post'), 'new'), { status: 429 })
  store.run('UPDATE agentPosts SET accepted=0')
  await assert.rejects(request(body, 'again'), { status: 409 })
  assert.equal(store.drafts().length, 1)
  assert.equal((await request(now('New post'), 'new')).status, 'scheduled')
})

test('disable or revoke returns pending sends to drafts, preserving owner approvals and other profiles', async (t) => {
  const { store, id, allow, request } = fixture(t)
  allow()
  allow(1, 2)
  const first = await request(now('Cancel this'), 'one')
  const second = await request(now('Other account'), 'two', 2)
  const manual = await request(now('Revised by owner'), 'three')
  const back = store.change(manual.id, manual.version, 'cancel')
  store.change(manual.id, back.version, 'approve', 'now')
  assert.equal(allow(0).cancelled, 1)
  assert.equal(store.draft(first.id).status, 'draft')
  assert.equal(store.draft(second.id).status, 'scheduled')
  allow()
  assert.equal((await request(now('Cancel this'), 'one')).status, 'draft')
  store.revoke(id)
  assert.equal(store.draft(second.id).status, 'draft')
  assert.equal(store.draft(manual.id).status, 'scheduled')
  assert.equal(store.get('SELECT count(*) AS n FROM agentPublishing').n, 0)
})

test('LinkedIn draft access is reversible without changing existing X grants or authorizing delivery', async (t) => {
  const { store, id, allow, request } = fixture(t)
  allow(2)
  const change = (enabled, props = {}) =>
    store.linkedInDraftAccess({ id, accountId: 3, enabled, confirm: true, ...props })
  const initial = store.agents()[0]
  const body = { platforms: { linkedin: { posts: [{ text: 'Review this' }] } } }
  assert.throws(() => change(false, { confirm: false }), { status: 422 })
  assert.throws(() => change(true, { accountId: 4 }), { status: 403 })
  assert.throws(() => change(true), { status: 409 })
  change(false)
  await assert.rejects(request(body, 'disabled', 3), { status: 403 })
  change(true)
  const draft = await request(body, 'enabled', 3)
  assert.equal(draft.status, 'draft')
  await assert.rejects(request({ ...body, publish_at: 'now' }, 'invalid', 3), { status: 403 })
  assert.throws(() => allow(2, 3), { status: 403 })
  change(false)
  await assert.rejects(request(body, 'enabled', 3), { status: 403 })
  assert.equal(store.draft(draft.id).status, 'draft')
  const updated = store.agents()[0]
  assert.deepEqual(updated.accountIds, [1, 2, 5])
  assert.deepEqual(updated.autoPublish, initial.autoPublish)
  const lone = store.grant('LinkedIn writer', [3], random())
  assert.throws(() => change(false, { id: lone }), { status: 409 })
  store.revoke(id)
  assert.throws(() => change(true), { status: 404 })
})
