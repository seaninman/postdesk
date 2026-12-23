import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { readFileSync, existsSync, statSync, realpathSync } from 'node:fs'
import { configNames, hash, manifestLimit, signature, tables } from '../cloud/import.mjs'

function requireValid(value, message) {
  if (!value) throw Object.assign(new Error(message), { safe: true })
}

// Read the same consistent, offline snapshot twice: once to compute the
// checksum and again to stream the file. Never buffer a complete video.
function* chunks(db, row) {
  if (row.mime === 'video/mp4') {
    let part = 0
    for (const chunk of db
      .prepare('SELECT part,bytes FROM videoChunks WHERE media=? ORDER BY part')
      .iterate(row.id)) {
      requireValid(chunk.part === part++, 'Incomplete video in backup.')
      yield chunk.bytes
    }
  } else yield db.prepare('SELECT bytes FROM media WHERE id=?').get(row.id).bytes
}

function readBackup(db) {
  db.exec('PRAGMA trusted_schema=OFF; BEGIN')
  requireValid(
    db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok',
    'Backup failed SQLite integrity check.',
  )
  requireValid(!db.prepare('PRAGMA foreign_key_check').get(), 'Backup failed reference checks.')
  requireValid(
    !db.prepare("SELECT 1 FROM drafts WHERE status IN ('scheduled','sending','waiting') LIMIT 1").get(),
    'Resolve active schedules and in-flight deliveries before taking a fresh backup.',
  )
  const mode = db.prepare("SELECT value FROM config WHERE name='mode'").get().value
  const manifest = { version: 1, mode, media: [] }
  for (const [table, columns] of Object.entries(tables)) {
    if (
      ['draftVersions', 'draftComments'].includes(table) &&
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    ) {
      manifest[table] = []
      continue
    }
    const filter =
      table === 'config' ? ' WHERE name IN (' + configNames.map(() => '?').join(',') + ')' : ''
    manifest[table] = db
      .prepare('SELECT ' + columns + ' FROM ' + table + filter)
      .all(...(filter ? configNames : []))
  }
  for (const row of manifest.draftVersions) row.data = Buffer.from(row.data).toString('base64')
  for (const row of manifest.draftComments) row.body = Buffer.from(row.body).toString('base64')
  for (const row of manifest.accounts)
    if (row.secret) row.secret = Buffer.from(row.secret).toString('base64')
  for (const row of manifest.accountPhotos) row.bytes = Buffer.from(row.bytes).toString('base64')
  for (const row of db.prepare('SELECT id,agent,mime,alt FROM media ORDER BY id').all()) {
    const digest = createHash('sha256')
    let size = 0
    for (const chunk of chunks(db, row)) {
      digest.update(chunk)
      size += chunk.length
    }
    requireValid(
      size > 0 && size <= (row.mime === 'video/mp4' ? 100_000_000 : 5_000_000),
      'Invalid media size.',
    )
    manifest.media.push({ ...row, size, sha256: digest.digest('hex') })
  }
  return manifest
}

export async function migrate({ snapshot, origin, token, access, fetchImpl = fetch }) {
  const target = new URL(origin)
  requireValid(
    target.protocol === 'https:' && target.origin === origin,
    'Set POSTDESK_URL to the exact HTTPS origin without a trailing slash.',
  )
  requireValid(
    typeof token === 'string' && token.length >= 32,
    'Use a random migration token of at least 32 characters.',
  )
  const source = realpathSync(snapshot)
  requireValid(
    !existsSync(join(dirname(source), 'instance.sqlite')) &&
      !statSync(source + '-wal', { throwIfNoEntry: false })?.size,
    'Use a standalone, consistent backup outside the active workspace.',
  )
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    const manifest = readBackup(db)
    const payload = Buffer.from(JSON.stringify(manifest))
    requireValid(payload.length <= manifestLimit, 'Backup metadata exceeds 8 MB. No data was sent.')
    async function post(step, body, row) {
      const checksum = row?.sha256 ?? hash(body)
      const time = String(Date.now())
      const size = String(row?.size ?? body.length)
      const response = await fetchImpl(origin + '/_migration' + (row ? '/media' : ''), {
        method: 'POST',
        redirect: 'error',
        duplex: 'half',
        body,
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': size,
          'x-migration-size': size,
          authorization: 'Postdesk ' + signature(token, step, time, checksum, size, row?.id),
          'x-migration-time': time,
          'x-migration-step': step,
          'x-migration-checksum': checksum,
          ...(row && { 'x-migration-id': String(row.id) }),
          ...(access && { 'CF-Access-Client-Id': access.id, 'CF-Access-Client-Secret': access.secret }),
        },
      })
      requireValid(
        response.status === 200,
        'Migration ' +
          step +
          ' failed (HTTP ' +
          response.status +
          '). Check destination state and configuration.',
      )
      return response.json()
    }
    // Prove the destination has both the temporary secret and the matching
    // live database fingerprint before sending any workspace data.
    const challenge = randomBytes(32)
    const { proof } = await post('preflight', challenge)
    requireValid(
      proof === signature(token, 'ready', manifest.mode, hash(challenge)),
      'Destination did not prove the correct live workspace key. No workspace data was sent.',
    )
    for (const item of manifest.media) {
      async function* stream() {
        yield* chunks(db, item)
      }
      await post('media', stream(), item)
    }
    const receipt = await post('commit', payload)
    for (const name of ['accounts', 'drafts', 'media'])
      requireValid(
        receipt[name] === manifest[name].length,
        'Verify destination counts manually before proceeding.',
      )
    return {
      accounts: manifest.accounts.length,
      drafts: manifest.drafts.length,
      media: manifest.media.length,
    }
  } finally {
    db.close()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const env = process.env
    const read = (path) => readFileSync(path, 'utf8').trim()
    requireValid(
      env.POSTDESK_URL && env.MIGRATION_TOKEN_FILE && env.POSTDESK_BACKUP,
      'Set POSTDESK_URL, MIGRATION_TOKEN_FILE and POSTDESK_BACKUP. See docs/migration.md.',
    )
    const access =
      env.POSTDESK_ACCESS_CLIENT_ID_FILE || env.POSTDESK_ACCESS_CLIENT_SECRET_FILE
        ? {
            id: read(env.POSTDESK_ACCESS_CLIENT_ID_FILE),
            secret: read(env.POSTDESK_ACCESS_CLIENT_SECRET_FILE),
          }
        : undefined
    const counts = await migrate({
      origin: env.POSTDESK_URL,
      snapshot: env.POSTDESK_BACKUP,
      token: read(env.MIGRATION_TOKEN_FILE),
      access,
    })
    console.log('Imported with publishing paused.', counts)
  } catch (error) {
    console.error(
      error.safe
        ? error.message
        : 'Migration stopped. Check the backup, secret files, HTTPS endpoint and destination state.',
    )
    process.exitCode = 1
  }
}
