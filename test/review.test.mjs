import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, worker } from '../server/store.mjs'
import { routeAgent } from '../server/agents.mjs'
import { review } from '../server/review.mjs'
const writer = { id: 1, name: 'Fixture', accountIds: [1, 2] }
const make = (text, mediaIds = []) => ({ targets: [{ accountId: 1, posts: [{ text, mediaIds }] }] })
function setup(t) {
  const s = new Store({ live: true })
  t.after(() => s.db.close())
  for (const [platform, id] of [
    ['x', '123'],
    ['linkedin', 'member'],
  ])
    s.connect(
      platform,
      { id, name: id, handle: id },
      { accessToken: 'test', expiresAt: Date.now() + 3600000 },
    )
  return s
}
const call = (store, path, body, agent = writer, method = body ? 'POST' : 'GET') =>
  routeAgent({
    store,
    method,
    url: new URL('https://example.org/v2/social-sets/1/drafts' + path),
    agent,
    body,
  })
test('Writer feedback is limited to its own active grant. Only owners resolve and restore.', async (t) => {
  const s = setup(t),
    d = s.create(make('Initial'), writer),
    path = '/' + d.id + '/comments'
  const first = review(s, d.id, 'POST', { version: 1, text: 'Private feedback' }).comments[0]
  assert.equal((await call(s, path)).comments[0].text, 'Private feedback')
  assert.ok(!Buffer.from(s.get('SELECT body FROM draftComments').body).includes('Private feedback'))
  for (const agent of [
    { ...writer, id: 55 },
    { ...writer, accountIds: [2] },
  ])
    await assert.rejects(call(s, path, null, agent), (e) => [403, 404].includes(e.status))
  for (const action of [
    { restore: 1 },
    { resolved: true, comment_id: first.id },
    { text: '', parent_id: first.id },
  ])
    await assert.rejects(call(s, path, { ...action, version: 1 }))
  const response = await call(s, path, { version: 1, text: 'Got it', parent_id: first.id })
  assert.equal(response.comments[1].from_agent, true)
  assert.ok(!response.revisions)
  review(s, d.id, 'POST', { version: 1, comment_id: first.id, resolved: true })
  await assert.rejects(
    call(s, path, { version: 1, text: 'Again', parent_id: first.id }),
    /open conversation/,
  )
  const next = s.update(d.id, make('Changed'), d.version)
  await assert.rejects(call(s, path, { version: 1, text: 'stale' }), /Draft changed/)
  const gone = s.change(d.id, next.version, 'trash')
  await assert.rejects(call(s, path), /unavailable/)
  s.purgeDraft(d.id, gone.version)
  for (const table of ['draftComments', 'draftVersions'])
    assert.equal(s.all('SELECT * FROM ' + table).length, 0)
})
test('Bounded encrypted revisions restore content as a new version with the current planned time and no approval', (t) => {
  const s = setup(t)
  let d = s.create(make('Start'))
  for (let i = 0; i < 22; i++)
    d = s.update(
      d.id,
      { ...make('Revision number ' + i), planAt: i === 21 ? '2030-01-01T10:00:00Z' : null },
      d.version,
    )
  const { revisions } = review(s, d.id, 'GET')
  assert.equal(revisions.length, 20)
  assert.ok(!Buffer.from(s.get('SELECT data FROM draftVersions').data).includes('Revision number'))
  assert.throws(() => review(s, d.id, 'POST', { version: d.version, restore: 1 }), /no longer/)
  assert.throws(() => review(s, d.id, 'POST', { version: d.version - 1, restore: 5 }), /Draft changed/)
  const restored = review(s, d.id, 'POST', { version: d.version, restore: 5 })
  assert.equal(restored.targets[0].posts[0].text, 'Revision number 3')
  assert.equal(restored.planAt, d.planAt)
  assert.equal(restored.status, 'draft')
  assert.equal(restored.version, d.version + 1)
  assert.equal(
    review(s, d.id, 'GET', null, null, d.version).targets[0].posts[0].text,
    'Revision number 21',
  )
})
test('A retained revision protects shared attachments through trash cleanup', (t) => {
  const s = setup(t)
  const img = s.insertImage(Buffer.from('fixture'), 'image/jpeg', 'picture')
  const d = s.create(make('Visual', [img.id])),
    copy = s.create(make('Other', [img.id]))
  s.update(d.id, make('Edited'), 1)
  s.purgeDraft(copy.id, s.change(copy.id, 1, 'trash').version)
  assert.equal(
    review(s, d.id, 'POST', { version: 2, restore: 1 }).targets[0].posts[0].mediaIds[0],
    img.id,
  )
  s.purgeDraft(d.id, s.change(d.id, 3, 'trash').version)
  assert.ok(!s.get('SELECT 1 FROM media WHERE id=?', img.id))
})
test('New fields round-trip across both networks. Worker sends the finisher after recording the first receipt.', async (t) => {
  const s = setup(t),
    x = {
      posts: [{ text: 'Part 1' }, { text: 'Part 2' }],
      reply_settings: 'following',
      finisher: 'Start here',
      poll: { options: ['Yes', 'No'], duration_minutes: 60 },
    },
    linkedin = {
      account_id: 2,
      posts: [{ text: 'Hello @Example' }],
      mentions: [{ name: 'Example', organization_id: '123' }],
    }
  const d = await call(s, '', { platforms: { x, linkedin } })
  const read = await call(s, '/' + d.id)
  for (const k of ['poll', 'reply_settings', 'finisher']) assert.deepEqual(read.platforms.x[k], x[k])
  assert.deepEqual(read.platforms.linkedin.mentions, linkedin.mentions)
  s.change(d.id, d.version, 'approve', 'now')
  const sent = []
  await worker(s, {
    async publish(p) {
      sent.push(p)
      return { id: String(50 + sent.length) }
    },
  })()
  assert.equal(sent.length, 4)
  assert.equal(sent[0].poll.durationMinutes, 60)
  assert.equal(sent[1].poll, undefined)
  assert.equal(sent[2].text, 'Start here\n\nhttps://x.com/i/status/51')
  assert.equal(sent[2].replyTo, '52')
  assert.equal(sent[3].mentions[0].organizationId, '123')
})
test('Scheduled replies stop when verification expires before dispatch', async (t) => {
  const s = setup(t)
  s.checksEnabled = true
  const target = { ...make('Answer').targets[0], replyTo: '100' }
  s.cacheReply(1, '100', { eligible: true, preview: { id: '100' } })
  const d = s.create({ targets: [target] })
  s.change(d.id, d.version, 'approve', new Date(Date.now() + 60000).toISOString())
  s.run("UPDATE drafts SET scheduledAt='2020-01-01T00:00:00Z'")
  s.run('UPDATE replyChecks SET expires=0')
  let count = 0
  await worker(s, {
    publish() {
      count++
    },
  })()
  assert.equal(count, 0)
  assert.equal(s.draft(d.id).status, 'failed')
})
