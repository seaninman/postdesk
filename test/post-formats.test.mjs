import { routeAgent } from '../server/agents.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, worker, random } from '../server/store.mjs'
import { createProviders } from '../server/providers.mjs'
import { pollPayload, validateFormats } from '../server/post-formats.mjs'
import { articleContent } from '../server/article-content.mjs'
import { submitPost } from '../server/auto-publish.mjs'

const target = (accountId, ...texts) => ({
  accountId,
  posts: texts.map((text) => ({ text, mediaIds: [] })),
})
const auth = () => ({ accessToken: random(), expiresAt: Date.now() + 3600000 })
const x = { platform: 'x', identity: { id: '123' }, text: 'What should we make?', tokens: auth() }
const li = { platform: 'linkedin', identity: { id: 'abc' }, text: '', tokens: auth() }
const poll = { options: ['One', 'Two'], durationMinutes: 4320 }
const article = { title: 'Our first article' }
function fixture() {
  const store = new Store({ live: true })
  store.connect('x', { id: '123', name: 'Example', handle: '@example' }, auth())
  store.connect('linkedin', { id: 'abc', name: 'Person', handle: 'Person' }, auth())
  return store
}
function capture(responses) {
  const calls = [],
    usage = []
  const providers = createProviders({
    env: {},
    fetchImpl: async (url, init) => {
      calls.push({
        url,
        method: init.method,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      })
      const response = responses.shift()
      if (response instanceof Error) throw response
      return response
    },
    recordUsage: (_, activity) => usage.push(activity),
  })
  return { providers, calls, usage }
}

test('X sends the poll and reply audience at post level, LinkedIn uses content.poll with its own question', async () => {
  const { providers, calls } = capture([
    Response.json({ data: { id: '1234' } }),
    new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:5678' } }),
  ])
  await providers.publish({ ...x, poll, replySettings: 'verified' })
  await providers.publish({ ...li, poll: { ...poll, question: 'Which option?' } })
  assert.deepEqual(calls[0].body, {
    text: x.text,
    poll: { options: poll.options, duration_minutes: 4320 },
    reply_settings: 'verified',
  })
  assert.deepEqual(calls[1].body.content, {
    poll: {
      question: 'Which option?',
      options: [{ text: 'One' }, { text: 'Two' }],
      settings: { duration: 'THREE_DAYS' },
    },
  })
})

test('poll limits are platform specific and invalid combinations make no network requests', async () => {
  const { providers, calls } = capture([])
  for (const options of [
    ['1'],
    ['A', 'a '],
    ['', '2'],
    ['1', '2', '3', '4', '5'],
    ['1', 'z'.repeat(26)],
  ]) {
    assert.throws(() => pollPayload({ ...poll, options }, true))
  }
  for (const durationMinutes of [4, 10081, 1.5])
    assert.throws(() => pollPayload({ ...poll, durationMinutes }, true))
  for (const durationMinutes of [5, 10080])
    assert.equal(pollPayload({ ...poll, durationMinutes }, true).duration_minutes, durationMinutes)
  for (const durationMinutes of [1440, 4320, 10080, 20160])
    assert.ok(pollPayload({ ...poll, durationMinutes, question: 'Select' }, false))
  for (const fields of [
    { question: 'x'.repeat(141) },
    { question: 'Poll', durationMinutes: 2880 },
    { question: 'Poll', options: ['Yes', 'x'.repeat(31)] },
    {},
  ])
    assert.throws(() => pollPayload({ ...poll, ...fields }, false))
  for (const data of [
    { ...x, poll, replyTo: '1' },
    { ...x, poll, quoteId: '2' },
    { ...x, poll, article },
    { ...x, poll, images: [{ bytes: Buffer.of(1), mime: 'image/png' }] },
    { ...li, poll: { ...poll, question: 'Choose' }, repostUrn: 'urn:li:share:1' },
    { ...li, article },
    { ...li, replySettings: 'following' },
    { ...x, replySettings: 'everyone' },
  ])
    await assert.rejects(() => providers.publish(data))
  assert.equal(calls.length, 0)
})

test('only X articles accept long bodies and approved articles require a title and body', () => {
  const s = fixture()
  const long = 'p'.repeat(10001)
  const body = { ...target(1, long), article }
  assert.equal(s.validate({ targets: [body] }, null, 'api').targets[0].article.title, article.title)
  for (const fields of [
    target(1, long),
    target(2, long),
    { ...body, accountId: 2 },
    { ...body, article: { title: '' } },
    { ...body, article: { title: 'x'.repeat(101) } },
    { ...body, article: { title: 'Title\nSecond' } },
    { ...target(1, ''), article },
    { ...target(1, 'one', 'two'), article },
    { ...body, replySettings: 'mentionedUsers' },
    { ...body, madeWithAi: true },
    { ...body, poll },
    { ...body, quoteId: '123' },
    { ...target(1, 'x'.repeat(100001)), article },
  ])
    assert.throws(() => s.validate({ targets: [fields] }, null, 'api'))
  for (const fields of [
    { article },
    { poll },
    { replySettings: 'following' },
    { finisher: 'Share', ...target(1, 'a', 'b') },
  ]) {
    const t = { ...target(1, 'a'), ...fields }
    assert.throws(() => validateFormats(t, { platform: 'x', method: 'browser' }, null))
    assert.throws(() => validateFormats(t, { platform: 'x', method: 'api' }, 'browser'))
    assert.throws(() => submitPost(s, { targets: [t] }, { id: 1 }, 'sample'), /Auto-publish/)
  }
})

test('article syntax creates native X blocks and only standalone public X post links become embeds', () => {
  const { blocks, entities } = articleContent(
    '# Heading\n## Subheading\n> Quote\n- Bullet\n1. Step\nhttps://x.com/i/status/123\nhttps://example.com/i/status/123\n<script>alert(1)</script>',
  )
  assert.deepEqual(
    blocks.map((b) => b.type),
    [
      'header-one',
      'header-two',
      'blockquote',
      'unordered-list-item',
      'ordered-list-item',
      'atomic',
      'unstyled',
      'unstyled',
    ],
  )
  assert.deepEqual(blocks[5].entity_ranges, [{ offset: 0, length: 1, key: 0 }])
  assert.deepEqual(entities, [
    { key: '0', value: { type: 'post', mutability: 'immutable', data: { post_id: '123' } } },
  ])
})

test('article delivery uploads the cover, creates a draft and records the published post ID', async () => {
  const { providers, usage, calls } = capture([
    Response.json({ data: { id: '311' } }),
    Response.json({ data: { id: '312', title: article.title } }),
    Response.json({ data: { post_id: '313' } }),
  ])
  const result = await providers.publish({
    ...x,
    article,
    text: '# First\nBody',
    images: [{ mime: 'image/png', bytes: Buffer.of(1) }],
  })
  assert.deepEqual(result, { id: '313', url: 'https://x.com/i/status/313' })
  assert.equal(calls[1].url, 'https://api.x.com/2/articles/draft')
  assert.deepEqual(calls[1].body, {
    title: article.title,
    cover_media: { media_category: 'tweet_image', media_id: '311' },
    content_state: {
      blocks: [
        { type: 'header-one', text: 'First' },
        { type: 'unstyled', text: 'Body' },
      ],
      entities: [],
    },
  })
  assert.equal(calls[2].url, 'https://api.x.com/2/articles/312/publish')
  assert.ok(calls.every((c) => c.method === 'POST'))
  assert.deepEqual(usage, ['upload', 'articleDraft', 'article'])
})

test('untrusted draft IDs cannot change the publish path and an ambiguous final write is quarantined', async () => {
  const bad = capture([Response.json({ data: { id: '../wrong' } })])
  await assert.rejects(() => bad.providers.publish({ ...x, article }), { uncertain: false })
  assert.equal(bad.calls.length, 1)
  for (const response of [
    Response.json({ data: { id: '987' } }),
    new Error('private body'),
    new Response('', { status: 503 }),
  ]) {
    const { providers, calls } = capture([Response.json({ data: { id: '981' } }), response])
    await assert.rejects(
      () => providers.publish({ ...x, article }),
      (err) => err.uncertain === true && !err.message.includes('private body'),
    )
    assert.equal(calls.length, 2)
  }
})

test('approved threads append one finisher using the first receipt and retry only a rejected last reply', async () => {
  const s = fixture()
  const t = {
    ...target(1, 'Opening', 'Second'),
    poll,
    replySettings: 'following',
    finisher: 'Share this',
  }
  const d = s.create({ targets: [t] })
  const calls = []
  const tick = worker(s, {
    publish: async ({ text, poll, replySettings, replyTo }) => {
      calls.push([text, poll, replySettings, replyTo])
      if (calls.length === 3) throw Object.assign(new Error('Rejected'), { uncertain: false })
      return { id: String(100 + calls.length) }
    },
  })
  await tick()
  assert.equal(calls.length, 0)
  s.change(d.id, d.version, 'approve', 'now')
  await tick()
  const failed = s.draft(d.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.receipts.length, 2)
  s.change(d.id, failed.version, 'approve', 'now')
  await tick()
  const closing = ['Share this\n\nhttps://x.com/i/status/101', undefined, undefined, '102']
  assert.deepEqual(calls, [
    ['Opening', poll, 'following', undefined],
    ['Second', undefined, undefined, '101'],
    closing,
    closing,
  ])
  assert.equal(s.draft(d.id).receipts.length, 3)
  for (const invalid of [
    { ...t, finisher: ' ' },
    { ...t, finisher: 'x'.repeat(270) },
    { ...t, posts: t.posts.slice(0, 1) },
    { ...t, posts: Array(25).fill(t.posts[0]) },
  ])
    assert.throws(() => s.validate({ targets: [invalid] }))
})

test('draft API preserves advanced formats and rejects long bodies pretending to be ordinary posts', async () => {
  const store = fixture()
  const agent = { id: 1, name: 'Sample writer', accountIds: [1, 2] }
  const post = (platforms) =>
    routeAgent({
      method: 'POST',
      url: new URL('http://127.0.0.1/v2/social-sets/1/drafts'),
      body: { platforms },
      agent,
      store,
      idempotencyKey: random(),
    })
  const ballot = { options: ['Yes', 'No'], duration_minutes: 1440 }
  const created = await post({
    x: {
      posts: [{ text: 'Worth it?' }, { text: 'Why?' }],
      finisher: 'Pass it on',
      reply_settings: 'following',
      poll: ballot,
    },
    linkedin: {
      account_id: 2,
      posts: [{ text: '' }],
      poll: { ...ballot, question: 'Should we ship it?' },
    },
  })
  assert.equal(created.status, 'draft')
  assert.deepEqual(created.platforms.x.poll, ballot)
  assert.equal(created.platforms.x.reply_settings, 'following')
  assert.equal(created.platforms.x.finisher, 'Pass it on')
  assert.equal(created.platforms.linkedin.poll.question, 'Should we ship it?')
  const posts = [{ text: 'text '.repeat(2500) }]
  assert.deepEqual((await post({ x: { article, posts } })).platforms.x.article, article)
  await assert.rejects(post({ x: { posts } }), { status: 422 })
  await assert.rejects(
    post({ x: { posts: [{ text: 'Original' }] }, linkedin: { account_id: 2, posts } }),
    { status: 422 },
  )
})
