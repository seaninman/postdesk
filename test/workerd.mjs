import { pdf } from './document-fixture.mjs'
import { Store } from '../server/store.mjs'
import { review } from '../server/review.mjs'
import { migrate } from '../scripts/cloud-migrate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { fixture, origin, random } from './workerd-fixture.mjs'

test('workerd checks owner, scoped drafts, encrypted settings and persistence across restart', async (t) => {
  const { start, request, login } = fixture(t)
  await start()
  await request('/api/state', null, 401)
  await login()
  assert.equal((await request('/api/state')).paused, true)
  const { id } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  assert.equal(id, 1)
  const { token } = await request('/api/grant', { accountIds: [id], name: 'Test writer' })
  assert.ok(token)
  const draft = await request(
    '/v2/social-sets/1/drafts',
    { platforms: { x: { posts: [{ text: 'Cloud draft' }] } } },
    200,
    token,
  )
  assert.equal(draft.status, 'draft')
  const reviewPath = '/api/review?id=' + draft.id
  const thread = '/v2/social-sets/1/drafts/' + draft.id + '/comments'
  await request(reviewPath, { version: 1, text: 'Owner feedback' })
  await request(reviewPath, null, 403, token)
  const feedback = await request(thread, null, 200, token)
  await request(thread, { version: 1, text: 'Received', parent_id: feedback.comments[0].id }, 200, token)
  const edited = await request('/api/save', {
    id: draft.id,
    version: 1,
    data: { targets: [{ accountId: id, posts: [{ text: 'Edited copy' }] }] },
  })
  await request('/api/state', null, 403, token)
  await start()
  const saved = await request(reviewPath)
  assert.equal(saved.comments.length, 2)
  assert.equal(saved.revisions[0].version, 1)
  const restored = await request(reviewPath, { version: edited.version, restore: 1 })
  const state = await request('/api/state')
  assert.equal(state.drafts[0].targets[0].posts[0].text, 'Cloud draft')
  assert.equal(state.mediaEnabled, false)
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const gone = await request('/api/change', { id: draft.id, version: restored.version, action: 'trash' })
  assert.equal(gone.status, 'trashed')
  await request('/api/change', { id: draft.id, version: gone.version, action: 'purge' })
  await start()
  assert.equal((await request('/api/state')).providers.x.configured, true)
  assert.equal((await request('/api/state')).drafts.length, 0)
  await start({ OWNER_PASSWORD: random() })
  await request('/api/state', null, 401)
  await start({ WORKSPACE_KEY: random() })
  await request('/api/state', null, 503)
})
test('approved jobs survive a restart and alarms deliver once to an isolated X stub', async (t) => {
  const writes = []
  let creditChecks = 0
  const { start, request, login } = fixture(t, async (req) => {
    if (new URL(req.url).pathname === '/2/usage/credits') {
      creditChecks++
      assert.equal(req.method, 'GET')
      return Response.json({
        data: { total_balance: 7.75, prepaid_balance: 3.25, free_balance: 4.5, free_grants: [] },
      })
    }
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
    if (path === '/2/users/me')
      return Response.json({ data: { name: 'Test', username: 'example', id: '54321' } })
    if (path === '/2/tweets') {
      writes.push(await req.json())
      return Response.json({ data: { id: '98765' } })
    }
    return new Response(null, { status: 403 })
  })
  await start()
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  const state = new URL(link).searchParams.get('state')
  await start()
  const callback = '/oauth/x/callback?code=fixture&state=' + state
  assert.equal(await request(callback, null, 303), '/?connection=success')
  await request(callback, null, 403)
  await request('/api/delivery', { enabled: true })
  const { id, version } = await request('/api/create', {
    data: { targets: [{ accountId: 1, posts: [{ text: 'Cloud test' }] }] },
  })
  assert.equal(writes.length, 0)
  const at = new Date(Date.now() + 1100).toISOString()
  await request('/api/change', { id, version, action: 'approve', at })
  await start()
  for (let n = 0; n < 60 && !writes.length; n++) await new Promise((resolve) => setTimeout(resolve, 100))
  const posted = (await request('/api/state')).drafts[0]
  assert.equal(posted.status, 'posted')
  assert.equal(posted.receipts[0].id, '98765')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].text, 'Cloud test')
  const usage = (await request('/api/state')).usage
  assert.equal(usage.spent, 25)
  assert.equal(usage.balance, null)
  const { rows } = await request('/api/usage')
  assert.equal(rows.find((r) => r.activity === 'post').cost, 15)
  assert.equal(rows.find((r) => r.activity === 'user').account, 1)
  await request('/api/usage', { action: 'balance', revision: usage.revision, paid: 7000, free: 300 })
  await start()
  const refreshed = (await request('/api/state')).usage
  assert.equal(refreshed.balance.paid, 7000)
  assert.equal(refreshed.spent, 0)
  assert.equal((await request('/api/usage')).rows.length, 2)
  const refresh = { action: 'refresh', accountId: 1, revision: refreshed.revision, hourly: false }
  await request('/api/usage', refresh, 422)
  assert.equal(creditChecks, 0)
  const synced = await request('/api/usage', { ...refresh, confirm: true })
  assert.equal(synced.balance.total, 7750)
  assert.equal(synced.sync.nextAt, null)
  await start()
  assert.equal((await request('/api/state')).usage.balance.source, 'x')
  await request('/api/usage', { ...refresh, confirm: true, revision: synced.revision }, 429)
  assert.equal(creditChecks, 1)
  assert.equal(writes.length, 1)
})

test('offline migration commits metadata and private R2 bytes, then disables import', async (t) => {
  const { start, request, login, bindings, folder, dispatch, read } = fixture(t)
  const snapshot = join(folder, 'source.sqlite')
  const store = new Store({
    path: snapshot,
    key: Buffer.from(bindings.WORKSPACE_KEY, 'base64'),
    live: true,
  })
  const accountId = store.connect(
    'x',
    { id: '456', handle: '@author', name: 'Test' },
    { accessToken: random() },
  )
  const image = randomBytes(2_300_000)
  const { id } = store.insertImage(image, 'image/png', 'Test')
  const prior = store.create({
    targets: [{ accountId, posts: [{ text: 'First copy', mediaIds: [id] }] }],
  })
  review(store, prior.id, 'POST', { version: 1, text: 'Test comment' })
  store.update(
    prior.id,
    { targets: [{ accountId, posts: [{ text: 'Private draft', mediaIds: [id] }] }] },
    1,
  )
  store.db.close()
  const token = random()
  await start({ MIGRATION_TOKEN: token, POSTDESK_PAUSED: 'true' })
  await request('/api/state', null, 404)
  const receipt = await migrate({ snapshot, origin, token, fetchImpl: dispatch })
  assert.deepEqual(receipt, { accounts: 1, media: 1, drafts: 1 })
  await start()
  await request('/_migration', {}, 404)
  await request('/api/media/' + id, null, 401)
  await login()
  const state = await request('/api/state')
  assert.equal(state.paused, true)
  assert.equal(state.accounts[0].handle, '@author')
  assert.equal((await request('/api/review?id=' + prior.id)).comments[0].text, 'Test comment')
  assert.equal(
    (await request('/api/review?id=' + prior.id + '&revision=1')).targets[0].posts[0].text,
    'First copy',
  )
  assert.equal(state.drafts.length, 1)
  const res = await read('/api/media/' + id, { Range: 'bytes=17-52' })
  assert.equal(res.status, 206)
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(image.subarray(17, 53)))
  const d = state.drafts[0]
  const gone = await request('/api/change', { id: d.id, version: d.version, action: 'trash' })
  await request('/api/change', { id: d.id, version: gone.version, action: 'purge' })
  await request('/api/media/' + id, null, 404)
})

test('the button deployment fails closed with missing secrets and rejects alternate origins', async (t) => {
  const { start, dispatch } = fixture(t)
  const hosted = 'https://postdesk.fixture.workers.dev/api/setup'
  await start({ PUBLIC_ORIGIN: '', OWNER_PASSWORD: '' })
  assert.equal((await dispatch(hosted)).status, 503)
  await start({ PUBLIC_ORIGIN: '', WORKSPACE_KEY: '' })
  assert.equal((await dispatch(hosted)).status, 503)
  await start({ PUBLIC_ORIGIN: '' })
  const setup = await dispatch(hosted)
  assert.equal(setup.status, 200)
  assert.equal((await setup.json()).required, false)
  assert.equal((await dispatch('https://other.fixture.workers.dev/api/setup')).status, 404)
  assert.equal((await dispatch('http://postdesk.fixture.workers.dev/api/setup')).status, 404)
  await start()
  assert.equal((await dispatch(hosted)).status, 404)
})

test('workerd loads public reply context without passing the owner session or draft text', async (t) => {
  let count = 0
  const { start, request, login } = fixture(t, async (r) => {
    count++
    const u = new URL(r.url)
    assert.equal(u.origin + u.pathname, 'https://publish.x.com/oembed')
    assert.equal(u.searchParams.get('url'), 'https://x.com/i/status/1234')
    assert.equal(r.method, 'GET')
    assert.ok(!r.headers.has('cookie') && !r.headers.has('authorization') && !r.body)
    return Response.json({ url: 'https://x.com/parent/status/1234', html: '<p>Public context</p>' })
  })
  await start()
  await login()
  const { id: accountId } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { id: draftId } = await request('/api/create', {
    data: { targets: [{ accountId, replyTo: '1234', posts: [{ text: 'Private reply' }] }] },
  })
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await request('/api/reply-preview', { draftId, id: '1234' }), {
      preview: { id: '1234', handle: '@parent', text: 'Public context' },
    })
  assert.equal(count, 1)
})

test('paid check survives eviction and only explicit owner approval sends an eligible reply', async (t) => {
  const writes = []
  let reads = 0
  const { start, request, login } = fixture(t, async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
    if (path === '/2/users/me')
      return Response.json({ data: { id: '894', name: 'Writer', username: 'writer' } })
    if (path === '/2/tweets/1234') {
      reads++
      return Response.json({
        data: {
          id: '1234',
          author_id: '654',
          text: 'Question for @writer',
          entities: { mentions: [{ id: '894' }] },
        },
        includes: { users: [{ id: '654', name: 'Parent', username: 'parent', protected: false }] },
      })
    }
    if (path === '/2/tweets') {
      writes.push(await req.json())
      return Response.json({ data: { id: '54321' } })
    }
    return new Response(null, { status: 403 })
  })
  const settings = { X_REPLY_CHECKS: 'true' }
  await start(settings)
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  const state = new URL(link).searchParams.get('state')
  await request('/oauth/x/callback?code=fixture&state=' + state, null, 303)
  await request('/api/delivery', { enabled: true })
  const { id, version } = await request('/api/create', {
    data: { targets: [{ accountId: 1, replyTo: '1234', posts: [{ text: 'Answer' }] }] },
  })
  const approve = { id, version, action: 'approve', at: 'now' }
  await request('/api/change', approve, 422)
  const check = { id: '1234', draftId: id, version, accountId: 1, confirmPaid: true }
  assert.deepEqual(await request('/api/check-reply', check), { eligible: true })
  await start(settings)
  assert.deepEqual(await request('/api/check-reply', check), { eligible: true })
  assert.equal((await request('/api/reply-preview', check)).preview.text, 'Question for @writer')
  assert.equal(reads, 1)
  assert.equal(writes.length, 0)
  await request('/api/change', approve)
  for (let i = 0; i < 60 && !writes.length; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(writes.length, 1)
  assert.equal(writes[0].text, 'Answer')
  const { rows } = await request('/api/usage')
  assert.equal(rows.find((r) => r.activity === 'read').units, 1)
  assert.equal(rows.find((r) => r.activity === 'reply').cost, 15)
  assert.deepEqual(writes[0].reply, { in_reply_to_tweet_id: '1234' })
})

test('browser replies stay unverified across Worker restarts and are reversible without external calls', async (t) => {
  let external = 0
  const { start, login, request } = fixture(t, () => {
    external++
    return new Response(null, { status: 403 })
  })
  await start()
  await login()
  const { id: accountId } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { token } = await request('/api/grant', { accountIds: [accountId], name: 'Writer' })
  const d = await request('/api/create', {
    data: { targets: [{ accountId, replyTo: '1234', posts: [{ text: 'Reply' }] }] },
  })
  const pending = await request('/api/handoff', { id: d.id, version: d.version })
  const action = { id: d.id, version: pending.version, action: 'opened' }
  await request('/api/change', action, 403, token)
  const opened = await request('/api/change', action)
  assert.equal(opened.status, 'opened')
  await start()
  const saved = (await request('/api/state')).drafts[0]
  assert.deepEqual(saved, opened)
  assert.equal(saved.postedAt, null)
  assert.deepEqual(saved.receipts, [])
  const back = await request('/api/change', { id: saved.id, version: saved.version, action: 'resume' })
  assert.equal(back.status, 'draft')
  assert.deepEqual(back.targets, d.targets)
  assert.equal(external, 0)
})

test('only the owner can spend an analytics budget, reports survive eviction without X reads', async (t) => {
  const calls = []
  const { start, request, login } = fixture(t, async (req) => {
    const url = new URL(req.url)
    if (url.pathname === '/2/oauth2/token')
      return Response.json({ access_token: random(), expires_in: 7200 })
    if (url.pathname === '/2/users/me')
      return Response.json({ data: { name: 'Sample', username: 'sample', id: '123' } })
    calls.push(url.pathname)
    if (url.pathname === '/2/users/123')
      return Response.json({ data: { id: '123', public_metrics: { followers_count: 42 } } })
    if (url.pathname === '/2/users/123/tweets' && url.searchParams.get('max_results') === '10') {
      return Response.json({
        data: [
          {
            author_id: '123',
            id: '1001',
            text: 'Cloud sample',
            created_at: new Date().toISOString(),
            public_metrics: { like_count: 3, impression_count: 28 },
          },
        ],
      })
    }
    return new Response(null, { status: 403 })
  })
  await start()
  await request('/api/analytics', null, 401)
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  const state = new URL(link).searchParams.get('state')
  await request('/oauth/x/callback?code=fixture&state=' + state, null, 303)
  const { token } = await request('/api/grant', { accountIds: [1], name: 'Sample writer' })
  const { summary } = await request('/api/analytics')
  assert.equal(summary.dailyLimit, 0)
  const action = { action: 'refresh', revision: summary.revision, accountId: 1, confirm: true }
  await request('/api/analytics', action, 403, token)
  await request('/api/analytics', action, 409)
  assert.equal(calls.length, 0)
  const settings = await request('/api/analytics', {
    action: 'settings',
    revision: summary.revision,
    accountIds: [1],
    limit: 10,
    dailyLimit: 60,
    confirm: true,
  })
  const result = await request('/api/analytics', { ...action, revision: settings.revision })
  assert.equal(result.reserved, 60)
  assert.equal(result.used, 15)
  assert.ok(result.accounts[0].nextAt > Date.now())
  await start()
  const report = await request('/api/analytics?accountId=1&days=7')
  assert.equal(report.posts[0].text, 'Cloud sample')
  assert.equal(report.totals.followers, 42)
  assert.equal(report.totals.likes, 3)
  assert.equal(report.series.length, 7)
  await request('/api/analytics', { ...action, revision: result.revision }, 409)
  assert.deepEqual(calls, ['/2/users/123', '/2/users/123/tweets'])
})

test('automatic delivery requires an owner grant and works through the cloud alarm', async (t) => {
  const writes = []
  const { start, request, login } = fixture(t, async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
    if (path === '/2/users/me')
      return Response.json({ data: { name: 'Test', username: 'test', id: '2345' } })
    if (path === '/2/tweets') {
      writes.push(await req.json())
      return Response.json({ data: { id: '87654' } })
    }
    return new Response(null, { status: 403 })
  })
  await start()
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { link } = await request('/api/connect', { platform: 'x' })
  await request(
    '/oauth/x/callback?code=fixture&state=' + new URL(link).searchParams.get('state'),
    null,
    303,
  )
  const { token } = await request('/api/grant', { accountIds: [1], name: 'Writer' })
  const settings = { id: 1, accountId: 1, cap: 1, confirm: true }
  const body = { publish_at: 'now', platforms: { x: { posts: [{ text: 'Cloud automatic test' }] } } }
  const submit = (status, key = 'automatic') =>
    request('/v2/social-sets/1/drafts', body, status, token, key)
  await request('/api/agent-publishing', settings, 403, token)
  await submit(403)
  await request('/api/agent-publishing', settings)
  await start()
  await submit(409)
  await request('/api/delivery', { enabled: true })
  assert.equal((await request('/v2/social-sets/1', null, 200, token)).auto_publish.limit_per_24h, 1)
  const queued = await submit(200)
  assert.equal(queued.status, 'scheduled')
  await submit(429, 'another')
  for (let i = 0; i < 60 && !writes.length; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal((await submit(200)).status, 'posted')
  assert.deepEqual(
    writes.map((w) => w.text),
    ['Cloud automatic test'],
  )
  await request('/api/agent-publishing', { ...settings, cap: 0 })
  await submit(403, 'disabled')
})

test('LinkedIn OAuth setup, identity, reconnection and calendar receipts survive Worker restart', async (t) => {
  const clientId = random(),
    clientSecret = random(),
    grant = random()
  const { default: sharp } = await import('sharp')
  const make = sharp({ create: { width: 100, height: 100, channels: 3, background: 'blue' } })
  const jpeg = await make.jpeg().withMetadata().toBuffer()
  const png = await make.png().toBuffer()
  let thumbnail = jpeg
  const picture =
    'https://media.licdn.com/dms/image/v2/example/profile-displayphoto-shrink_100_100/photo?e=123'
  let member = 'Member_123'
  let exchanges = 0
  const { start, login, request, read } = fixture(t, async (req) => {
    if (req.url === picture) {
      assert.ok(!req.headers.has('authorization') && !req.headers.has('cookie'))
      return new Response(thumbnail)
    }
    if (req.url === 'https://www.linkedin.com/oauth/v2/accessToken') {
      const data = new URLSearchParams(await req.text())
      assert.ok(data.get('client_id') === clientId && data.get('client_secret') === clientSecret)
      assert.equal(data.get('redirect_uri'), origin + '/oauth/linkedin/callback')
      exchanges++
      return Response.json({ access_token: grant, expires_in: 3600 })
    }
    if (req.url === 'https://api.linkedin.com/v2/userinfo') {
      assert.ok(req.headers.get('authorization') === 'Bearer ' + grant)
      return Response.json({ sub: member, name: 'Member', picture })
    }
    throw Error('Unexpected external request')
  })
  await start()
  const pair = { clientId, clientSecret }
  await request('/api/linkedin-app', pair, 401)
  await login()
  await request('/api/x-app', { clientId: random(), clientSecret: random() })
  const { id } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { token } = await request('/api/grant', { name: 'X only', accountIds: [id] })
  await request('/api/linkedin-app', pair, 403, token)
  await request('/api/linkedin-app', { clientId: 'bad id', clientSecret }, 422)
  await request('/api/linkedin-app', pair)
  const getLink = async (reconnectId) => {
    const url = new URL((await request('/api/connect', { platform: 'linkedin', reconnectId })).link)
    assert.equal(url.origin + url.pathname, 'https://www.linkedin.com/oauth/v2/authorization')
    assert.equal(url.searchParams.get('scope'), 'openid profile w_member_social')
    assert.ok(url.searchParams.get('client_id') === clientId && !url.searchParams.has('client_secret'))
    return '/oauth/linkedin/callback?state=' + url.searchParams.get('state')
  }
  const obsolete = await getLink()
  await request('/api/linkedin-app', pair)
  await request(obsolete + '&code=expired', null, 403)
  const link = await getLink()
  await start()
  assert.equal(await request(link + '&code=fixture', null, 303), '/?connection=success')
  await request(link + '&code=fixture', null, 403)
  const state = await request('/api/state')
  for (const item of [clientId, clientSecret, grant]) assert.ok(!JSON.stringify(state).includes(item))
  assert.ok(state.providers.linkedin.configured && state.providers.x.configured)
  const account = state.accounts.find((a) => a.platform === 'linkedin')
  assert.equal(account.name, 'Member')
  assert.ok(!JSON.stringify(state).includes('licdn.com'))
  assert.ok(account.photo?.startsWith('/api/photos/'))
  const first = await read(account.photo)
  assert.equal(first.headers.get('content-type'), 'image/jpeg')
  const decoded = await sharp(Buffer.from(await first.arrayBuffer())).metadata()
  assert.equal(decoded.width, 100)
  assert.ok(!decoded.exif)
  await request('/api/linkedin-photo', { id: account.id }, 403, token)
  await request(account.photo, null, 403, token)
  await request('/api/linkedin-photo', { id }, 422)
  await request('/v2/social-sets/' + account.id, null, 403, token)
  await request('/api/linkedin-app', { ...pair, clientId: random() }, 409)
  await request('/api/connect', { platform: 'linkedin', reconnectId: id }, 422)
  member = 'different'
  await request('/api/linkedin-photo', { id: account.id }, 422)
  assert.equal(
    await request((await getLink(account.id)) + '&code=other', null, 303),
    '/?connection=linkedin-mismatch',
  )
  member = 'Member_123'
  assert.equal(
    await request((await getLink(account.id)) + '&code=renew', null, 303),
    '/?connection=success',
  )
  assert.equal(exchanges, 3)
  assert.deepEqual((await request('/api/state')).accounts, state.accounts)
  const data = {
    targets: [{ accountId: account.id, posts: [{ text: 'LinkedIn draft' }] }],
    planAt: '2099-10-01T12:00:00Z',
  }
  const create = { action: 'create', data }
  await request('/api/calendar', create, 403, token)
  const receipt = await request('/api/calendar', create)
  await start()
  await request('/api/calendar', { action: 'undo', ...receipt })
  const draft = (await request('/api/state')).drafts[0]
  assert.equal(draft.planAt, null)
  assert.equal(draft.status, 'draft')
  thumbnail = Buffer.from('broken')
  await request('/api/linkedin-photo', { id: account.id }, 422)
  assert.equal(
    (await request('/api/state')).accounts.find((a) => a.id === account.id).photo,
    account.photo,
  )
  thumbnail = png
  await request('/api/linkedin-photo', { id: account.id })
  const access = { id: state.agents[0].id, accountId: account.id, enabled: true, confirm: true }
  await request('/api/linkedin-drafts', access, 403, token)
  await request('/api/linkedin-drafts', access)
  await start()
  const photo = (await request('/api/state')).accounts.find((a) => a.id === account.id).photo
  assert.notEqual(photo, account.photo)
  const refreshed = await read(photo)
  assert.equal(refreshed.headers.get('content-type'), 'image/png')
  await sharp(Buffer.from(await refreshed.arrayBuffer()))
    .raw()
    .toBuffer()
  await request(account.photo, null, 404)
  const path = '/v2/social-sets/' + account.id + '/drafts'
  await request('/api/delivery', { enabled: true })
  const body = { platforms: { linkedin: { posts: [{ text: 'Review me' }] } } }
  await request(path, { ...body, publish_at: 'now' }, 403, token, 'reject')
  const created = await request(path, body, 200, token)
  assert.equal(created.status, 'draft')
  await request('/api/linkedin-drafts', { ...access, enabled: false })
  await request(path, null, 403, token)
  await request('/v2/social-sets/' + id, null, 200, token)
  await request('/api/change', {
    id: draft.id,
    version: draft.version,
    action: 'approve',
    at: data.planAt,
  })
  await request('/api/linkedin-app', pair, 409)
})

test('LinkedIn analytics authorization survives eviction, remains owner-only and isolated from publishing', async (t) => {
  const write = random(),
    read = random(),
    clientSecret = random()
  const path = '/api/linkedin-analytics'
  let calls = 0,
    denied = true
  const { start, login, request } = fixture(t, async (req) => {
    if (req.url === 'https://www.linkedin.com/oauth/v2/accessToken') {
      const data = new URLSearchParams(await req.text())
      const analytics = data.get('redirect_uri') === origin + '/oauth/linkedin-analytics/callback'
      if (analytics) assert.ok(data.get('client_secret') === clientSecret)
      return Response.json({
        access_token: analytics ? read : write,
        expires_in: 7200,
        scope: analytics
          ? denied
            ? 'r_member_profileAnalytics'
            : 'r_member_postAnalytics,r_member_profileAnalytics'
          : 'openid profile w_member_social',
      })
    }
    if (req.url === 'https://api.linkedin.com/v2/userinfo') {
      assert.equal(req.headers.get('authorization'), 'Bearer ' + write)
      return Response.json({ sub: 'M1', name: 'Member' })
    }
    assert.ok(
      /^https:\/\/api\.linkedin\.com\/rest\/member(CreatorPostAnalytics|FollowersCount)\?/.test(req.url),
    )
    assert.equal(req.method, 'GET')
    assert.ok(req.headers.get('authorization') === 'Bearer ' + read)
    calls++
    if (req.url.endsWith('memberFollowersCount?q=me'))
      return Response.json({ elements: [{ memberFollowersCount: 72 }] })
    return Response.json({ elements: [] })
  })
  await start()
  await request(path + '?accountId=1', null, 401)
  await login()
  await request('/api/linkedin-app', { clientId: random(), clientSecret: random() })
  const oauth = new URL((await request('/api/connect', { platform: 'linkedin' })).link)
  await request(
    '/oauth/linkedin/callback?code=fixture&state=' + oauth.searchParams.get('state'),
    null,
    303,
  )
  const { token } = await request('/api/grant', { name: 'Writer', accountIds: [1] })
  const query = path + '?accountId=1&days=7'
  const body = { accountId: 1, action: 'connect', clientId: random(), clientSecret, confirm: true }
  await request(query, null, 403, token)
  await request(path, body, 403, token)
  await request(path, { ...body, confirm: false }, 422)
  const connect = async () => {
    const u = new URL((await request(path, body)).link)
    assert.equal(u.searchParams.get('scope'), 'r_member_postAnalytics r_member_profileAnalytics')
    assert.equal(u.searchParams.get('redirect_uri'), origin + '/oauth/linkedin-analytics/callback')
    assert.ok(!u.href.includes(clientSecret))
    return '/oauth/linkedin-analytics/callback?code=fixture&state=' + u.searchParams.get('state')
  }
  assert.equal(await request(await connect(), null, 303), '/?connection=insights&member=failed')
  assert.ok(!(await request(query)).connected)
  denied = false
  const callback = await connect()
  await start()
  assert.equal(await request(callback, null, 303), '/?connection=insights&member=1')
  await request(callback, null, 403)
  const settings = await request(query)
  assert.ok(settings.connected && !settings.nextAt && !settings.report)
  assert.equal(calls, 0)
  const refresh = { accountId: 1, action: 'refresh' }
  await request(path, refresh, 403, token)
  await request(path, refresh)
  await start()
  const data = await request(query)
  assert.equal(data.report.followers, 72)
  assert.equal(data.report.series.length, 7)
  assert.equal(calls, 12)
  await request(path, refresh)
  await request(path, refresh, 429)
  assert.equal(calls, 24)
  const state = await request('/api/state')
  for (const secret of [read, write, clientSecret])
    assert.ok(!JSON.stringify([data, state]).includes(secret))
  assert.deepEqual(state.agents[0].accountIds, [1])
  assert.equal(state.accounts.length, 1)
  assert.equal(state.drafts.length, 0)
  await request(path, { accountId: 1, action: 'disconnect', confirm: true })
  assert.equal((await request(query)).report, null)
  assert.equal((await request('/api/state')).accounts.length, 1)
})

test('A separate LinkedIn Page grant survives restart, and a draft-only writer can attach a private PDF', async (t) => {
  const outgoing = []
  const { start, request, login, read } = fixture(t, async (req) => {
    const path = new URL(req.url).pathname
    outgoing.push(path)
    if (path === '/oauth/v2/accessToken')
      return Response.json({
        access_token: random(),
        expires_in: 3600,
        scope: 'rw_organization_admin,w_organization_social',
      })
    if (path === '/rest/organizationAcls')
      return Response.json({
        elements: [{ organization: 'urn:li:organization:42', role: 'ADMINISTRATOR', state: 'APPROVED' }],
      })
    if (path === '/rest/organizations/42') return Response.json({ id: 42, localizedName: 'Example' })
    return new Response(null, { status: 403 })
  })
  const env = { POSTDESK_SQLITE_MEDIA: 'true' }
  await start(env)
  await login()
  const { link } = await request('/api/linkedin-page', {
    clientId: random(),
    clientSecret: random(),
    organizationId: '42',
    confirm: true,
  })
  const callback =
    '/oauth/linkedin-page/callback?code=example&state=' + new URL(link).searchParams.get('state')
  await start(env)
  assert.equal(await request(callback, null, 303), '/?connection=success')
  await request(callback, null, 403)
  const state = await request('/api/state')
  assert.equal(state.accounts[0].page, true)
  assert.equal(state.providers.linkedin.configured, false)
  assert.equal(state.agents.length, 0)
  await request('/api/linkedin-photo', { id: 1 }, 422)
  const { token } = await request('/api/grant', { accountIds: [1], name: 'Page writer' })
  await request('/api/linkedin-page', {}, 403, token)
  await request('/api/delivery', { enabled: true })
  const data = pdf
  const doc = await request(
    '/v2/media',
    { base64: data.toString('base64'), alt: 'Report', mime: 'application/pdf' },
    200,
    token,
  )
  const draft = await request(
    '/v2/social-sets/1/drafts',
    {
      platforms: {
        linkedin: {
          mentions: [{ name: 'Example', organization_id: '42' }],
          posts: [{ text: '@Example', media_ids: [doc.id] }],
        },
      },
    },
    200,
    token,
  )
  assert.equal(draft.platforms.linkedin.mentions[0].organization_id, '42')
  assert.equal(draft.status, 'draft')
  const media = '/api/media/' + doc.id
  await request(media, null, 403, token)
  const file = await read(media)
  assert.match(file.headers.get('content-disposition'), /^attachment/)
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), data)
  assert.deepEqual(outgoing, [
    '/oauth/v2/accessToken',
    '/rest/organizationAcls',
    '/rest/organizations/42',
  ])
})

test('Webhooks are owner-only and send signed event metadata through a Cloudflare alarm', async (t) => {
  const { createHmac } = await import('node:crypto')
  const deliveries = []
  const { start, request, login } = fixture(t, async (req) => {
    deliveries.push({ url: req.url, body: await req.text(), headers: req.headers })
    return new Response(null, { status: 204 })
  })
  const env = {
    POSTDESK_WEBHOOK_URL: 'https://events.example/private-path',
    POSTDESK_WEBHOOK_SECRET: random(),
  }
  await start(env)
  const path = '/api/webhooks'
  await request(path, null, 401)
  await login()
  const { id } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const { token } = await request('/api/grant', { accountIds: [id], name: 'Test writer' })
  await request(path, null, 403, token)
  const initial = await request(path)
  assert.ok(initial.configured)
  assert.deepEqual(initial.topics, [])
  assert.ok(!JSON.stringify(initial).includes('private-path'))
  const settings = { topics: ['drafts', 'comments'], confirm: true, revision: initial.revision }
  await request(path, settings, 403, token)
  await request(path, { ...settings, url: 'https://other.example/' }, 422)
  await request(path, settings)
  await start(env)
  const draft = await request(
    '/v2/social-sets/1/drafts',
    { platforms: { x: { posts: [{ text: 'Test webhook draft' }] } } },
    200,
    token,
  )
  await request('/api/review?id=' + draft.id, { version: 1, text: 'Review me' })
  let status = await request(path)
  for (let i = 0; i < 60 && status.delivered < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    status = await request(path)
  }
  assert.equal(status.delivered, 2)
  assert.deepEqual(deliveries.map((d) => JSON.parse(d.body).type).sort(), [
    'comment.created',
    'draft.created',
  ])
  for (const { url, headers, body } of deliveries) {
    assert.equal(url, env.POSTDESK_WEBHOOK_URL)
    assert.ok(!/Review me|Test webhook draft/.test(body))
    assert.ok(!headers.has('authorization') && !headers.has('cookie'))
    const timestamp = headers.get('x-postdesk-timestamp')
    const sig = createHmac('sha256', env.POSTDESK_WEBHOOK_SECRET)
      .update(timestamp + '.' + body)
      .digest('hex')
    assert.equal(headers.get('x-postdesk-signature'), 'sha256=' + sig)
  }
  await request(path, { revision: status.revision, confirm: true, topics: [] })
  assert.deepEqual((await request(path)).topics, [])
})

test('hosted MCP uses the same writer scope, revisions and schedule checks in workerd', async (t) => {
  const { start, request, login, dispatch } = fixture(t)
  await start()
  await login()
  const { id } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Sample',
    handle: '@fixture',
  })
  const { token } = await request('/api/grant', { accountIds: [id], name: 'Sample writer' })
  const writer = (await request('/api/state')).agents[0].id
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const url = new URL(origin + '/v2/mcp')
  const client = new Client({ name: 'integration', version: '1' })
  const headers = { authorization: 'Bearer ' + token }
  const send = async (input, init) => {
    const req = new Request(input, init)
    const res = await dispatch(req.url, {
      method: req.method,
      headers: Object.fromEntries(req.headers),
      body: req.body ? await req.text() : undefined,
    })
    return new Response(res.body ? await res.arrayBuffer() : null, {
      status: res.status,
      headers: res.headers,
    })
  }
  assert.equal((await send(url, { method: 'POST' })).status, 401)
  assert.equal(
    (await send(url, { method: 'POST', headers: { ...headers, origin: 'https://other.example' } }))
      .status,
    403,
  )
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: send }))
  t.after(() => client.close())
  assert.equal((await client.listTools()).tools.length, 16)
  async function call(name, args = {}, fail = false) {
    const r = await client.callTool({ name, arguments: args })
    assert.equal(!!r.isError, fail, name + ' ' + (r.isError ? r.content[0].text : ''))
    if (!fail) return JSON.parse(r.content[0].text)
  }
  assert.equal((await call('list_social_sets')).count, 1)
  const scope = { social_set_id: id }
  const input = { ...scope, idempotency_key: 'one', platforms: { x: { posts: [{ text: 'Original' }] } } }
  const draft = await call('create_draft', input)
  assert.equal((await call('create_draft', input)).id, draft.id)
  await call('create_draft', { ...input, social_set_id: id + 1, idempotency_key: 'two' }, true)
  await call('publish_x_post', { ...scope, idempotency_key: 'three', text: 'Forbidden' }, true)
  await call('get_posting_schedule', scope, true)
  const version = 1,
    thread = { ...scope, draft_id: draft.id },
    path = '/api/suggestions?id=' + draft.id
  await request('/api/review?id=' + draft.id, { text: 'Shorter please', version })
  const comment_id = (await call('list_comments', thread)).comments[0].id
  await request(path, { action: 'request', version, comment_id })
  const [{ request_id }] = (await call('list_revision_requests', scope)).results
  await call('suggest_revision', {
    ...thread,
    version,
    request_id,
    edits: [{ account_id: id, post_index: 0, text: 'New' }],
  })
  const text = async () => (await request('/api/state')).drafts[0].targets[0].posts[0].text
  assert.equal(await text(), 'Original')
  await request(path, { action: 'accept', request_id, version })
  assert.equal(await text(), 'New')
  await request('/api/agent-schedule', { id: writer, accountId: id, enabled: true, confirm: true })
  const { revision } = await call('get_posting_schedule', scope)
  await call('update_posting_schedule', {
    ...scope,
    revision,
    weekly_slots: [['12:00'], [], [], [], [], [], []],
  })
  await call('plan_next_slot', { ...thread, version: 2 })
  const state = await request('/api/state')
  assert.equal(state.drafts.length, 1)
  assert.equal(state.drafts[0].status, 'draft')
  assert.ok(state.drafts[0].planAt)
  await request('/api/revoke', { id: writer })
  assert.equal((await send(url, { method: 'POST', headers })).status, 401)
})

test('website report requires an owner session and an explicit service binding', async (t) => {
  const { start, request, login } = fixture(t)
  const path = '/api/website-analytics'
  await start()
  await login()
  await request(path, null, 404)
  assert.equal((await request('/api/state')).websiteAnalytics, undefined)
  const calls = []
  await start({}, [], {
    WEBSITE_REPORTS: (req) => {
      calls.push([req.url, req.headers.has('cookie'), req.headers.has('authorization')])
      return Response.json({ totals: { active: 3 } })
    },
  })
  await request(path, null, 403, 'writer')
  await request(path + '?days=120', null, 400)
  await request(path, {}, 404)
  assert.equal(calls.length, 0)
  assert.equal((await request('/api/state')).websiteAnalytics, true)
  assert.deepEqual(await request(path + '?days=7&agent=bad'), { totals: { active: 3 } })
  assert.deepEqual(calls, [['https://reports.internal/report?days=7', false, false]])
  await request('/api/logout', {})
  await request(path, null, 401)
  assert.equal(calls.length, 1)
})
