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
const video = { bytes: Buffer.from('fixture'), mime: 'video/mp4', alt: '' }
const xMedia = (state, seconds) =>
  Response.json({
    data: {
      id: '1880028106020515840',
      processing_info: state ? { state, check_after_secs: seconds } : undefined,
    },
  })
const segment = () => Response.json({ data: { expires_at: 123 } })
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
  const waits = []
  const api = createProviders({
    env: { ...env, ...overrides },
    fetchImpl,
    wait: async (ms) => waits.push(ms),
  })
  return { ...api, calls, waits }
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
  assert.equal(profile.url, 'https://api.x.com/2/users/me?user.fields=profile_image_url')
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
  const pending = mock([xMedia('pending', 2), xMedia('failed')])
  await assert.rejects(pending.publish({ ...x, images: [image] }), /could not process/)
  assert.equal(pending.calls.length, 2)
  assert.deepEqual(pending.waits, [2000])
})

test('X sends ordered binary MP4 segments and waits for successful processing before publishing', async () => {
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 3, 7)
  bytes.set([1, 2, 3], bytes.length - 3)
  const api = mock([
    xMedia(),
    segment(),
    new Response(null, { status: 204 }),
    xMedia('pending', 3),
    xMedia('in_progress', 2),
    xMedia('succeeded'),
    xPost(),
  ])
  const receipt = await api.publish({ ...x, images: [{ ...video, bytes }], madeWithAi: true })
  assert.equal(receipt.id, '1234567890123456789')
  const id = '1880028106020515840'
  const base = 'https://api.x.com/2/media/upload'
  assert.deepEqual(
    api.calls.map((c) => c.method + ' ' + c.url),
    [
      'POST ' + base + '/initialize',
      'POST ' + base + '/' + id + '/append',
      'POST ' + base + '/' + id + '/append',
      'POST ' + base + '/' + id + '/finalize',
      'GET ' + base + '?command=STATUS&media_id=' + id,
      'GET ' + base + '?command=STATUS&media_id=' + id,
      'POST https://api.x.com/2/tweets',
    ],
  )
  for (const call of api.calls) {
    assert.equal(call.headers.Authorization, 'Bearer ' + fresh.accessToken)
    assert.equal(call.redirect, 'error')
  }
  assert.deepEqual(api.waits, [3000, 2000])
  const [init, first, second, finalize] = api.calls
  assert.equal(init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(init.body), {
    media_type: 'video/mp4',
    media_category: 'tweet_video',
    total_bytes: bytes.length,
  })
  for (const [index, { body, headers }] of [first, second].entries()) {
    assert.equal(headers['Content-Type'], undefined)
    assert.equal(body.get('segment_index'), String(index))
    const file = body.get('media')
    assert.equal(file.type, 'video/mp4')
    assert.deepEqual(
      Buffer.from(await file.arrayBuffer()),
      index ? bytes.subarray(-3) : bytes.subarray(0, -3),
    )
  }
  assert.equal(finalize.body, undefined)
  assert.deepEqual(JSON.parse(api.calls.at(-1).body), {
    text: x.text,
    media: { media_ids: [id] },
    made_with_ai: true,
  })
})

test('X can publish a video without a caption when finalization finishes synchronously', async () => {
  const api = mock([xMedia(), segment(), xMedia(), xPost()])
  await api.publish({ ...x, text: '', images: [video] })
  assert.deepEqual(JSON.parse(api.calls.at(-1).body), { media: { media_ids: ['1880028106020515840'] } })
  assert.deepEqual(api.waits, [])
})

test('X stops before publication on incomplete video uploads, mismatches, errors and timeouts', async () => {
  for (const replies of [
    [Response.json({ data: { id: '../bad' } })],
    [xMedia(), new Error('PRIVATE')],
    [xMedia(), Response.json({ data: {}, errors: [{ detail: 'PRIVATE' }] })],
    [xMedia(), segment(), new Response('PRIVATE', { status: 400 })],
    [xMedia(), segment(), Response.json({ data: { id: '321' } })],
    [xMedia(), segment(), xMedia('failed')],
    [xMedia(), segment(), xMedia('pending', 301)],
    [xMedia(), segment(), xMedia('in_progress', -1)],
    [xMedia(), segment(), xMedia('pending'), xMedia()],
    [xMedia(), segment(), xMedia('pending'), xMedia('failed')],
    [xMedia(), segment(), xMedia('pending'), xMedia('unexpected')],
    [
      xMedia(),
      segment(),
      xMedia('pending'),
      Response.json({ data: { id: '321', processing_info: { state: 'succeeded' } } }),
    ],
    [xMedia(), segment(), xMedia('pending'), new Response('PRIVATE', { status: 429 })],
  ]) {
    const expected = replies.length
    const api = mock(replies)
    await assert.rejects(
      api.publish({ ...x, images: [video] }),
      (e) => e.uncertain === false && !e.message.includes('PRIVATE'),
    )
    assert.equal(api.calls.length, expected)
    assert.ok(api.calls.every((call) => !call.url.endsWith('/tweets')))
  }
})

test('X refuses to retry a video post after an ambiguous publish response', async () => {
  const api = mock([xMedia(), segment(), xMedia('succeeded'), new Error('PRIVATE')])
  await assert.rejects(
    api.publish({ ...x, images: [video] }),
    (e) => e.uncertain === true && !e.message.includes('PRIVATE'),
  )
  assert.equal(api.calls.length, 4)
  assert.equal(api.calls.at(-1).url, 'https://api.x.com/2/tweets')
})

test('Video attachments must be a single non-empty MP4 up to 100 MB', async () => {
  const api = mock()
  for (const images of [
    [video, image],
    [image, video],
    [video, video],
    [{ ...video, mime: 'video/webm' }],
    [{ ...video, bytes: Buffer.alloc(0) }],
    [{ ...video, bytes: Buffer.alloc(100_000_001) }],
    [{ ...video, alt: 'Not an image' }],
  ]) {
    await assert.rejects(api.publish({ ...x, images }))
  }
  await assert.rejects(api.publish({ ...li, images: [video] }), /at least 75 KB/)
  assert.equal(api.calls.length, 0)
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
  for (const count of [1, 4, 20]) {
    const ids = Array.from({ length: count }, (_, i) => 'img' + i)
    const api = mock([
      ...ids.flatMap((id) => [liUpload(id), new Response(null, { status: 201 })]),
      liPost(),
    ])
    await api.publish({ ...li, images: ids.map(() => (count > 4 ? { load: async () => image } : image)) })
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
    { images: Array(21).fill(image) },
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

test('X OAuth retrieves the photo in the existing lookup, without sending OAuth tokens to the CDN', async () => {
  const { default: sharp } = await import('sharp')
  const png = await sharp({ create: { width: 60, height: 60, channels: 3, background: 'red' } })
    .png()
    .toBuffer()
  const url = 'https://pbs.twimg.com/profile_images/123/photo_normal.jpg'
  const account = (photo) => [
    Response.json({ access_token: 'test', expires_in: 7200 }),
    Response.json({ data: { id: '12', name: 'Fixture', username: 'fixture', profile_image_url: photo } }),
  ]
  const api = mock([...account(url), new Response(png)])
  const { identity } = await api.exchange({ ...oauth, platform: 'x' })
  assert.equal((await sharp(identity.photo).metadata()).format, 'webp')
  assert.equal(api.calls.length, 3)
  assert.equal(api.calls[2].url, url)
  assert.equal(api.calls[2].headers, undefined)
  assert.equal(api.calls[2].redirect, 'error')
  const other = mock(account('https://pbs.twimg.com.example.org/profile_images/12/test.jpg'))
  assert.equal((await other.exchange({ ...oauth, platform: 'x' })).identity.photo, undefined)
  assert.equal(other.calls.length, 2)
})

test('X reply checks use exact provider IDs, only public originals and only their attachments', async () => {
  const user = {
    id: '25',
    name: 'Source',
    username: 'source',
    profile_image_url: 'https://pbs.twimg.com/profile_images/25/image_normal.jpg',
    protected: false,
  }
  const media = [
    { media_key: 'p', type: 'photo', url: 'https://pbs.twimg.com/media/p.jpg' },
    {
      media_key: 'v',
      type: 'video',
      preview_image_url: 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/abc.jpg',
    },
    { media_key: 'other', url: 'https://bad.example/p.jpeg', type: 'photo' },
  ]
  const data = {
    id: '765',
    author_id: '25',
    text: '@example on X',
    attachments: { media_keys: ['p', 'v', 'other'] },
    entities: { mentions: [{ id: '123' }] },
    referenced_tweets: [{ type: 'quoted', id: '456' }],
  }
  const includes = { users: [user], media, tweets: [{ id: '456', author_id: '999' }] }
  const api = mock([
    Response.json({ data, includes }),
    Response.json({ data, includes }),
    Response.json({
      data: { ...data, referenced_tweets: [{ type: 'replied_to', id: '456' }] },
      includes,
    }),
    Response.json({ data, includes: { ...includes, users: [{ ...user, protected: true }] } }),
    Response.json({ data: { ...data, id: '333' }, includes }),
    new Response(null, { status: 403 }),
  ])
  const read = (remote = '999') => api.checkReply({ id: '765', remote, tokens: fresh })
  const result = await read('123')
  assert.equal(result.eligible, true)
  assert.equal(result.preview.profile_image_url, user.profile_image_url)
  assert.deepEqual(
    result.preview.media.map((m) => m.url),
    [media[0].url, media[1].preview_image_url],
  )
  assert.ok(result.preview.media[1].video)
  assert.equal((await read()).eligible, true)
  assert.equal((await read()).eligible, false)
  assert.equal(await read(), null)
  assert.equal(await read(), null)
  await assert.rejects(read(), /403/)
  assert.equal(api.calls.length, 6)
  const url = new URL(api.calls[0].url)
  assert.equal(url.origin + url.pathname, 'https://api.x.com/2/tweets/765')
  assert.ok(url.searchParams.get('expansions').includes('attachments.media_keys'))
  assert.ok(!api.calls[0].body)
})

test('a partial LinkedIn access grant cannot be saved as a posting profile', async () => {
  const api = mock([
    Response.json({ access_token: 'fixture', expires_in: 3600, scope: 'openid,profile' }),
  ])
  await assert.rejects(api.exchange(linked), /sharing permissions/)
  assert.equal(api.calls.length, 1)
})

test('LinkedIn photos use the matching member and a private CDN fetch without credentials', async () => {
  const { default: sharp } = await import('sharp')
  const jpeg = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer()
  const url =
    'https://media.licdn-ei.com/dms/image/v2/example/profile-displayphoto-shrink_100_100/photo?e=1&v=2'
  const profile = (picture, sub = li.identity.id) => Response.json({ sub, name: 'Member', picture })
  const account = { remote: li.identity.id, tokens: fresh }
  const api = mock([profile(url), new Response(jpeg)])
  const result = await api.refreshLinkedInPhoto(account)
  assert.equal((await sharp(result).metadata()).format, 'webp')
  assert.equal(api.calls[0].headers.Authorization, 'Bearer ' + fresh.accessToken)
  assert.equal(api.calls[1].url, url)
  assert.deepEqual(api.calls[1].headers, { Accept: 'image/jpeg, image/png' })
  assert.equal(api.calls[1].redirect, 'error')
  const wrong = mock([profile(url, 'another')])
  await assert.rejects(wrong.refreshLinkedInPhoto(account), /member changed/)
  assert.equal(wrong.calls.length, 1)
  for (const invalid of [
    undefined,
    url.replace('https:', 'http:'),
    url.replace('.com/', '.com.example/'),
    url.replace('media.', 'user@media.'),
    url.replace('profile-displayphoto-', 'other-'),
  ]) {
    const bad = mock([profile(invalid)])
    assert.equal(await bad.refreshLinkedInPhoto(account), null)
    assert.equal(bad.calls.length, 1)
  }
  for (const response of [
    new Response('invalid image'),
    new Response(jpeg, { headers: { 'content-length': '2000001' } }),
    new Response(null, { status: 403 }),
  ]) {
    const bad = mock([
      Response.json({ access_token: 'example-member', expires_in: 5184000 }),
      profile(url),
      response,
    ])
    const { identity } = await bad.exchange(linked)
    assert.equal(identity.id, li.identity.id)
    assert.equal(identity.photo, undefined)
  }
})
