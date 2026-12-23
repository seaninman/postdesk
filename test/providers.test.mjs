import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { createProviders } from '../server/providers.mjs'

const env = {
  X_CLIENT_ID: 'example-x-id',
  X_CLIENT_SECRET: 'example-x-secret',
  LINKEDIN_CLIENT_ID: 'example-li-id',
  LINKEDIN_CLIENT_SECRET: 'example-li-secret',
}
const oauth = {
  state: randomBytes(32).toString('base64url'),
  verifier: randomBytes(32).toString('base64url'),
  redirectUri: 'http://127.0.0.1:4000/connect/x',
  code: 'example-code',
}
const linked = {
  ...oauth,
  platform: 'linkedin',
  redirectUri: 'https://local.example.org/connect/linkedin',
}
const fresh = { accessToken: 'example-access', expiresAt: Date.now() + 3600_000 }
const x = { platform: 'x', tokens: fresh, identity: { id: '123' }, text: 'Hello' }
const li = { ...x, platform: 'linkedin', identity: { id: 'ABC-def_42' } }
const image = { bytes: Buffer.from('fixture'), mime: 'image/png', alt: 'Diagram' }
const xPost = () => Response.json({ data: { id: '1234567890123456789' } }, { status: 201 })
const liPost = () => new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:12345' } })
const liUpload = (id) =>
  Response.json({
    value: {
      image: 'urn:li:image:' + id,
      uploadUrl: 'https://www.linkedin.com/dms-uploads/' + id + '/uploaded-image/0',
    },
  })

function mock(replies = [], overrides = {}) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init })
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    if (!reply) throw new Error('Unexpected provider call')
    return reply
  }
  const api = createProviders({ env: { ...env, ...overrides }, fetchImpl })
  return { ...api, calls }
}

test('X PKCE authorization and identity use the same server-side OAuth client', async () => {
  const api = mock([
    Response.json({
      access_token: fresh.accessToken,
      expires_in: 7200,
      refresh_token: 'example-rotation',
    }),
    Response.json({ data: { id: '123', name: 'Example', username: 'example' } }),
  ])
  const args = { ...oauth, platform: 'x' }
  const url = new URL(api.authorize(args))
  assert.equal(url.origin + url.pathname, 'https://x.com/i/oauth2/authorize')
  assert.equal(
    url.searchParams.get('code_challenge'),
    createHash('sha256').update(oauth.verifier).digest('base64url'),
  )
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('scope'), 'tweet.read tweet.write users.read media offline.access')
  assert.equal(url.searchParams.get('state'), oauth.state)
  assert.equal(url.searchParams.get('redirect_uri'), oauth.redirectUri)
  assert.ok(!url.href.includes(env.X_CLIENT_SECRET) && !url.href.includes(oauth.verifier))
  const start = Date.now()
  const { identity, tokens } = await api.exchange(args)
  assert.deepEqual(identity, { id: '123', name: 'Example', handle: '@example' })
  assert.equal(tokens.refreshToken, 'example-rotation')
  assert.ok(tokens.expiresAt >= start + 7_200_000 && tokens.expiresAt <= Date.now() + 7_200_000)
  const [token, profile] = api.calls
  assert.equal(token.url, 'https://api.x.com/2/oauth2/token')
  assert.equal(
    token.headers.Authorization,
    'Basic ' + Buffer.from(env.X_CLIENT_ID + ':' + env.X_CLIENT_SECRET).toString('base64'),
  )
  assert.equal(token.body.get('code_verifier'), oauth.verifier)
  assert.equal(token.body.get('code'), oauth.code)
  assert.equal(profile.url, 'https://api.x.com/2/users/me')
  assert.equal(profile.headers.Authorization, 'Bearer ' + fresh.accessToken)
})

test('Switching between two X grants keeps each write bound to its selected token', async () => {
  const grants = ['first', 'second']
  const api = mock([
    ...grants.flatMap((name, index) => [
      Response.json({ access_token: name, expires_in: 7200 }),
      Response.json({ data: { id: String(index + 1), name, username: name } }),
    ]),
    xPost(),
    xPost(),
    xPost(),
  ])
  const accounts = []
  for (const code of grants) accounts.push(await api.exchange({ ...oauth, platform: 'x', code }))
  assert.deepEqual(
    accounts.map((a) => a.identity.handle),
    ['@first', '@second'],
  )
  for (const index of [0, 1, 0]) {
    await api.publish({ platform: 'x', ...accounts[index], text: 'Post for ' + grants[index] })
  }
  assert.deepEqual(
    api.calls.slice(4).map((c) => c.headers.Authorization),
    ['Bearer first', 'Bearer second', 'Bearer first'],
  )
})

test('LinkedIn confidential client requests profile and posting scopes, stores no ID token', async () => {
  const api = mock([
    Response.json({ access_token: 'example-member', expires_in: 5184000, id_token: 'unused' }),
    Response.json({ sub: li.identity.id, name: 'Test Member' }),
  ])
  const url = new URL(api.authorize(linked))
  assert.equal(url.pathname, '/oauth/v2/authorization')
  assert.equal(url.searchParams.get('scope'), 'openid profile w_member_social')
  assert.ok(!url.searchParams.has('client_secret') && !url.searchParams.has('code_verifier'))
  const { identity, tokens } = await api.exchange(linked)
  assert.deepEqual(identity, { id: li.identity.id, handle: 'Test Member', name: 'Test Member' })
  assert.deepEqual(Object.keys(tokens).sort(), ['accessToken', 'expiresAt'])
  const [token, profile] = api.calls
  assert.equal(token.url, 'https://www.linkedin.com/oauth/v2/accessToken')
  assert.equal(token.body.get('client_secret'), env.LINKEDIN_CLIENT_SECRET)
  assert.equal(profile.url, 'https://api.linkedin.com/v2/userinfo')
  await assert.rejects(api.refresh({ platform: 'linkedin', tokens }), /Reconnect/)
  assert.equal(api.calls.length, 2)
})

test('LinkedIn native PKCE uses loopback IP only and omits the client secret', async () => {
  const api = mock(
    [
      Response.json({ access_token: 'example-member', expires_in: 3600 }),
      Response.json({ sub: li.identity.id, name: 'Test Member' }),
    ],
    { LINKEDIN_NATIVE_PKCE: 'true', LINKEDIN_CLIENT_SECRET: '' },
  )
  assert.throws(() => api.authorize(linked), /loopback/)
  const args = { ...linked, redirectUri: 'http://127.0.0.1:4321/connect/linkedin' }
  const url = new URL(api.authorize(args))
  assert.equal(url.pathname, '/oauth/native-pkce/authorization')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  await api.exchange(args)
  assert.equal(api.calls[0].body.get('code_verifier'), oauth.verifier)
  assert.ok(!api.calls[0].body.has('client_secret'))
})

test('Unsafe callbacks, incomplete profiles, weak PKCE and missing setup fail closed', async () => {
  const api = mock([
    Response.json({ access_token: 'invalid', expires_in: 600 }),
    Response.json({ data: {} }),
  ])
  const args = { ...oauth, platform: 'x' }
  assert.equal(createProviders({ env: {} }).configured('x'), false)
  assert.equal(mock([], { LINKEDIN_CLIENT_SECRET: '' }).configured('linkedin'), false)
  assert.equal(api.configured('unknown'), false)
  assert.throws(() => api.authorize({ ...args, state: '' }), /state/)
  assert.throws(() => api.authorize({ ...args, verifier: 'short' }), /verifier/)
  assert.throws(() => api.authorize({ ...args, redirectUri: 'http://example.org/' }), /callback/)
  await assert.rejects(api.exchange(args), /identity/)
})

test('Refresh uses rotated tokens where present and retains the existing one otherwise', async () => {
  const api = mock([
    Response.json({ access_token: 'new-x', refresh_token: 'next', expires_in: 7200 }),
    Response.json({ access_token: 'new-li', expires_in: 3600 }),
  ])
  const tokens = { refreshToken: 'original' }
  assert.equal((await api.refresh({ platform: 'x', tokens })).refreshToken, 'next')
  assert.equal((await api.refresh({ platform: 'linkedin', tokens })).refreshToken, 'original')
  for (const call of api.calls) {
    assert.equal(call.body.get('grant_type'), 'refresh_token')
    assert.equal(call.body.get('refresh_token'), 'original')
  }
})

test('X text, thread continuation and Enterprise quote use distinct operations', async () => {
  const api = mock([xPost(), xPost(), xPost()], { X_QUOTE_ENABLED: 'true' })
  const first = await api.publish(x)
  assert.equal(first.url, 'https://x.com/i/status/1234567890123456789')
  await api.publish({ ...x, replyTo: first.id, text: 'Further detail' })
  await api.publish({ ...x, quoteId: first.id, text: 'Context', paidPartnership: true, madeWithAi: true })
  assert.deepEqual(
    api.calls.map((call) => JSON.parse(call.body)),
    [
      { text: x.text },
      { text: 'Further detail', reply: { in_reply_to_tweet_id: first.id } },
      { text: 'Context', quote_tweet_id: first.id, paid_partnership: true, made_with_ai: true },
    ],
  )
  for (const call of api.calls) {
    assert.equal(call.url, 'https://api.x.com/2/tweets')
    assert.equal(call.headers.Authorization, 'Bearer ' + fresh.accessToken)
    assert.equal(call.redirect, 'error')
  }
})

test('X uploads in order, verifies alt text, and references media IDs', async () => {
  const api = mock([
    Response.json({ data: { id: '901' } }),
    Response.json({ data: { id: '901' } }),
    Response.json({ data: { id: '902' } }),
    xPost(),
  ])
  await api.publish({ ...x, images: [image, { ...image, mime: 'image/jpeg', alt: '' }] })
  const [png, metadata, jpeg, post] = api.calls
  assert.equal(png.url, 'https://api.x.com/2/media/upload')
  assert.equal(png.body.get('media_category'), 'tweet_image')
  assert.equal(png.body.get('media').type, 'image/png')
  assert.equal(jpeg.body.get('media').type, 'image/jpeg')
  assert.equal(metadata.url, 'https://api.x.com/2/media/metadata')
  assert.deepEqual(JSON.parse(metadata.body), { id: '901', metadata: { alt_text: { text: image.alt } } })
  assert.deepEqual(JSON.parse(post.body).media.media_ids, ['901', '902'])
  const pending = mock([Response.json({ data: { id: '12', processing_info: { state: 'pending' } } })])
  await assert.rejects(pending.publish({ ...x, images: [image] }), /image was ready/)
  assert.equal(pending.calls.length, 1)
})

test('LinkedIn sends personal feed posts as literal text and verifies the response ID', async () => {
  const api = mock([liPost()], { LINKEDIN_VERSION: '202608' })
  const result = await api.publish({ ...li, text: 'Why (this) #example @text: x_y?' })
  assert.equal(result.url, 'https://www.linkedin.com/feed/update/urn:li:share:12345/')
  const [call] = api.calls
  assert.equal(call.url, 'https://api.linkedin.com/rest/posts')
  assert.equal(call.headers['LinkedIn-Version'], '202608')
  assert.equal(call.headers['X-Restli-Protocol-Version'], '2.0.0')
  const body = JSON.parse(call.body)
  assert.equal(body.author, 'urn:li:person:' + li.identity.id)
  assert.equal(body.commentary, 'Why \\(this\\) \\#example \\@text: x\\_y?')
  assert.equal(body.visibility, 'PUBLIC')
  assert.equal(body.lifecycleState, 'PUBLISHED')
  assert.equal(body.distribution.feedDistribution, 'MAIN_FEED')
  assert.equal(body.content, undefined)
})

test('LinkedIn single and multiple images use distinct shapes and authorized uploads', async () => {
  for (const count of [1, 4]) {
    const ids = Array.from({ length: count }, (_, i) => 'img' + i)
    const api = mock([
      ...ids.flatMap((id) => [liUpload(id), new Response(null, { status: 201 })]),
      liPost(),
    ])
    await api.publish({ ...li, images: ids.map(() => image) })
    for (const [index, id] of ids.entries()) {
      const init = api.calls[index * 2]
      const upload = api.calls[index * 2 + 1]
      assert.equal(init.url, 'https://api.linkedin.com/rest/images?action=initializeUpload')
      assert.equal(JSON.parse(init.body).initializeUploadRequest.owner, 'urn:li:person:' + li.identity.id)
      assert.equal(upload.method, 'PUT')
      assert.ok(upload.url.includes('/dms-uploads/' + id + '/'))
      assert.equal(upload.redirect, 'error')
      assert.equal(upload.headers.Authorization, 'Bearer ' + fresh.accessToken)
      assert.deepEqual(upload.body, image.bytes)
    }
    const items = ids.map((id) => ({ id: 'urn:li:image:' + id, altText: image.alt }))
    assert.deepEqual(
      JSON.parse(api.calls.at(-1).body).content,
      count === 1 ? { media: items[0] } : { multiImage: { images: items } },
    )
  }
})

test('LinkedIn rejects unexpected signed upload targets before sending any media', async () => {
  for (const uploadUrl of [
    'https://www.linkedin.com.example.org/dms-uploads/id',
    'http://www.linkedin.com/dms-uploads/id',
    'https://www.linkedin.com/oauth/v2/authorization',
  ]) {
    const api = mock([Response.json({ value: { image: 'urn:li:image:abc', uploadUrl } })])
    await assert.rejects(api.publish({ ...li, images: [image] }), /destination/)
    assert.equal(api.calls.length, 1)
  }
})

test('Invalid targets, expired tokens and invalid media fail before the first upload', async () => {
  const api = mock()
  for (const invalid of [
    { quoteId: '123' },
    { replyTo: '2', quoteId: '1' },
    { replyTo: 'invalid' },
    { tokens: { ...fresh, expiresAt: 0 } },
    { images: Array(5).fill(image) },
    { images: [image, { ...image, mime: 'text/html' }] },
    { images: [{ ...image, alt: 'a'.repeat(1001) }] },
  ]) {
    await assert.rejects(api.publish({ ...x, images: [image], ...invalid }))
  }
  await assert.rejects(api.publish({ ...li, replyTo: '123' }))
  assert.equal(api.calls.length, 0)
})

test('Ambiguous final writes are never retried or reported as definite failures', async () => {
  for (const [input, reply] of [
    [x, new Error('PRIVATE transport detail')],
    [x, new Response('PRIVATE', { status: 503 })],
    [x, new Response('PRIVATE', { status: 408 })],
    [x, Response.json({ data: {}, errors: [{ detail: 'PRIVATE' }] })],
    [x, new Response('PRIVATE')],
    [li, new Response(null, { status: 201 })],
    [li, new Response(null, { status: 201, headers: { 'x-restli-id': 'PRIVATE' } })],
  ]) {
    const api = mock([reply])
    await assert.rejects(
      api.publish(input),
      (e) => e.uncertain === true && !e.message.includes('PRIVATE'),
    )
    assert.equal(api.calls.length, 1)
  }
})

test('Provider refusals and upload errors stay sanitized and distinct from ambiguous writes', async () => {
  for (const status of [400, 401, 402, 403, 429]) {
    const api = mock([new Response('PRIVATE', { status })])
    await assert.rejects(
      api.publish(x),
      (e) =>
        e.uncertain === false && e.message.includes(String(status)) && !e.message.includes('PRIVATE'),
    )
  }
  const api = mock([new Error('PRIVATE')])
  await assert.rejects(
    api.publish({ ...x, images: [image] }),
    (e) => e.uncertain === false && !e.message.includes('PRIVATE'),
  )
  assert.equal(api.calls.length, 1)
})
