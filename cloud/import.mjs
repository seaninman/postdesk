// A one-time, operator-enabled transfer of a stopped, trusted Postdesk backup.
// The ordinary owner and agent endpoints cannot call this as a migration.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'

export const manifestLimit = 8_000_000
export const tables = {
  config: 'name,value',
  accounts: 'id,platform,remote,name,handle,secret,slots,method',
  accountPhotos: 'account,revision,bytes',
  removedBrowsers: 'account',
  agents: 'id,name,accountIds',
  drafts: 'id,version,author,agent,data,status,createdAt,updatedAt,scheduledAt,postedAt,receipts,error',
  events: 'id,draft,version,action,actor,at',
  draftVersions: 'draft,version,at,actor,data,media',
  draftComments: 'id,draft,parent,version,actor,agent,at,body,resolved',
}
export const configNames = ['x-app', 'linkedin-app', 'last-drafts', 'last-media']

export const hash = (data) => createHash('sha256').update(data).digest('hex')
export function signature(token, step, timestamp, checksum, size = '', id = '') {
  return createHmac('sha256', token)
    .update(['postdesk-v1', step, timestamp, checksum, size, id].join('\n'))
    .digest('hex')
}
const validHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const mediaKey = (row) => 'migration/' + row.id + '-' + row.sha256
const reply = (status, body = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const empty = (store) =>
  !Object.keys(tables)
    .concat('media', 'retiredKeys')
    .some((table) => {
      if (table === 'config')
        return store.get(
          "SELECT 1 FROM config WHERE name IN ('migration-complete','last-media','last-drafts','x-app','linkedin-app') OR (name='delivery' AND value='enabled') LIMIT 1",
        )
      return store.get('SELECT 1 FROM ' + table + ' LIMIT 1')
    })
function requireValid(ok) {
  if (!ok) throw new Error('Invalid backup')
}

function restore(store, manifest) {
  return store.tx(() => {
    // Repeat after R2 I/O. Another request may have committed meanwhile.
    if (!empty(store)) return reply(409)
    for (const [table, columns] of Object.entries(tables)) {
      const fields = columns.split(',')
      const sql =
        'INSERT INTO ' + table + '(' + columns + ') VALUES(' + fields.map(() => '?').join(',') + ')'
      if (['draftVersions', 'draftComments'].includes(table) && manifest[table] === undefined) continue
      for (const row of manifest[table]) {
        if (table === 'draftVersions' || table === 'draftComments') {
          requireValid(store.get('SELECT 1 FROM drafts WHERE id=?', row.draft))
          const field = table === 'draftVersions' ? 'data' : 'body'
          row[field] = Buffer.from(row[field], 'base64')
          if (table === 'draftVersions') requireValid(Array.isArray(JSON.parse(row.media)))
        }
        if (table === 'config') requireValid(configNames.includes(row.name))
        if (table === 'accounts') {
          requireValid(['x', 'linkedin'].includes(row.platform))
          requireValid(
            row.method === 'browser' ? row.secret === null : row.method === 'api' && row.secret,
          )
          if (row.secret) row.secret = Buffer.from(row.secret, 'base64')
          requireValid(Array.isArray(JSON.parse(row.slots)))
        }
        if (table === 'accountPhotos') row.bytes = Buffer.from(row.bytes, 'base64')
        if (table === 'drafts') {
          requireValid(
            [
              'draft',
              'manual',
              'opened',
              'posted',
              'failed',
              'uncertain',
              'archived',
              'trashed',
            ].includes(row.status),
          )
          requireValid(Array.isArray(JSON.parse(row.receipts)))
          const draft = JSON.parse(row.data)
          requireValid(Array.isArray(draft.targets) && draft.targets.length)
          for (const target of draft.targets) {
            requireValid(store.get('SELECT 1 FROM accounts WHERE id=?', target.accountId))
            for (const post of target.posts)
              for (const id of post.mediaIds) requireValid(manifest.media.some((m) => m.id === id))
          }
        }
        store.run(sql, ...fields.map((field) => row[field]))
      }
    }
    // Reserve previous writer IDs, but never carry over their credentials.
    store.run('UPDATE agents SET revoked=1')
    for (const item of manifest.media)
      store.run(
        'INSERT INTO media(id,agent,mime,alt,key,size) VALUES(?,?,?,?,?,?)',
        item.id,
        item.agent,
        item.mime,
        item.alt,
        mediaKey(item),
        item.size,
      )
    store.run("INSERT OR REPLACE INTO config(name,value) VALUES('delivery','paused')")
    store.run("INSERT INTO config(name,value) VALUES('migration-complete',?)", new Date().toISOString())
    return reply(200, {
      accounts: manifest.accounts.length,
      drafts: manifest.drafts.length,
      media: manifest.media.length,
    })
  })
}

export async function importWorkspace(request, store, env) {
  try {
    const token = env.MIGRATION_TOKEN
    if (
      !store.live ||
      env.POSTDESK_PAUSED !== 'true' ||
      typeof token !== 'string' ||
      token.length < 32 ||
      request.method !== 'POST' ||
      request.headers.has('Origin')
    )
      return reply(404)
    const { pathname, search } = new URL(request.url)
    const step = request.headers.get('x-migration-step')
    if (
      search ||
      !['preflight', 'media', 'commit'].includes(step) ||
      pathname !== (step === 'media' ? '/_migration/media' : '/_migration')
    )
      return reply(404)
    const checksum = request.headers.get('x-migration-checksum')
    const timestamp = request.headers.get('x-migration-time')
    const size = Number(request.headers.get('x-migration-size'))
    const id = request.headers.get('x-migration-id') ?? ''
    const mac = request.headers.get('authorization')?.match(/^Postdesk ([a-f0-9]{64})$/)?.[1]
    if (
      !validHash(checksum) ||
      !mac ||
      !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 300000 ||
      !timingSafeEqual(
        Buffer.from(mac),
        Buffer.from(signature(token, step, timestamp, checksum, size, id)),
      )
    )
      return reply(403)
    if (!empty(store)) return reply(409)
    const mode = store.get("SELECT value FROM config WHERE name='mode'").value
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > (step === 'media' ? 100_000_000 : manifestLimit)
    )
      return reply(413)
    if (step === 'media') {
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return reply(400)
      // Staging keys are content-addressed. A retry cannot overwrite committed
      // content with different bytes, including during a concurrent commit.
      const put = (stream) =>
        env.MEDIA.put(mediaKey({ id, sha256: checksum }), stream, { sha256: checksum })
      if (typeof FixedLengthStream !== 'undefined') {
        const { readable, writable } = new FixedLengthStream(size)
        await Promise.all([put(readable), request.body.pipeTo(writable)])
      } else await put(request.body)
      return reply(200)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for await (const chunk of request.body) {
      if (offset + chunk.length > size) return reply(413)
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    if (offset !== size || hash(bytes) !== checksum) return reply(400)
    if (step === 'preflight') return reply(200, { proof: signature(token, 'ready', mode, checksum) })
    const manifest = JSON.parse(new TextDecoder().decode(bytes))
    if (manifest.mode !== mode || manifest.version !== 1) return reply(422)
    for (const row of manifest.media) {
      requireValid(Number.isSafeInteger(row.id) && row.id > 0 && validHash(row.sha256))
      requireValid(['image/png', 'image/jpeg', 'video/mp4', 'application/pdf'].includes(row.mime))
      const object = await env.MEDIA.head(mediaKey(row))
      requireValid(
        object?.size === row.size && Buffer.from(object.checksums.sha256).toString('hex') === row.sha256,
      )
    }
    return restore(store, manifest)
  } catch {
    // Never propagate provider credentials, SQL rows or private draft contents.
    return reply(422)
  }
}
