import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, random } from '../server/store.mjs'
import { review } from '../server/review.mjs'
import { suggestions } from '../server/suggestions.mjs'
import { routeAgent } from '../server/agents.mjs'

function setup(t) {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  for (const [platform, id] of [
    ['x', '123'],
    ['linkedin', 'profile'],
  ]) {
    store.connect(platform, { id, name: id, handle: id }, { accessToken: random() })
  }
  function grant(name) {
    const token = random()
    store.grant(name, [1, 2], token)
    return store.agent(token)
  }
  const writer = grant('Original writer'),
    other = grant('Different writer')
  const original = {
    title: 'Example',
    tags: ['launch'],
    planAt: '2030-04-01T14:00:00Z',
    targets: [
      { accountId: 1, replyTo: '987', posts: [{ text: 'Initial' }, { text: 'Second' }] },
      { accountId: 2, posts: [{ text: 'LinkedIn' }] },
    ],
  }
  const d = store.create(original, writer)
  const comment = review(store, d.id, 'POST', {
    version: d.version,
    text: 'Please make this more specific.',
  }).comments[0]
  const owner = (action, params = {}) =>
    suggestions(store, d.id, 'POST', { version: d.version, action, ...params })
  const ask = () => owner('request', { comment_id: comment.id }).request
  const call = (path, body, agent = writer, method = body ? 'POST' : 'GET') =>
    routeAgent({
      store,
      agent,
      method,
      url: new URL('https://workspace.example/v2/social-sets/1/' + path),
      body,
    })
  const resource = 'drafts/' + d.id + '/suggestions'
  const proposal = (request_id) => ({
    version: d.version,
    request_id,
    note: 'Broader context',
    edits: [
      { account_id: 1, post_index: 0, text: 'Improved first post' },
      { account_id: 2, post_index: 0, text: 'Improved LinkedIn copy' },
    ],
  })
  return { store, writer, other, original, d, comment, owner, ask, call, resource, proposal }
}

test('Scoped feedback, encrypted proposal and owner acceptance preserve draft metadata and never publish', async (t) => {
  const { store, d, ask, call, resource, other, owner, proposal, comment } = setup(t)
  const { request_id } = ask()
  const requests = await call('requests')
  assert.deepEqual(requests.results, [
    { request_id, version: d.version, draft_id: d.id, comment_id: comment.id, feedback: comment.text },
  ])
  assert.deepEqual((await call('requests', null, other)).results, [])
  await assert.rejects(call(resource, null, other), { status: 404 })
  await assert.rejects(call(resource, proposal(request_id), other), { status: 404 })
  await assert.rejects(
    call('drafts/' + d.id, { version: d.version, draft_title: 'Bypass' }, undefined, 'PATCH'),
    { status: 409 },
  )
  const input = proposal(request_id)
  const reply = await call(resource, input)
  assert.deepEqual(reply.request.proposal, input)
  assert.deepEqual((await call('requests')).results, [])
  assert.ok(
    !Buffer.from(store.get('SELECT proposal FROM draftSuggestions').proposal).includes(
      'Improved first post',
    ),
  )
  assert.deepEqual(store.draft(d.id), d)
  await assert.rejects(call(resource, input), { status: 409 })
  await assert.rejects(call(resource, { action: 'accept', version: d.version, request_id }), {
    status: 422,
  })
  assert.throws(() => owner('cancel', { request_id }), { status: 409 })
  owner('accept', { request_id })
  const revised = store.draft(d.id)
  const expected = structuredClone(d.targets)
  expected[0].posts[0].text = input.edits[0].text
  expected[1].posts[0].text = input.edits[1].text
  assert.deepEqual(revised.targets, expected)
  for (const field of ['title', 'tags', 'agentId', 'planAt', 'status', 'receipts', 'scheduledAt'])
    assert.deepEqual(revised[field], d[field])
  assert.equal(revised.version, d.version + 1)
  assert.equal(review(store, d.id, 'GET').comments[0].resolved, true)
  assert.deepEqual(review(store, d.id, 'GET', null, null, d.version).targets, d.targets)
  assert.equal(suggestions(store, d.id, 'GET').request, null)
  assert.throws(() => owner('accept', { request_id }), { status: 409 })
})
test('Revisions require an owner request, unique edits and the exact request and draft version', async (t) => {
  const { store, d, ask, owner, proposal, call, resource, comment } = setup(t)
  await assert.rejects(call(resource, proposal(1)), { status: 409 })
  const agentComment = (
    await call('drafts/' + d.id + '/comments', { version: d.version, text: 'My comment' })
  ).comments.at(-1)
  assert.throws(() => owner('request', { comment_id: agentComment.id }), { status: 409 })
  const first = ask()
  assert.throws(ask, { status: 409 })
  const input = proposal(first.request_id)
  for (const bad of [
    { version: 99 },
    { edits: [] },
    { edits: [input.edits[0], input.edits[0]] },
    { publish_at: 'now' },
    ...[
      { text: '  ' },
      { text: 'Initial' },
      { account_id: 99 },
      { post_index: 2 },
      { media_ids: [23] },
    ].map((change) => ({ edits: [{ ...input.edits[0], ...change }] })),
  ])
    await assert.rejects(call(resource, { ...input, ...bad }), (e) => [409, 422].includes(e.status))
  owner('cancel', { request_id: first.request_id })
  const second = ask()
  assert.notEqual(first.request_id, second.request_id)
  await assert.rejects(call(resource, input), { status: 409 })
  await call(resource, proposal(second.request_id))
  owner('reject', { request_id: second.request_id })
  assert.deepEqual(store.draft(d.id), d)
  assert.equal(review(store, d.id, 'GET').comments[0].resolved, false)
  const third = ask()
  review(store, d.id, 'POST', { version: d.version, comment_id: comment.id, resolved: true })
  assert.equal(suggestions(store, d.id, 'GET').request, null)
  await assert.rejects(call(resource, proposal(third.request_id)), { status: 409 })
})
test('A changed destination grant, owner edit, state transition or revocation expires pending revisions', async (t) => {
  const { store, d, ask, owner, proposal, writer, call, resource, original } = setup(t)
  const first = ask()
  store.linkedInDraftAccess({ id: writer.id, accountId: 2, enabled: false, confirm: true })
  assert.equal(store.get('SELECT COUNT(*) AS n FROM draftSuggestions').n, 0)
  assert.throws(ask, { status: 409 })
  store.linkedInDraftAccess({ id: writer.id, accountId: 2, enabled: true, confirm: true })
  await assert.rejects(call(resource, proposal(first.request_id)), { status: 409 })
  const second = ask()
  await call(resource, proposal(second.request_id))
  store.update(d.id, { ...original, title: 'Latest edit' }, d.version)
  assert.throws(() => owner('accept', { request_id: second.request_id }), { status: 409 })
  assert.equal(store.draft(d.id).title, 'Latest edit')
  assert.equal(store.get('SELECT COUNT(*) AS n FROM draftSuggestions').n, 0)
  const requestAgain = () => owner('request', { version: 2, comment_id: second.comment_id })
  requestAgain()
  store.change(d.id, 2, 'archive')
  assert.equal(store.get('SELECT COUNT(*) AS n FROM draftSuggestions').n, 0)
  const next = store.create(original, writer)
  const cid = review(store, next.id, 'POST', { version: 1, text: 'Change this' }).comments[0].id
  suggestions(store, next.id, 'POST', { version: 1, action: 'request', comment_id: cid })
  store.revoke(writer.id)
  assert.equal(store.get('SELECT COUNT(*) AS n FROM draftSuggestions').n, 0)
})
