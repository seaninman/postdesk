import { pdf } from './document-fixture.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createProviders } from '../server/providers.mjs'
import { linkedInPages } from '../server/linkedin-pages.mjs'
import { Store, random, worker } from '../server/store.mjs'
import { linkedInAnalytics } from '../server/linkedin-analytics.mjs'

const tokens = { accessToken: random(), expiresAt: Date.now() + 3600000 }
const input = { platform: 'linkedin', identity: { id: 'member' }, text: 'Hello', tokens }
const result = () => new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:567' } })
const destination = 'https://www.linkedin.com/dms-uploads/video'
const image = () => ({ mime: 'image/png', bytes: Buffer.from('fixture') })
function mock(...replies) {
  const calls = []
  const client = createProviders({
    env: {},
    wait: async () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, ...init })
      const next = replies.shift()
      if (!next) throw Error('Unexpected request')
      return next instanceof Response ? next : Response.json(next)
    },
  })
  return { ...client, calls }
}
test('Page OAuth checks administrator roles and scopes, keeps member grants separate and binds one encrypted state to a session', async (t) => {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const member = store.connect('linkedin', { id: 'member', name: 'Company', handle: 'Company' }, tokens)
  const before = store.get('SELECT secret FROM accounts WHERE id=?', member).secret
  const approval = { organization: 'urn:li:organization:42', state: 'APPROVED', role: 'ADMINISTRATOR' }
  const token = {
    access_token: random(),
    expires_in: 3600,
    scope: 'rw_organization_admin,w_organization_social',
  }
  const app = { clientId: random(), clientSecret: random(), confirm: true, organizationId: '42' }
  const api = mock(token, { elements: [approval] }, { id: 42, localizedName: 'Company' }, result())
  const session = random(),
    flows = new Map()
  const pages = linkedInPages(store, api.linkedInPage, 'https://workspace.example', flows)
  const auth = new URL(pages.start(app, session).link)
  assert.equal(auth.searchParams.get('scope'), 'rw_organization_admin w_organization_social')
  assert.equal(
    auth.searchParams.get('redirect_uri'),
    'https://workspace.example/oauth/linkedin-page/callback',
  )
  assert.ok(
    !JSON.stringify([...flows]).includes(app.clientSecret) && !auth.href.includes(app.clientSecret),
  )
  const callback = new URL(
    auth.searchParams.get('redirect_uri') + '?code=fixture&state=' + auth.searchParams.get('state'),
  )
  await assert.rejects(
    pages.finish(callback, random(), () => {}),
    { status: 403 },
  )
  const id = await pages.finish(callback, session, () => {})
  await assert.rejects(
    pages.finish(callback, session, () => {}),
    { status: 403 },
  )
  assert.throws(() => pages.start(app, session), { status: 409 })
  assert.equal(store.account(id).page, true)
  assert.equal(store.account(id).organizationId, '42')
  assert.equal(store.account(member).page, undefined)
  assert.deepEqual(store.get('SELECT secret FROM accounts WHERE id=?', member).secret, before)
  const page = store.get('SELECT * FROM accounts WHERE id=?', id)
  const grant = await store.tokensFor(page, api)
  assert.equal(grant.accessToken, token.access_token)
  assert.equal(grant.refreshToken, undefined)
  assert.ok(!JSON.stringify(store.accounts()).includes(token.access_token))
  assert.throws(
    () => linkedInAnalytics(store, {}, 'https://workspace.example', flows).report(id, 7),
    /member/,
  )
  await assert.rejects(api.publish({ ...input, tokens: grant }), /identity/)
  const key = random()
  store.grant('Page writer', [id], key)
  const draft = store.create(
    {
      targets: [
        {
          accountId: id,
          repostUrn: 'urn:li:share:123',
          mentions: [{ name: 'Example', organizationId: '23' }],
          posts: [{ text: '@Example' }],
        },
      ],
    },
    store.agent(key),
  )
  const run = worker(store, api)
  await run()
  assert.equal(api.calls.length, 3)
  store.change(draft.id, draft.version, 'approve', 'now')
  await run()
  assert.equal(store.draft(draft.id).status, 'posted')
  const sent = JSON.parse(api.calls.at(-1).body)
  assert.equal(sent.author, approval.organization)
  assert.equal(sent.reshareContext.parent, 'urn:li:share:123')
  assert.equal(sent.commentary, '@[Example](urn:li:organization:23)')
  for (const args of [
    [{ ...token, scope: 'w_organization_social' }],
    [token, { elements: [{ ...approval, role: 'ANALYST' }] }],
    [token, { elements: [{ ...approval, state: 'REQUESTED' }] }],
    [token, { elements: [{ ...approval, organization: 'urn:li:organization:99' }] }],
    [token, { elements: [approval] }, { id: 99, localizedName: 'Wrong' }],
  ]) {
    await assert.rejects(
      mock(...args).linkedInPage({
        ...app,
        code: 'fixture',
        redirectUri: auth.searchParams.get('redirect_uri'),
      }),
      { status: 422 },
    )
  }
})
test('LinkedIn reposts and explicit company mentions leave all other punctuation literal', async () => {
  const api = mock(result(), result())
  const mentions = [{ name: 'Example', organizationId: '42' }]
  const repostUrn = 'urn:li:ugcPost:234'
  await api.publish({ ...input, repostUrn, text: '' })
  await api.publish({ ...input, repostUrn, mentions, text: '@Example! hello@Example.org (#news)' })
  const body = JSON.parse(api.calls.at(-1).body)
  assert.equal(body.commentary, '@[Example](urn:li:organization:42)! hello\\@Example.org \\(\\#news\\)')
  assert.deepEqual(body.reshareContext, { parent: repostUrn })
  for (const args of [
    { mentions },
    { mentions, text: '@ExamplePlus' },
    { mentions: [{ name: 'Bad', organizationId: 'hello' }] },
    { repostUrn: 'urn:li:activity:33' },
    { repostUrn, images: [image()] },
    { repostUrn, poll: { options: ['a', 'b'], question: 'test', durationMinutes: 1440 } },
    { platform: 'x', identity: { id: '42' }, repostUrn },
  ])
    await assert.rejects(api.publish({ ...input, ...args }), { status: 422 })
  assert.equal(api.calls.length, 2)
})
test('LinkedIn documents require a scoped writer, one titled PDF, an approved upload URL and AVAILABLE status', async (t) => {
  const store = new Store({ live: true })
  t.after(() => store.db.close())
  const li = store.connect('linkedin', { id: 'member', name: 'Member', handle: 'Member' }, tokens)
  const x = store.connect('x', { id: '1', name: 'X', handle: '@x' }, tokens)
  const writer = { id: 1, accountIds: [li] }
  const upload = { mime: 'application/pdf', base64: pdf.toString('base64'), alt: 'Overview' }
  await assert.rejects(store.media(upload, { id: 2, accountIds: [x] }), { status: 403 })
  for (const data of [
    { alt: '' },
    { base64: 'xxx' },
    { base64: Buffer.from('%PDF-1.7\n/JS\nstartxref\n10\n%%EOF').toString('base64') },
  ])
    await assert.rejects(store.media({ ...upload, ...data }, writer))
  const file = await store.media(upload, writer)
  const doc = store.image(file.id)
  assert.deepEqual(doc.bytes, pdf)
  const posts = [{ text: '', mediaIds: [file.id] }]
  store.validate({ targets: [{ accountId: li, posts }] }, writer, 'api')
  assert.throws(() => store.validate({ targets: [{ accountId: x, posts }] }), /PDF/)
  assert.throws(() => store.validate({ targets: [{ accountId: li, posts }] }, { ...writer, id: 2 }), {
    status: 403,
  })
  const id = 'urn:li:document:example'
  const value = { document: id, uploadUrl: destination }
  const api = mock(
    { value },
    new Response(null),
    { id, status: 'PROCESSING' },
    { id, status: 'AVAILABLE' },
    result(),
  )
  await api.publish({ ...input, text: '', images: [doc] })
  assert.equal(api.calls[1].headers.Authorization, 'Bearer ' + tokens.accessToken)
  assert.deepEqual(JSON.parse(api.calls.at(-1).body).content, { media: { id, title: 'Overview' } })
  const denied = mock({ value: { ...value, uploadUrl: 'https://invalid.example/dms-uploads/doc' } })
  await assert.rejects(denied.publish({ ...input, images: [doc] }), /destination/)
  assert.equal(denied.calls.length, 1)
  const failed = mock({ value }, new Response(null), { id, status: 'PROCESSING_FAILED' })
  await assert.rejects(failed.publish({ ...input, images: [doc] }), { uncertain: false })
  assert.equal(failed.calls.length, 3)
})
test('LinkedIn uploads ordered MP4 ranges without bearer tokens, strips ETag quotes and finalizes before publication', async () => {
  const id = 'urn:li:video:example'
  const uploadInstructions = [
    { firstByte: 0, lastByte: 4194303, uploadUrl: destination + '1' },
    { firstByte: 4194304, lastByte: 8388607, uploadUrl: destination + '2' },
  ]
  const value = { video: id, uploadToken: '', uploadInstructions }
  const tag = (n) => new Response(null, { headers: { etag: '"part' + n + '"' } })
  const api = mock({ value }, tag(1), tag(2), new Response(null), { status: 'AVAILABLE', id }, result())
  const reads = []
  const video = {
    mime: 'video/mp4',
    size: 4200000,
    readRange: (pos, length) => {
      reads.push([pos, length])
      return new Uint8Array(length)
    },
  }
  await api.publish({ ...input, images: [video] })
  assert.deepEqual(reads, [
    [0, 4194304],
    [4194304, 5696],
  ])
  assert.equal(api.calls[1].headers.Authorization, undefined)
  assert.deepEqual(JSON.parse(api.calls[3].body).finalizeUploadRequest, {
    video: id,
    uploadToken: '',
    uploadedPartIds: ['part1', 'part2'],
  })
  assert.deepEqual(JSON.parse(api.calls.at(-1).body).content, { media: { id } })
  const bad = mock({
    value: {
      ...value,
      uploadInstructions: [uploadInstructions[0], { ...uploadInstructions[1], firstByte: 42 }],
    },
  })
  await assert.rejects(bad.publish({ ...input, images: [video] }), /range/)
  assert.equal(bad.calls.length, 1)
  const noTag = mock({ value }, new Response(null))
  await assert.rejects(noTag.publish({ ...input, images: [video] }), /confirm/)
  assert.equal(noTag.calls.length, 2)
})
test('20 X photos load and upload sequentially and a failed read stops before final create', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => String(100 + i))
  const api = mock(...ids.map((id) => ({ data: { id } })), { data: { id: '123' } })
  const images = ids.map((_, i) => ({
    load: () => {
      assert.equal(api.calls.length, i)
      return image()
    },
  }))
  const post = { ...input, platform: 'x', identity: { id: '1' }, images }
  await api.publish(post)
  assert.deepEqual(JSON.parse(api.calls.at(-1).body).media.media_ids, ids)
  const broken = mock()
  await assert.rejects(broken.publish(post), { uncertain: false })
  assert.equal(broken.calls.length, 0)
})

test('20 LinkedIn photos use ordered MultiImage IDs without loading the entire set', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => 'urn:li:image:test' + i)
  const api = mock(
    ...ids.flatMap((id, i) => [{ value: { image: id, uploadUrl: destination + i } }, new Response(null)]),
    result(),
  )
  const images = ids.map((_, i) => ({
    load: () => {
      assert.equal(api.calls.length, i * 2)
      return image()
    },
  }))
  await api.publish({ ...input, images })
  const body = JSON.parse(api.calls.at(-1).body)
  assert.deepEqual(
    body.content.multiImage.images.map((img) => img.id),
    ids,
  )
})
