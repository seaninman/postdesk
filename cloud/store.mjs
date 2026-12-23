import { documentUpload } from '../server/document.mjs'
import { Buffer } from 'node:buffer'
import { WorkspaceStore, check } from '../server/core.mjs'
import {
  imageUpload,
  videoUpload,
  mediaLimits,
  privateMedia,
  privateStream,
  recordMedia,
} from './sqlite-media.mjs'
import { sanitizeImage } from './formats.mjs'
import { avatar, providerMedia, uploadDocument, uploadImage, uploadVideo } from './media.mjs'

// SQL bindings on Workers use ArrayBuffer for blobs. Limit each binding
// to the view, especially when a Buffer shares a larger backing page.
function binding(value) {
  return ArrayBuffer.isView(value)
    ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    : value
}

export function workspaceKey(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value), 'Missing workspace key')
  const key = Buffer.from(value, 'base64')
  check(key.length === 32 && key.toString('base64') === value, 'Invalid workspace key')
  return key
}

export class CloudStore extends WorkspaceStore {
  constructor(storage, env) {
    super({
      db: { exec: (sql) => storage.sql.exec(sql), storage },
      key: workspaceKey(env.WORKSPACE_KEY),
      live: true,
      zone: env.WORKSPACE_TIMEZONE || 'America/Chicago',
      quotes: env.X_QUOTE_ENABLED === 'true',
      replies: env.X_REPLIES_ENABLED === 'true',
    })
    this.env = env
    const processor = !!(env.MEDIA && env.PROCESSOR)
    if (!processor && env.POSTDESK_SQLITE_MEDIA === 'true') this.mediaLimits = mediaLimits
    this.mediaEnabled = processor || !!this.mediaLimits
    this.avatar = (bytes, platform) => {
      if (processor) return avatar(env, bytes)
      // LinkedIn supplies a small thumbnail. Strip metadata without a paid processor.
      if (platform !== 'linkedin' || bytes.length >= 100000) return null
      return sanitizeImage(bytes, bytes[0] === 0x89 ? 'image/png' : 'image/jpeg')
    }
    if (!this.all('PRAGMA table_info(media)').some((column) => column.name === 'key')) {
      this.tx(() => {
        this.db.exec('ALTER TABLE media ADD COLUMN key TEXT; ALTER TABLE media ADD COLUMN size INTEGER;')
      })
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS pendingRemoval (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS transient (scope TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY(scope,key));`)
  }
  get(sql, ...args) {
    return this.all(sql, ...args)[0]
  }
  all(sql, ...args) {
    return this.db.storage.sql.exec(sql, ...args.map(binding)).toArray()
  }
  run(sql, ...args) {
    this.db.storage.sql.exec(sql, ...args.map(binding)).toArray()
    return this.get('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid')
  }
  tx(fn) {
    return this.db.storage.transactionSync(fn)
  }
  async media(data, agent, recheck) {
    check(this.mediaEnabled, 'This workspace has no media processor.', 409)
    if (data.mime === 'application/pdf') {
      this.checkDocumentGrant(agent)
      const doc = documentUpload(data)
      if (this.mediaLimits) return recordMedia(this, doc, agent, recheck)
      return this.record(await uploadDocument(this.env, doc), agent, recheck)
    }
    if (this.mediaLimits) return recordMedia(this, imageUpload(data), agent, recheck)
    return this.record(await uploadImage(this.env, data), agent, recheck)
  }
  async video(request, agent, recheck) {
    check(this.mediaEnabled, 'This workspace has no media processor.', 409)
    if (this.mediaLimits) return recordMedia(this, await videoUpload(request), agent, recheck)
    return this.record(await uploadVideo(this.env, request), agent, recheck)
  }
  record({ key, size, mime, alt }, agent, recheck) {
    try {
      const writer = recheck()
      check(writer?.id === agent?.id, 'Invalid grant', 403)
      if (mime === 'video/mp4') this.checkVideoGrant(writer)
      if (mime === 'application/pdf') this.checkDocumentGrant(writer)
      const id = this.nextId('media')
      this.run(
        'INSERT INTO media(id,agent,mime,alt,key,size) VALUES(?,?,?,?,?,?)',
        id,
        writer?.id ?? null,
        mime,
        alt,
        key,
        size,
      )
      return { id, mime, alt }
    } catch (error) {
      this.run('INSERT OR IGNORE INTO pendingRemoval VALUES(?)', key)
      throw error
    }
  }
  mediaInfo(id) {
    const row = this.get('SELECT key,size,mime,alt FROM media WHERE id=?', id)
    check(row?.size && (row.key === null || this.env.MEDIA), 'Media not found', 404)
    return row
  }
  image(id) {
    const row = this.mediaInfo(id)
    return row.key === null ? privateMedia(this, id, row) : providerMedia(this.env, row)
  }
  deleteMedia(id) {
    this.run(
      'INSERT OR IGNORE INTO pendingRemoval SELECT key FROM media WHERE id=? AND key IS NOT NULL',
      id,
    )
    super.deleteMedia(id)
  }
  async collect() {
    const keys = this.all('SELECT key FROM pendingRemoval LIMIT 100').map((r) => r.key)
    if (!keys.length) return
    await this.env.MEDIA.delete(keys)
    this.tx(() => {
      for (const key of keys) this.run('DELETE FROM pendingRemoval WHERE key=?', key)
    })
  }
  async serveMedia(id, request) {
    const { key, size, mime } = this.mediaInfo(id)
    const range = request.headers.get('Range')
    let start = 0,
      end = size - 1
    const headers = new Headers({ 'Content-Type': mime, 'Accept-Ranges': 'bytes' })
    if (mime === 'application/pdf')
      headers.set('Content-Disposition', 'attachment; filename="postdesk.pdf"')
    if (range !== null) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
      if (match?.[1]) {
        start = Number(match[1])
        if (match[2]) end = Math.min(end, Number(match[2]))
      } else start = match?.[2] ? Math.max(0, size - Number(match[2])) : size
      if (start > end)
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
    }
    const length = end - start + 1
    headers.set('Content-Length', String(length))
    const status = range === null ? 200 : 206
    if (request.method === 'HEAD') return new Response(null, { headers, status })
    if (key === null) return new Response(privateStream(this, id, start, length), { headers, status })
    const object = await this.env.MEDIA.get(key, { range: { offset: start, length } })
    check(object?.size === size, 'Media unavailable', 404)
    return new Response(object.body, { headers, status })
  }
}

// Keep expiring authentication state across object hibernation and deploys.
export class DurableMap {
  constructor(store, scope) {
    this.store = store
    this.scope = scope
  }
  get(key) {
    const row = this.store.get('SELECT value FROM transient WHERE scope=? AND key=?', this.scope, key)
    return row && JSON.parse(row.value)
  }
  set(key, value) {
    this.store.run(
      'INSERT OR REPLACE INTO transient VALUES(?,?,?)',
      this.scope,
      key,
      JSON.stringify(value),
    )
    return this
  }
  delete(key) {
    return !!this.store.run('DELETE FROM transient WHERE scope=? AND key=?', this.scope, key).changes
  }
  *[Symbol.iterator]() {
    for (const { key, value } of this.store.all(
      'SELECT key,value FROM transient WHERE scope=?',
      this.scope,
    ))
      yield [key, JSON.parse(value)]
  }
}
