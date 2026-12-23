import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { processor } from '../cloud/processor/processor.mjs'
import { uploadImage, uploadVideo, providerMedia, avatar } from '../cloud/media.mjs'
import { createProviders } from '../server/providers.mjs'

async function setup(t) {
  const server = processor().listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const objects = new Map(),
    reads = [],
    calls = []
  const env = {
    PROCESSOR: {
      getByName(name) {
        assert.equal(name, 'media')
        return {
          fetch(url, options) {
            assert.deepEqual(Object.keys(options.headers), ['Content-Type'])
            const path = new URL(url).pathname
            calls.push(path)
            return fetch('http://127.0.0.1:' + server.address().port + path, {
              ...options,
              duplex: 'half',
            })
          },
        }
      },
    },
    MEDIA: {
      async put(key, body) {
        const bytes = Buffer.from(await new Response(body).arrayBuffer())
        objects.set(key, bytes)
        return { size: bytes.length }
      },
      async get(key, { range }) {
        reads.push(range)
        const item = objects.get(key)
        if (!item) return null
        const response = new Response(item.subarray(range.offset, range.offset + range.length))
        return { size: item.length, arrayBuffer: () => response.arrayBuffer() }
      },
    },
  }
  return { env, objects, reads, calls }
}

test('private processor re-encodes photos, drops image metadata and stores only valid attachments', async (t) => {
  const { env, objects, calls } = await setup(t)
  const input = await sharp({ create: { width: 144, height: 160, channels: 3, background: 'red' } })
    .withMetadata()
    .png()
    .toBuffer()
  const meta = await uploadImage(env, { mime: 'image/png', base64: input.toString('base64'), alt: 'Red' })
  assert.match(meta.key, /^media\/[a-f\d-]+$/)
  assert.equal(meta.size, objects.get(meta.key).length)
  const result = await providerMedia(env, meta)
  assert.equal(result.alt, 'Red')
  assert.equal((await sharp(result.bytes).metadata()).exif, undefined)
  const photo = await sharp(await avatar(env, input)).metadata()
  assert.deepEqual([photo.width, photo.height, photo.format], [96, 96, 'webp'])
  await assert.rejects(
    uploadImage(env, { mime: 'image/png', base64: input.subarray(0, 12).toString('base64') }),
    { status: 422 },
  )
  await assert.rejects(uploadImage(env, { mime: 'image/jpeg', base64: input.toString('base64') }), {
    status: 422,
  })
  await assert.rejects(uploadImage(env, { mime: 'image/png', base64: 'A'.repeat(6666669) }), {
    status: 422,
  })
  assert.deepEqual(calls, ['/image', '/avatar', '/image'])
  assert.equal(objects.size, 1)
})

const clipRequest = (body, headers = {}) =>
  new Request('https://example.org/api/media', {
    method: 'POST',
    body,
    headers: { 'content-type': 'video/mp4', cookie: 'fixture', authorization: 'fixture', ...headers },
  })
test('processor rejects unsupported and oversized videos before R2 persistence', async (t) => {
  const { env, objects, calls } = await setup(t)
  await assert.rejects(uploadVideo(env, clipRequest('bad')), { status: 422 })
  await assert.rejects(uploadVideo(env, clipRequest('bad', { 'content-length': '100000001' })), {
    status: 413,
  })
  assert.deepEqual(calls, ['/video'])
  assert.equal(objects.size, 0)
})

const skip = ['ffmpeg', 'ffprobe'].some((name) => spawnSync(name, ['-version']).status !== 0)
  ? 'Install FFmpeg and ffprobe to run video fixture tests'
  : false
test(
  'cloud MP4 validation streams the original file to R2 and reads only one segment per X append',
  { skip },
  async (t) => {
    const { env, objects, reads } = await setup(t)
    const dir = mkdtempSync(join(tmpdir(), 'postdesk-cloud-mp4-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'test.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=size=128x128:duration=1',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      file,
    ])
    const partSize = 4 * 1024 * 1024
    const padding = Buffer.alloc(partSize)
    padding.writeUInt32BE(padding.length)
    padding.write('free', 4)
    const bytes = Buffer.concat([readFileSync(file), padding])
    const meta = await uploadVideo(env, clipRequest(bytes))
    assert.deepEqual(objects.get(meta.key), bytes)
    const clip = await providerMedia(env, meta)
    assert.deepEqual(reads, [])
    const segments = []
    const providers = createProviders({
      env: { X_CLIENT_ID: 'fixture', X_CLIENT_SECRET: 'fixture' },
      fetchImpl: async (url, { body }) => {
        if (url.endsWith('/append')) {
          segments.push(Buffer.from(await body.get('media').arrayBuffer()))
          return new Response(null, { status: 204 })
        }
        return Response.json({ data: { id: '12345' } })
      },
    })
    const args = {
      platform: 'x',
      identity: { id: '123' },
      tokens: { accessToken: 'fixture', expiresAt: Date.now() + 3600000 },
      text: 'Fixture',
      images: [clip],
    }
    await providers.publish(args)
    assert.deepEqual(Buffer.concat(segments), bytes)
    assert.deepEqual(reads, [
      { offset: 0, length: partSize },
      { offset: partSize, length: bytes.length - partSize },
    ])
    objects.clear()
    await assert.rejects(providers.publish(args), { uncertain: false })
  },
)
