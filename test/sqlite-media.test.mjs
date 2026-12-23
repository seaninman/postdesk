import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { spawnSync, execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fixture, random } from './workerd-fixture.mjs'
import { mediaLimits, recordMedia, videoUpload } from '../cloud/sqlite-media.mjs'
import { sanitizeMp4 } from '../cloud/formats.mjs'

const enabled = { POSTDESK_SQLITE_MEDIA: 'true' }
const skip = spawnSync('ffmpeg', ['-version']).status !== 0 ? 'Install FFmpeg for media tests' : false

function video(folder) {
  const path = join(folder, 'fixture.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=size=96x96:duration=1',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo:d=1',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-c:a',
    'aac',
    '-metadata',
    'comment=private tag',
    path,
  ])
  return readFileSync(path)
}

test('free Worker stores private sanitized images, guards agent boundaries and purges media', async (t) => {
  const { start, request, login, read } = fixture(t)
  await start(enabled, [])
  await login()
  const state = await request('/api/state')
  assert.equal(state.mediaEnabled, true)
  assert.deepEqual(state.mediaLimits, mediaLimits)
  assert.equal(state.mediaUsed, 0)
  const { id: accountId } = await request('/api/connect', {
    platform: 'x',
    method: 'browser',
    name: 'Fixture',
    handle: '@fixture',
  })
  const grant = (name) => request('/api/grant', { accountIds: [accountId], name })
  const { token } = await grant('Writer')
  const other = await grant('Other')
  for (const ext of ['png', 'jpeg']) {
    const encoded = await sharp({ create: { width: 40, height: 50, channels: 3, background: 'red' } })
      .withExif({ IFD0: { ImageDescription: 'private tag' } })
      [ext]({ progressive: true })
      .toBuffer()
    assert.ok(encoded.includes('private tag'))
    const payload = { mime: 'image/' + ext, base64: encoded.toString('base64'), alt: 'Red' }
    await request('/api/media', { ...payload, base64: encoded.subarray(0, -2).toString('base64') }, 422)
    await request('/api/media', { ...payload, base64: 'aWRlbw==' }, 422)
    const { id, alt } = await request('/v2/media', payload, 200, token)
    assert.equal(alt, 'Red')
    const path = '/api/media/' + id
    assert.equal((await read(path, { cookie: '' })).status, 401)
    assert.equal((await read(path, { authorization: 'Bearer ' + token })).status, 403)
    const response = await read(path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.ok(!bytes.includes('private tag'))
    assert.equal((await sharp(bytes).raw().toBuffer()).length, 40 * 50 * 3)
    assert.equal((await request('/api/state')).mediaUsed, bytes.length)
    const data = { platforms: { x: { posts: [{ text: 'Test', media_ids: [id] }] } } }
    await request('/v2/social-sets/1/drafts', data, 403, other.token)
    const draft = await request('/v2/social-sets/1/drafts', data, 200, token)
    const trash = await request('/api/change', { id: draft.id, version: draft.version, action: 'trash' })
    await request('/api/change', { id: draft.id, version: trash.version, action: 'purge' })
    assert.equal((await read(path)).status, 404)
  }
})

test('free media checks workspace quota, database headroom and grant after upload', async () => {
  const data = { mime: 'image/png', bytes: Buffer.alloc(2) }
  const store = {
    tx: (fn) => fn(),
    get: () => ({ used: mediaLimits.storageBytes - 1 }),
    db: { storage: { sql: { databaseSize: 1 } } },
  }
  assert.throws(() => recordMedia(store, data, { id: 2 }, () => ({ id: 3 })), { status: 403 })
  assert.throws(() => recordMedia(store, data, null, () => {}), { status: 409 })
  store.get = () => ({ used: 0 })
  store.db.storage.sql.databaseSize = 900_000_000
  assert.throws(() => recordMedia(store, data, null, () => {}), { status: 409 })
  const upload = (declared, bytes) =>
    videoUpload(
      new Request('https://workspace.example/api/media', {
        method: 'POST',
        headers: { 'content-type': 'video/mp4', 'content-length': String(declared) },
        body: Buffer.alloc(bytes),
      }),
    )
  await assert.rejects(upload(mediaLimits.videoBytes + 1, 1), { status: 413 })
  await assert.rejects(upload(1, 2), { status: 413 })
  await assert.rejects(upload(2, 1), { status: 422 })
})

test(
  '32 MB MP4 upload, seeking across chunks, restart, X segments and explicit approval',
  { skip },
  async (t) => {
    const segments = [],
      posts = []
    const { start, request, login, upload, read, folder } = fixture(t, async (req) => {
      const path = new URL(req.url).pathname
      if (path === '/2/oauth2/token') return Response.json({ access_token: random(), expires_in: 7200 })
      if (path === '/2/users/me')
        return Response.json({ data: { id: '1234', username: 'fixture', name: 'Test' } })
      if (path.endsWith('/initialize') || path.endsWith('/finalize'))
        return Response.json({ data: { id: '34567' } })
      if (path.endsWith('/append')) {
        const form = await req.formData()
        segments.push(Buffer.from(await form.get('media').arrayBuffer()))
        return new Response(null, { status: 204 })
      }
      if (path === '/2/tweets') {
        posts.push(await req.json())
        return Response.json({ data: { id: '45678' } })
      }
      return new Response(null, { status: 403 })
    })
    await start(enabled, [])
    await login()
    await request('/api/x-app', { clientId: random(), clientSecret: random() })
    const { link } = await request('/api/connect', { platform: 'x' })
    const state = new URL(link).searchParams.get('state')
    assert.equal(
      await request('/oauth/x/callback?code=fixture&state=' + state, null, 303),
      '/?connection=success',
    )
    const { token } = await request('/api/grant', { name: 'Writer', accountIds: [1] })
    const clip = video(folder)
    assert.ok(clip.includes('private tag'))
    for (const box of ['avcC', 'esds', 'moov', 'stco', 'dref', 'avc1', 'mp4a']) {
      const malformed = Buffer.from(clip)
      const pos = malformed.lastIndexOf(box)
      assert.ok(pos > 0)
      malformed.write('bad!', pos)
      assert.throws(() => sanitizeMp4(malformed), { status: 422 })
    }
    const badSamples = Buffer.from(clip)
    badSamples.fill(0, clip.indexOf('mdat') + 4, clip.indexOf('moov') - 4)
    assert.equal((await upload(badSamples)).status, 422)
    assert.equal((await upload(clip.subarray(0, -1))).status, 422)
    const clean = Buffer.from(clip)
    sanitizeMp4(clean)
    execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', 'pipe:0', '-f', 'null', '-'], {
      input: clean,
    })
    const padded = Buffer.alloc(mediaLimits.videoBytes)
    clip.copy(padded)
    // Split a box header across SQLite rows so a misplaced seek is observable.
    padded.writeUInt32BE(524283 - clip.length, clip.length)
    padded.writeUInt32BE(padded.length - 524283, 524283)
    padded.write('free', 524287)
    padded.write('free', clip.length + 4)
    const result = await upload(padded, token)
    assert.equal(result.status, 200)
    const { id: mediaId } = await result.json()
    const path = '/api/media/' + mediaId
    await start({}, [])
    assert.equal((await upload(clip)).status, 409)
    const head = await read(path, {}, 'HEAD')
    assert.equal(head.headers.get('content-length'), String(padded.length))
    const part = await read(path, { Range: 'bytes=524280-524299' })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-length'), '20')
    assert.equal(part.headers.get('content-range'), 'bytes 524280-524299/' + padded.length)
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), padded.subarray(524280, 524300))
    assert.equal((await read(path, { Range: 'bytes=' + padded.length + '-' })).status, 416)
    await start(enabled, [])
    const { id, version } = await request('/api/create', {
      data: { targets: [{ accountId: 1, posts: [{ text: 'Test', mediaIds: [mediaId] }] }] },
    })
    assert.equal(posts.length, 0)
    await request('/api/delivery', { enabled: true })
    await request('/api/change', { id, version, action: 'approve', at: 'now' })
    for (let n = 0; n < 100 && !posts.length; n++)
      await new Promise((resolve) => setTimeout(resolve, 100))
    const draft = (await request('/api/state')).drafts[0]
    assert.equal(draft.status, 'posted', draft.error)
    assert.deepEqual(posts[0].media.media_ids, ['34567'])
    assert.equal(segments.length, 8)
    sanitizeMp4(padded)
    assert.ok(!padded.includes('private tag'))
    assert.equal(Buffer.compare(Buffer.concat(segments), padded), 0)
  },
)
