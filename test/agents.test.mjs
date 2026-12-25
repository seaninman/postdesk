import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { routeAgent } from '../server/agents.mjs'
import { makeMcp, apiOrigin } from '../server/mcp.mjs'

const scope = { id: 9, name: 'Test writer', accountIds: [1, 3] }
const user = {
  id: 1,
  name: 'Product A',
  platform: 'x',
  handle: '@product_a',
  remote: 'excluded',
}
const draft = {
  platforms: { x: { enabled: true, posts: [{ text: 'Test draft' }] } },
}
const both = {
  platforms: {
    ...draft.platforms,
    linkedin: { account_id: 3, posts: [{ text: 'Longer version' }] },
  },
}

function fixture() {
  const items = []
  const store = {
    accounts: () => [
      user,
      { ...user, id: 2, name: 'Product B', handle: '@product_b' },
      { id: 3, platform: 'linkedin', name: 'Profile A', handle: 'Profile A' },
    ],
    drafts(agent) {
      assert.equal(agent, scope)
      return items
    },
    create(data, agent, key) {
      assert.equal(agent, scope)
      const saved = {
        ...data,
        id: items.length + 1,
        version: 1,
        status: 'draft',
        key,
        internal: 'never return',
      }
      items.push(saved)
      return saved
    },
    update(id, data, version, agent) {
      assert.equal(agent, scope)
      assert.equal(version, items[id - 1].version)
      return Object.assign(items[id - 1], data, { version: version + 1 })
    },
  }
  const request = (method, suffix, body, key) =>
    routeAgent({
      method,
      url: new URL('http://127.0.0.1/v2/social-sets' + suffix),
      body,
      agent: scope,
      store,
      idempotencyKey: key,
    })
  return { request, items }
}

test('agent lists only the accounts granted to it and receives no provider details', async () => {
  const { request } = fixture()
  const page = await request('GET', '?limit=1')
  assert.deepEqual(page.results, [
    {
      id: 1,
      name: 'Product A',
      username: 'product_a',
      handle: '@product_a',
      platform: 'x',
    },
  ])
  assert.equal(page.count, 2)
  assert.equal(page.next, '/v2/social-sets?limit=1&offset=1')
  assert.equal((await request('GET', '/3/')).platform, 'linkedin')
  await assert.rejects(request('GET', '/2/drafts'), { status: 403 })
  await assert.rejects(request('GET', '?limit=100'), { status: 422 })
  await assert.rejects(
    routeAgent({
      method: 'GET',
      url: new URL('http://localhost/v2/social-sets'),
    }),
    { status: 401 },
  )
})

test('cross-posts need an explicit authorized destination and separate network content', async () => {
  const { request, items } = fixture()
  const data = await request('POST', '/1/drafts/', both, 'writer-A.1')
  assert.deepEqual(
    items[0].targets.map((t) => t.accountId),
    [1, 3],
  )
  assert.equal(items[0].key, 'writer-A.1')
  assert.equal(data.platforms.linkedin.posts[0].text, 'Longer version')
  assert.equal('internal' in data, false)
  assert.equal((await request('GET', '/3/drafts')).count, 1)
  assert.equal((await request('GET', '/3/drafts/1')).social_set_id, 3)
  await assert.rejects(request('PATCH', '/3/drafts/1', { draft_title: 'Changed', version: 1 }), {
    status: 422,
  })
  for (const account_id of [undefined, 1, 2, 99]) {
    const input = structuredClone(both)
    input.platforms.linkedin.account_id = account_id
    await assert.rejects(request('POST', '/1/drafts', input), {
      status: account_id === undefined ? 422 : 403,
    })
  }
  await assert.rejects(request('POST', '/3/drafts', both), { status: 422 })
  const li = await request('POST', '/3/drafts', {
    platforms: { linkedin: { posts: [{ text: 'Profile only' }] } },
  })
  assert.equal(li.platforms.linkedin.account_id, 3)
  await assert.rejects(request('GET', '/1/drafts/2'), { status: 404 })
  items[0].targets.push({ accountId: 2, posts: [] })
  assert.equal((await request('GET', '/1/drafts')).count, 0)
  await assert.rejects(request('GET', '/1/drafts/1'), { status: 404 })
})

test('planning is inert, times are normalized to UTC and queue filters are inclusive', async () => {
  const { request, items } = fixture()
  const data = await request('POST', '/1/drafts', {
    ...draft,
    plan_at: '2099-05-09T19:45:00-05:00',
  })
  assert.equal(data.status, 'planned')
  assert.equal(data.scheduled_date, '2099-05-10T00:45:00.000Z')
  assert.equal(items[0].status, 'draft')
  assert.equal((await request('GET', '/1/drafts?status=planned')).count, 1)
  assert.equal((await request('GET', '/1/queue?end_date=2099-05-09')).days.length, 0)
  const day = (await request('GET', '/1/queue?start_date=2099-05-10&end_date=2099-05-10')).days[0]
  assert.equal(day.items[0].draft.id, data.id)
  await assert.rejects(request('GET', '/1/queue?start_date=2099-02-31'), {
    status: 422,
  })
  await assert.rejects(request('POST', '/1/drafts', { ...draft, plan_at: '2000-01-01T01:00:00Z' }), {
    status: 422,
  })
  await assert.rejects(request('POST', '/1/drafts', { ...draft, plan_at: '2099-05-09T19:45:00' }), {
    status: 422,
  })
  const plain = await request('PATCH', '/1/drafts/1', {
    version: 1,
    plan_at: null,
  })
  assert.equal(plain.status, 'draft')
  assert.equal((await request('GET', '/1/queue')).days.length, 0)
  Object.assign(items[0], {
    status: 'scheduled',
    scheduledAt: data.scheduled_date,
  })
  assert.equal((await request('GET', '/1/queue')).days[0].items[0].draft.status, 'scheduled')
  items[0].status = 'waiting'
  assert.equal((await request('GET', '/1/queue')).days[0].items[0].draft.status, 'waiting')
  assert.equal((await request('GET', '/1/drafts?status=waiting')).count, 1)
  await assert.rejects(request('PATCH', '/1/drafts/1', { version: 1, draft_title: 'Edit' }), {
    status: 409,
  })
})

test('all scheduling, approval, delete, and unsafe editing actions fail closed', async () => {
  const { request, items } = fixture()
  for (const publish_at of [null, 'now', 'next-free-slot', '2099-05-01T09:00:00Z']) {
    await assert.rejects(request('POST', '/1/drafts', { ...draft, publish_at }), { status: 403 })
  }
  await assert.rejects(request('POST', '/1/drafts', { ...draft, status: 'scheduled' }), { status: 422 })
  await assert.rejects(request('POST', '/1/drafts', draft, 'x'.repeat(181)), {
    status: 422,
  })
  await assert.rejects(
    request('POST', '/1/drafts', {
      platforms: { x: { ...draft.platforms.x, account_id: 2 } },
    }),
    { status: 403 },
  )
  assert.equal(items.length, 0)
  await request('POST', '/1/drafts', both)
  const edit = await request('PATCH', '/1/drafts/1', {
    draft_title: 'New',
    tags: ['launch'],
    version: 1,
  })
  assert.equal(edit.version, 2)
  assert.equal(edit.platforms.linkedin.account_id, 3)
  await assert.rejects(request('PATCH', '/1/drafts/1', { draft_title: 'Oops', version: 1 }), {
    status: 409,
  })
  await assert.rejects(request('PATCH', '/1/drafts/1', { draft_title: 'Oops' }), { status: 422 })
  await assert.rejects(request('PATCH', '/1/drafts/1', { publish_at: 'now', version: 2 }), {
    status: 403,
  })
  await assert.rejects(request('DELETE', '/1/drafts/1'), { status: 405 })
  await assert.rejects(request('POST', '/1/drafts/1/approve'), { status: 404 })
  await assert.rejects(request('POST', '/1/queue'), { status: 405 })
  items[0].status = 'scheduled'
  await assert.rejects(request('PATCH', '/1/drafts/1', { draft_title: 'Oops', version: 2 }), {
    status: 409,
  })
  assert.equal(items[0].title, 'New')
})

test('X threads preserve image IDs, disclosures, replies, and first-post quotes', async () => {
  const { request, items } = fixture()
  const url = 'https://x.com/test/status/1234567890123456789'
  const posts = [
    { text: 'A', media_ids: ['10', 11], made_with_ai: true },
    { text: 'B', made_with_ai: true },
  ]
  const create = (x) => request('POST', '/1/drafts', { platforms: { x } })
  const preview = { id: '1234567890123456789', handle: '@test', text: 'Parent' }
  const reply = await create({
    posts,
    settings: { reply_to_url: url + '?s=1', reply_preview: preview },
  })
  assert.equal(items[0].targets[0].replyTo, '1234567890123456789')
  assert.deepEqual(items[0].targets[0].posts[0].mediaIds, [10, 11])
  assert.match(reply.platforms.x.settings.reply_to_url, /\/status\/1234567890123456789$/)
  assert.equal(reply.platforms.x.posts[1].made_with_ai, true)
  assert.deepEqual(reply.platforms.x.settings.reply_preview, preview)
  assert.deepEqual(items[0].targets[0].replyPreview, preview)
  await create({ posts: [{ text: 'Quote', quote_post_url: url }] })
  assert.equal(items[1].targets[0].quoteId, '1234567890123456789')
  for (const x of [
    {
      posts: [{ text: 'A', quote_post_url: url }],
      settings: { reply_to_url: url },
    },
    { posts, settings: { reply_preview: preview } },
    { posts, settings: { reply_to_url: url, reply_preview: { ...preview, id: '1111' } } },
    {
      posts,
      settings: {
        reply_to_url: url,
        reply_preview: { ...preview, profile_image_url: 'https://third.example/pixel.png' },
      },
    },
    { posts: [{ text: 'A' }, { text: 'B', quote_post_url: url }] },
    { posts: [{ text: 'A', media_ids: [10, '10'] }] },
    {
      posts: [{ text: 'A', quote_post_url: 'https://example.org/test/status/1' }],
    },
    { posts: [{ text: 'A' }, { text: 'B', paid_partnership: true }] },
  ])
    await assert.rejects(create(x), { status: 422 })
})

test('MCP accepts loopback or HTTPS origins without embedded credentials, paths, or queries', () => {
  assert.equal(apiOrigin(), 'http://127.0.0.1:4317')
  assert.equal(apiOrigin('http://localhost:4400'), 'http://127.0.0.1:4400')
  assert.equal(apiOrigin('https://host.example/'), 'https://host.example')
  for (const bad of [
    'http://host.example',
    'https://name@host.example',
    'https://host.example/path',
    'ftp://127.0.0.1',
    'https://host.example/?key=1',
  ])
    assert.throws(() => apiOrigin(bad))
})

test('SDK client calls scoped MCP tools through REST and never receives raw HTTP errors', async (t) => {
  const { request } = fixture()
  const calls = []
  const server = makeMcp({
    token: 'fixture',
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts })
      if (url.pathname.endsWith('/queue')) return new Response('redacted message', { status: 403 })
      const body = opts.body && JSON.parse(opts.body)
      const data = await request(
        opts.method,
        url.pathname.slice('/v2/social-sets'.length) + url.search,
        body,
        opts.headers['Idempotency-Key'],
      )
      return Response.json(data)
    },
  })
  const client = new Client({ name: 'unit-test', version: '1.0.0' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await server.connect(left)
  await client.connect(right)
  t.after(async () => {
    await client.close()
    await server.close()
  })
  const tools = (await client.listTools()).tools
  assert.equal(tools.length, 16)
  assert.ok(tools.find((t) => t.name === 'publish_x_post').annotations.openWorldHint)
  assert.equal(
    tools.some(
      (t) =>
        /approve|schedule|delete/.test(t.name) &&
        !['get_posting_schedule', 'update_posting_schedule'].includes(t.name),
    ),
    false,
  )
  const args = { ...draft, social_set_id: 1, idempotency_key: 'test-01' }
  const res = await client.callTool({ name: 'create_draft', arguments: args })
  assert.equal(res.isError, false)
  assert.equal(JSON.parse(res.content[0].text).status, 'draft')
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer fixture')
  assert.equal(calls[0].opts.headers['Idempotency-Key'], 'test-01')
  assert.equal(calls[0].opts.redirect, 'error')
  assert.equal(calls[0].url.href, 'http://127.0.0.1:4317/v2/social-sets/1/drafts')
  const bad = await client.callTool({
    name: 'create_draft',
    arguments: { ...args, publish_at: 'now' },
  })
  assert.equal(bad.isError, true)
  assert.equal(calls.length, 1)
  await client.callTool({
    name: 'publish_x_post',
    arguments: { social_set_id: 1, idempotency_key: 'post-02', text: 'Example' },
  })
  assert.equal(JSON.parse(calls.at(-1).opts.body).publish_at, 'now')
  assert.equal(calls.at(-1).opts.headers['Idempotency-Key'], 'post-02')
  const blocked = await client.callTool({
    name: 'get_queue',
    arguments: { social_set_id: 1 },
  })
  assert.equal(blocked.isError, true)
  assert.doesNotMatch(JSON.stringify(blocked), /fixture|redacted message/)
})
