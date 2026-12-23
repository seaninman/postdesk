// The processor receives only the attachment, never an incoming cookie, OAuth
// token, source URL or R2 credential. It has no public HTTP endpoint.
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'

function check(ok, message, status = 422) {
  if (!ok) throw Object.assign(new Error(message), { status })
}

async function processMedia(env, path, body, mime) {
  const response = await env.PROCESSOR.getByName('media').fetch('http://processor/' + path, {
    method: 'POST',
    headers: { 'Content-Type': mime },
    body,
    redirect: 'error',
  })
  if (!response.ok) {
    await response.body?.cancel()
    check(response.status !== 413, 'File too large', 413)
    check(
      response.status !== 422,
      path === 'video'
        ? 'Use a valid H.264 MP4 with optional AAC audio, 0.5 seconds to 20 minutes.'
        : 'Invalid or unsupported image',
    )
    throw new Error('Media processor unavailable')
  }
  return response
}

export async function avatar(env, bytes) {
  const response = await processMedia(env, 'avatar', bytes, 'application/octet-stream')
  check(response.headers.get('content-type') === 'image/webp', 'Invalid profile photo')
  const photo = Buffer.from(await response.arrayBuffer())
  check(photo.length > 0 && photo.length <= 100_000, 'Invalid profile photo')
  return photo
}

async function save(env, bytes, size, mime, alt) {
  const key = 'media/' + randomUUID()
  const object = await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime } })
  if (object?.size !== size) {
    if (object) await env.MEDIA.delete(key)
    throw new Error('Incomplete upload')
  }
  return { key, size, mime, alt }
}

export function uploadDocument(env, { bytes, mime, alt }) {
  return save(env, bytes, bytes.length, mime, alt)
}

export async function uploadImage(env, { base64, mime, alt = '' }) {
  check(
    typeof base64 === 'string' &&
      base64.length <= 6666668 &&
      ['image/png', 'image/jpeg'].includes(mime) &&
      typeof alt === 'string' &&
      alt.length <= 1000,
    'Use JPEG or PNG up to 5 MB with alt text up to 1,000 characters',
  )
  const input = Buffer.from(base64, 'base64')
  check(input.length <= 5_000_000, 'File too large', 413)
  check(
    mime === 'image/jpeg'
      ? input.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'Invalid image signature',
  )
  const response = await processMedia(env, 'image', input, mime)
  const bytes = new Uint8Array(await response.arrayBuffer())
  check(
    response.headers.get('content-type') === mime && bytes.length > 0 && bytes.length <= 5_000_000,
    'Invalid image',
  )
  return save(env, bytes, bytes.length, mime, alt)
}

export async function uploadVideo(env, request) {
  const mime = 'video/mp4'
  check(
    request.body && /^video\/mp4(?:;|$)/i.test(request.headers.get('content-type')),
    'MP4 required',
    415,
  )
  check(Number(request.headers.get('content-length')) <= 100_000_000, 'Video exceeds 100 MB', 413)
  const response = await processMedia(env, 'video', request.body, mime)
  // The processor enforces size while streaming to a private file. Only after
  // successful ffprobe validation does it stream the original file back.
  const size = Number(response.headers.get('x-media-size'))
  check(
    response.headers.get('content-type') === mime &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      size <= 100_000_000,
    'Invalid video',
  )
  // Cloudflare requires a known size for an R2 stream. Forward the validated
  // length explicitly since intermediary fetches can drop Content-Length.
  if (typeof FixedLengthStream !== 'undefined') {
    const { readable, writable } = new FixedLengthStream(size)
    const [metadata] = await Promise.all([
      save(env, readable, size, mime, ''),
      response.body.pipeTo(writable),
    ])
    return metadata
  }
  return save(env, response.body, size, mime, '')
}

export async function providerMedia(env, { key, size, mime, alt }) {
  async function readRange(offset, length) {
    const obj = await env.MEDIA.get(key, { range: { offset, length } })
    if (!obj || obj.size !== size) throw new Error('Media unavailable')
    const bytes = new Uint8Array(await obj.arrayBuffer())
    if (bytes.length !== length) throw new Error('Incomplete media')
    return bytes
  }
  if (mime === 'video/mp4') return { mime, alt, size, readRange }
  check(Number.isSafeInteger(size) && size > 0 && size <= 5_000_000, 'Invalid image size')
  return { mime, alt, bytes: await readRange(0, size) }
}
