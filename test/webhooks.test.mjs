import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { Store } from '../server/store.mjs'
import { webhooks } from '../server/webhooks.mjs'

const keys = () => ({
  POSTDESK_WEBHOOK_URL: 'https://events.example/api/private-path?key=hidden',
  POSTDESK_WEBHOOK_SECRET: randomBytes(32).toString('base64url'),
})
function fixture(t, live = true) {
  const store = new Store({ live })
  t.after(() => store.db.close())
  const accountId = store.connect(
    'x',
    { id: '123', name: 'Test writer', handle: '@writer' },
    { accessToken: 'fixture' },
  )
  const d = store.create({
    title: 'Private draft',
    targets: [{ accountId, posts: [{ text: 'Private content' }] }],
  })
  const env = keys(),
    sent = []
  let time = Date.now()
  const init = (send, config = env) =>
    webhooks(store, config, {
      now: () => time,
      send: async (url, options) => {
        sent.push({ url, ...options })
        return send ? send() : new Response(null, { status: 204 })
      },
    })
  const hooks = init()
  return { store, d, env, hooks, sent, init, advance: (n) => (time += n) }
}
const enable = (hooks, topics = ['drafts', 'comments', 'publishing']) =>
  hooks.update({ revision: hooks.status().revision, topics, confirm: true })

test('Webhooks only accept private operator configuration and owner-confirmed subscriptions', async (t) => {
  const { d, hooks, sent, init, env } = fixture(t)
  const initial = hooks.status()
  assert.ok(initial.configured)
  assert.deepEqual(initial.topics, [])
  assert.equal(initial.host, 'events.example')
  assert.ok(!JSON.stringify(initial).includes('private-path'))
  assert.ok(!JSON.stringify(initial).includes(env.POSTDESK_WEBHOOK_SECRET))
  hooks.event(d, 'created')
  await hooks.tick()
  assert.equal(sent.length, 0)
  for (const body of [
    { confirm: false },
    { topics: ['arbitrary'] },
    { topics: ['drafts', 'drafts'] },
    { url: 'https://other.example' },
  ]) {
    assert.throws(() =>
      hooks.update({ topics: ['drafts'], revision: initial.revision, confirm: true, ...body }),
    )
  }
  enable(hooks, ['drafts'])
  assert.throws(() => hooks.update({ topics: [], revision: initial.revision, confirm: true }), /changed/)
  hooks.event(d, 'comment', 10)
  assert.equal(hooks.due(), null)
  for (const url of [
    'http://receiver.example',
    'https://localhost',
    'https://foo.local',
    'https://0x7f000001/',
    'https://[::1]',
    'https://127.0.0.1',
    'https://hook.internal',
    'https://user@host.example/',
    'https://host.example:8443',
    'https://host.example/#private',
  ]) {
    const invalid = init(null, { ...env, POSTDESK_WEBHOOK_URL: url })
    assert.ok(!invalid.status().configured)
    assert.throws(() => enable(invalid), /Configure/)
  }
  assert.ok(!init(null, { ...env, POSTDESK_WEBHOOK_SECRET: 'short' }).status().configured)
  assert.ok(!fixture(t, false).hooks.status().configured)
})

test('Minimal signed envelopes include event IDs, never copy, destination credentials or unconfirmed browser posts', async (t) => {
  const { hooks, d, sent, env } = fixture(t)
  enable(hooks)
  const expected = {
    created: 'draft.created',
    comment: 'comment.created',
    resolved: 'comment.resolved',
    reopened: 'comment.reopened',
    revision_requested: 'revision.requested',
    revision_proposed: 'revision.proposed',
    posted: 'publication.succeeded',
    'manually confirmed on X': 'publication.confirmed',
    failed: 'publication.failed',
    uncertain: 'publication.uncertain',
    missed: 'publication.missed',
  }
  for (const action of [
    ...Object.keys(expected),
    'edited',
    'moved X reply to Posted (unverified)',
    'simulated',
  ])
    hooks.event(d, action, 8)
  assert.equal(hooks.status().pending, Object.keys(expected).length)
  await hooks.tick()
  assert.equal(sent.length, 4)
  await hooks.tick()
  await hooks.tick()
  assert.equal(hooks.due(), null)
  assert.equal(hooks.status().delivered, Object.keys(expected).length)
  const ids = new Set()
  for (const [index, req] of sent.entries()) {
    assert.equal(req.url, env.POSTDESK_WEBHOOK_URL)
    assert.equal(req.redirect, 'manual')
    assert.equal(req.credentials, 'omit')
    const timestamp = req.headers['X-Postdesk-Timestamp']
    const hmac = createHmac('sha256', env.POSTDESK_WEBHOOK_SECRET)
      .update(timestamp + '.' + req.body)
      .digest('hex')
    assert.equal(req.headers['X-Postdesk-Signature'], 'sha256=' + hmac)
    const event = JSON.parse(req.body)
    const type = Object.values(expected)[index]
    assert.deepEqual(event, {
      id: event.id,
      type,
      created_at: event.created_at,
      draft_id: d.id,
      version: d.version,
      account_ids: [1],
      ...(/^(comment|revision)\./.test(type) && { comment_id: 8 }),
    })
    assert.equal(String(Math.floor(Date.parse(event.created_at) / 1000)), timestamp)
    ids.add(event.id)
  }
  assert.equal(ids.size, sent.length)
})

test('Bounded retries survive restart, preserve event identity and renew timestamp signatures', async (t) => {
  const { init, d, sent, advance } = fixture(t)
  const fail = () => {
    throw Error('private error')
  }
  const first = init(fail)
  enable(first)
  first.event(d, 'failed')
  const start = first.due()
  await first.tick()
  assert.equal(first.due(), start + 60000)
  assert.equal(first.status().last.result, 'retrying')
  assert.ok(!JSON.stringify(first.status()).includes('private error'))
  const hooks = init(() => new Response(null, { status: 503 }))
  await hooks.tick()
  assert.equal(sent.length, 1)
  for (const ms of [60000, 300000, 1800000]) {
    advance(ms)
    await hooks.tick()
  }
  assert.equal(hooks.status().failed, 1)
  assert.equal(hooks.due(), null)
  assert.equal(sent.length, 4)
  assert.equal(new Set(sent.map((r) => r.body)).size, 1)
  assert.equal(new Set(sent.map((r) => r.headers['X-Postdesk-Signature'])).size, 4)
  const redirect = init(
    () => new Response(null, { status: 302, headers: { location: 'https://other.example' } }),
  )
  redirect.event(d, 'failed')
  await redirect.tick()
  assert.equal(redirect.due(), null)
  assert.equal(redirect.status().last.code, 302)
  assert.equal(sent.length, 5)
})

test('Webhook delivery leases recover interruption and owner disable invalidates in-flight completion', async (t) => {
  const { d, sent, init, advance } = fixture(t)
  let release
  const first = init(
    () =>
      new Promise((resolve) => {
        release = () => resolve(new Response(null, { status: 204 }))
      }),
  )
  enable(first)
  first.event(d, 'created')
  const delivering = first.tick()
  const next = init(() => new Response(null, { status: 429 }))
  await next.tick()
  assert.equal(sent.length, 1)
  advance(60000)
  await next.tick()
  assert.equal(sent.length, 2)
  enable(next, [])
  release()
  await delivering
  assert.equal(next.status().delivered, 0)
  assert.equal(next.due(), null)
  assert.deepEqual(next.status().topics, [])
})

test('Overflow, permanent deletion and destination rotation cannot orphan or redirect queued events', (t) => {
  const { store, d, init, hooks, env } = fixture(t)
  enable(hooks)
  for (let i = 0; i < 257; i++) hooks.event(d, 'created')
  assert.equal(hooks.status().pending, 256)
  assert.equal(hooks.status().dropped, 1)
  const rotated = init(null, { ...env, POSTDESK_WEBHOOK_URL: 'https://changed.example/' })
  assert.equal(rotated.due(), null)
  assert.deepEqual(rotated.status().topics, [])
  enable(rotated)
  rotated.event(d, 'created')
  assert.equal(rotated.status().pending, 1)
  const trash = store.change(d.id, d.version, 'trash')
  store.purgeDraft(d.id, trash.version)
  assert.equal(rotated.status().pending, 0)
})
