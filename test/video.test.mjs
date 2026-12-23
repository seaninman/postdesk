import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/http.mjs'
import { Store, random, worker } from '../server/store.mjs'
import { uploadVideo } from '../server/video.mjs'

const skip = ['ffmpeg', 'ffprobe'].some((name) => spawnSync(name, ['-version']).status !== 0)
  ? 'Install FFmpeg and ffprobe to run video fixture tests'
  : false
const mp4 = { 'content-type': 'video/mp4' }
function video(folder, { codec = 'libx264', audio = 'aac', duration = 1 } = {}) {
  const name = join(folder, random() + '.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=size=128x128:duration=' + duration,
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo:d=' + duration,
    '-c:v',
    codec,
    '-threads',
    '1',
    '-c:a',
    audio,
    name,
  ])
  return readFileSync(name)
}

async function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-video-'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  const origin = 'http://127.0.0.1:' + port
  const store = new Store({ live: true })
  const password = random()
  const { server } = createApp({ store, origin, folder, ownerPassword: password })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    store.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const post = (path, headers, body) =>
    fetch(origin + path, { method: 'POST', headers: { origin, 'x-postdesk': 'owner', ...headers }, body })
  const signIn = await post(
    '/api/login',
    { 'content-type': 'application/json' },
    JSON.stringify({ password }),
  )
  const cookie = signIn.headers.get('set-cookie').split(';')[0]
  const owner = { cookie, ...mp4 }
  const get = (id, headers = {}, method = 'GET') =>
    fetch(origin + '/api/media/' + id, { headers: { cookie, ...headers }, method })
  const account = (platform, id) =>
    store.connect(
      platform,
      { id, name: id, handle: id },
      { accessToken: random(), expiresAt: Date.now() + 300000 },
    )
  const x = account('x', 'test'),
    linkedin = account('linkedin', 'human')
  const writer = (id) => {
    const token = random()
    store.grant('Bot', [id], token)
    return { authorization: 'Bearer ' + token }
  }
  return { post, get, owner, store, folder, x, linkedin, writer }
}

test('video requests require owner or connected writer access before parsing, with a hard size cap and private temporary files', async (t) => {
  const { post, owner, store, folder, writer, linkedin } = await fixture(t)
  const junk = Buffer.from('not an MP4')
  assert.equal((await post('/api/media', mp4, junk)).status, 401)
  assert.equal((await post('/v2/media', mp4, junk)).status, 401)
  assert.equal((await post('/v2/media', { ...mp4, ...writer(linkedin) }, junk)).status, 422)
  assert.equal((await post('/api/media', { ...owner, origin: 'https://example.org' }, junk)).status, 403)
  assert.equal((await post('/api/media', owner, junk)).status, 422)
  await assert.rejects(uploadVideo({ headers: { 'content-length': '100000001' } }, folder), {
    status: 413,
  })
  assert.equal(store.get('SELECT COUNT(*) AS n FROM media').n, 0)
  assert.deepEqual(readdirSync(folder), [])
})

test(
  'owner upload persists a real MP4, supports authenticated seeks across chunks and reaches the worker intact',
  { skip },
  async (t) => {
    const { post, get, owner, store, folder, x, linkedin, writer } = await fixture(t)
    const padding = Buffer.alloc(650000)
    padding.writeUInt32BE(padding.length)
    padding.write('free', 4)
    const bytes = Buffer.concat([video(folder), padding])
    const upload = await post('/api/media', owner, bytes)
    assert.equal(upload.status, 200)
    const file = await upload.json()
    assert.deepEqual(file, { id: 1, mime: 'video/mp4', alt: '' })
    assert.equal((await get(file.id, { cookie: '' })).status, 401)
    assert.equal((await get(file.id, writer(x))).status, 403)
    assert.equal((await get(file.id + 1)).status, 404)
    const head = await get(file.id, {}, 'HEAD')
    assert.equal(head.headers.get('content-type'), 'video/mp4')
    assert.equal(head.headers.get('content-length'), String(bytes.length))
    assert.equal(head.headers.get('accept-ranges'), 'bytes')
    assert.equal((await head.arrayBuffer()).byteLength, 0)
    const full = await get(file.id)
    assert.equal(full.status, 200)
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes)
    const last = bytes.length - 1
    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1],
      ['bytes=524286-524291', 524286, 524291],
      ['bytes=-17', last - 16, last],
      ['bytes=600000-', 600000, last],
      ['bytes=22-900000', 22, last],
    ]) {
      const response = await get(file.id, { range })
      assert.equal(response.status, 206)
      assert.equal(
        response.headers.get('content-range'),
        'bytes ' + start + '-' + end + '/' + bytes.length,
      )
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
    }
    for (const range of ['bytes=-0', 'bytes=1-0', 'bytes=999999-', 'bytes=0-1,3-5']) {
      const response = await get(file.id, { range })
      assert.equal(response.status, 416)
      assert.equal(response.headers.get('content-range'), 'bytes */' + bytes.length)
    }
    const draft = (accountId, ...mediaIds) => ({
      targets: [{ accountId, posts: [{ text: '', mediaIds }] }],
    })
    const img = store.insertImage(Buffer.from('sample'), 'image/jpeg', '')
    assert.throws(() => store.create(draft(x, file.id, img.id)), /one video/)
    assert.equal(store.create(draft(linkedin, file.id)).targets[0].posts[0].mediaIds[0], file.id)
    const d = store.create(draft(x, file.id))
    store.change(d.id, d.version, 'approve', 'now')
    let refreshed = false,
      sent
    await worker(store, {
      async refresh() {
        refreshed = true
        return { accessToken: random(), expiresAt: Date.now() + 3600000 }
      },
      async publish(data) {
        sent = data
        return { id: '1234' }
      },
    })()
    assert.equal(refreshed, true)
    assert.equal(sent.images[0].mime, 'video/mp4')
    assert.deepEqual(sent.images[0].bytes, bytes)
    assert.equal(store.draft(d.id).status, 'posted')
    assert.equal(readdirSync(folder).length, 1)
  },
)

test(
  'agent video grants do not cross writers and malformed or unsupported files never reach the database',
  { skip },
  async (t) => {
    const { post, store, folder, x, writer } = await fixture(t)
    const agent = writer(x)
    const good = video(folder)
    for (const bad of [
      good.subarray(0, good.length - 1),
      video(folder, { codec: 'mpeg4' }),
      video(folder, { audio: 'mp3' }),
      video(folder, { duration: 0.2 }),
    ]) {
      assert.equal((await post('/v2/media', { ...mp4, ...agent }, bad)).status, 422)
    }
    const response = await post('/v2/media', { ...mp4, ...agent }, good)
    assert.equal(response.status, 200)
    const file = await response.json()
    assert.equal(file.id, 1)
    const create = (writer) =>
      post(
        '/v2/social-sets/' + x + '/drafts',
        { ...writer, 'content-type': 'application/json' },
        JSON.stringify({
          platforms: { x: { posts: [{ text: '', media_ids: [file.id] }] } },
        }),
      )
    assert.equal((await create(writer(x))).status, 403)
    const draft = await create(agent)
    assert.equal(draft.status, 200)
    assert.equal((await draft.json()).status, 'draft')
    assert.equal(store.get('SELECT COUNT(*) AS n FROM media').n, 1)
  },
)
