import { Buffer } from 'node:buffer'
import { check } from '../server/core.mjs'
import { sanitizeImage, sanitizeMp4 } from './formats.mjs'

const chunkSize = 512 * 1024
export const mediaLimits = Object.freeze({
  imageBytes: 5_000_000,
  videoBytes: 32_000_000,
  storageBytes: 512_000_000,
})

export function imageUpload({ base64, mime, alt = '' }) {
  check(
    typeof base64 === 'string' &&
      base64.length <= 6666668 &&
      ['image/png', 'image/jpeg'].includes(mime) &&
      typeof alt === 'string' &&
      alt.length <= 1000,
    'Use JPEG or PNG up to 5 MB with alt text up to 1,000 characters',
  )
  const bytes = Buffer.from(base64, 'base64')
  check(bytes.length <= mediaLimits.imageBytes, 'File too large', 413)
  check(bytes.toString('base64') === base64, 'Invalid image encoding')
  return { mime, alt, bytes: sanitizeImage(bytes, mime) }
}

export async function videoUpload(request) {
  const mime = 'video/mp4'
  check(
    request.body && /^video\/mp4(?:;|$)/i.test(request.headers.get('content-type')),
    'MP4 required',
    415,
  )
  const declared = request.headers.get('content-length')
  const capacity = declared === null ? mediaLimits.videoBytes : Number(declared)
  check(
    Number.isSafeInteger(capacity) && capacity >= 0 && capacity <= mediaLimits.videoBytes,
    'Video exceeds 32 MB',
    413,
  )
  // The router admits only one video upload at a time. Fill one bounded buffer
  // even for chunked requests. MP4 indexes may follow the entire media payload.
  const bytes = Buffer.alloc(capacity)
  let length = 0
  for await (const part of request.body) {
    check(part.byteLength <= capacity - length, 'Video exceeds upload length or 32 MB', 413)
    bytes.set(part, length)
    length += part.byteLength
  }
  check(declared === null || length === capacity, 'Incomplete video')
  const video = bytes.subarray(0, length)
  sanitizeMp4(video)
  return { mime, alt: '', bytes: video }
}

// Grant recheck, capacity and all chunks commit together. No partially written
// attachment can be served, attached to a draft or counted against the quota.
export function recordMedia(store, { mime, alt, bytes }, agent, recheck) {
  return store.tx(() => {
    const writer = recheck()
    check(writer?.id === agent?.id, 'Invalid grant', 403)
    if (mime === 'video/mp4') store.checkVideoGrant(writer)
    if (mime === 'application/pdf') store.checkDocumentGrant(writer)
    const { used } = store.get('SELECT coalesce(sum(size),0) AS used FROM media WHERE key IS NULL')
    check(
      used + bytes.length <= mediaLimits.storageBytes &&
        store.db.storage.sql.databaseSize + bytes.length <= 900_000_000,
      'Workspace media storage is full.',
      409,
    )
    const id = store.nextId('media')
    store.run(
      'INSERT INTO media(id,agent,mime,alt,size) VALUES(?,?,?,?,?)',
      id,
      writer?.id ?? null,
      mime,
      alt,
      bytes.length,
    )
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      store.run(
        'INSERT INTO videoChunks(media,part,bytes) VALUES(?,?,?)',
        id,
        offset / chunkSize,
        bytes.subarray(offset, offset + chunkSize),
      )
    }
    return { id, mime, alt }
  })
}

function readPart(store, id, offset, end) {
  const pos = offset % chunkSize
  const row = store.get(
    'SELECT bytes FROM videoChunks WHERE media=? AND part=?',
    id,
    Math.floor(offset / chunkSize),
  )
  const count = Math.min(chunkSize - pos, end - offset)
  check(row && row.bytes.byteLength >= pos + count, 'Media unavailable', 404)
  return new Uint8Array(row.bytes, pos, count)
}

export function privateStream(store, id, offset, length) {
  const end = offset + length
  const source = new ReadableStream({
    pull(controller) {
      const part = readPart(store, id, offset, end)
      controller.enqueue(part)
      offset += part.length
      if (offset === end) controller.close()
    },
  })
  // Workers drops manually set Content-Length on ordinary streaming bodies.
  // A sized response keeps seeking reliable in clients that require the header.
  if (typeof FixedLengthStream === 'undefined') return source
  const { readable, writable } = new FixedLengthStream(length)
  // pipeTo already forwards errors and cancellation to the opposite end.
  source.pipeTo(writable).catch(() => {})
  return readable
}

export function privateMedia(store, id, { mime, alt, size }) {
  function readRange(offset, length) {
    check(
      Number.isSafeInteger(offset) &&
        Number.isSafeInteger(length) &&
        offset >= 0 &&
        length > 0 &&
        offset + length <= size &&
        length <= mediaLimits.imageBytes,
      'Invalid media range',
    )
    const bytes = new Uint8Array(length)
    for (let pos = 0; pos < length;) {
      const part = readPart(store, id, offset + pos, offset + length)
      bytes.set(part, pos)
      pos += part.length
    }
    return bytes
  }
  return mime === 'video/mp4' ? { mime, alt, size, readRange } : { mime, alt, bytes: readRange(0, size) }
}
