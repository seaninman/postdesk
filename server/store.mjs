import { documentUpload } from './document.mjs'
import { DatabaseSync } from 'node:sqlite'
import { readSync } from 'node:fs'
import { WorkspaceStore, check } from './core.mjs'
import { transformImage } from './avatar.mjs'

export * from './core.mjs'

const chunkSize = 512 * 1024
export class Store extends WorkspaceStore {
  constructor({ path = ':memory:', ...options } = {}) {
    const db = new DatabaseSync(path)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;')
    try {
      super({ ...options, db })
    } catch (error) {
      db.close()
      throw error
    }
  }
  get(q, ...args) {
    return this.db.prepare(q).get(...args)
  }
  all(q, ...args) {
    return this.db.prepare(q).all(...args)
  }
  run(q, ...args) {
    return this.db.prepare(q).run(...args)
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  async media({ base64, mime, alt = '' }, agent) {
    if (mime === 'application/pdf') {
      this.checkDocumentGrant(agent)
      const doc = documentUpload({ base64, mime, alt })
      return this.insertImage(doc.bytes, mime, doc.alt, agent?.id ?? null)
    }
    check(
      typeof base64 === 'string' &&
        base64.length <= 6666668 &&
        ['image/jpeg', 'image/png'].includes(mime) &&
        typeof alt === 'string' &&
        alt.length <= 1000,
      'Use JPEG or PNG up to 5 MB with alt text up to 1,000 characters',
    )
    const input = Buffer.from(base64, 'base64')
    check(input.length <= 5e6, 'File too large')
    check(
      mime === 'image/jpeg'
        ? input.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'Invalid image signature',
    )
    const bytes = await transformImage(input, mime)
    return this.insertImage(bytes, mime, alt, agent?.id ?? null)
  }
  insertImage(bytes, mime, alt, owner = null) {
    const id = this.run(
      'INSERT INTO media(id,agent,mime,alt,bytes) VALUES(?,?,?,?,?)',
      this.nextId('media'),
      owner,
      mime,
      alt,
      bytes,
    ).lastInsertRowid
    return { id, mime, alt }
  }
  // Store bounded rows in the workspace database. A range request should never
  // have to load the entire video and existing SQLite backup procedures still work.
  insertVideo(fd, size, agent) {
    this.checkVideoGrant(agent)
    return this.tx(() => {
      const id = this.run(
        "INSERT INTO media(id,agent,mime,alt) VALUES(?,?,'video/mp4','')",
        this.nextId('media'),
        agent?.id ?? null,
      ).lastInsertRowid
      const add = this.db.prepare('INSERT INTO videoChunks VALUES(?,?,?)')
      const buffer = Buffer.allocUnsafe(chunkSize)
      for (let pos = 0; pos < size; pos += chunkSize) {
        const n = Math.min(chunkSize, size - pos)
        check(readSync(fd, buffer, 0, n, pos) === n, 'Unable to read video')
        add.run(id, pos / chunkSize, buffer.subarray(0, n))
      }
      return { id, mime: 'video/mp4', alt: '' }
    })
  }
  mediaInfo(id) {
    const row = this.get(
      'SELECT mime,alt,COALESCE(length(bytes), (SELECT SUM(length(bytes)) FROM videoChunks WHERE media=?)) AS size FROM media WHERE id=?',
      id,
      id,
    )
    check(row?.size, 'Media not found', 404)
    return row
  }
  *mediaRange(id, mime, start, end) {
    if (mime !== 'video/mp4') {
      yield this.get('SELECT bytes FROM media WHERE id=?', id).bytes.subarray(start, end + 1)
      return
    }
    const part = this.db.prepare('SELECT bytes FROM videoChunks WHERE media=? AND part=?')
    for (let pos = start; pos <= end; pos += chunkSize - (pos % chunkSize)) {
      const { bytes } = part.get(id, Math.floor(pos / chunkSize))
      const offset = pos % chunkSize
      yield bytes.subarray(offset, offset + end - pos + 1)
    }
  }
  image(id) {
    const { mime, alt, size } = this.mediaInfo(id)
    const bytes = Buffer.allocUnsafe(size)
    let offset = 0
    for (const chunk of this.mediaRange(id, mime, 0, size - 1)) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    check(offset === size, 'Incomplete media file')
    return { mime, alt, bytes }
  }
}
