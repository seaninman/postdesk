import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Store, check } from './store.mjs'
import { createApp } from './http.mjs'
import { seed } from './sample.mjs'
process.umask(0o077)
const env = process.env,
  live = env.POSTDESK_MODE !== 'demo'
check(env.POSTDESK_MODE === undefined || ['demo', 'live'].includes(env.POSTDESK_MODE), 'Invalid mode')
const port = Number(env.PORT || 4317),
  local = 'http://127.0.0.1:' + port
check(Number.isSafeInteger(port) && port >= 1 && port <= 65535, 'Use a valid port')
const origin = live && env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN : local
check(
  origin === local || (new URL(origin).protocol === 'https:' && new URL(origin).origin === origin),
  'Use a canonical HTTPS origin without a trailing slash',
)
const folder = resolve(env.DATA_DIR || '.data', live ? 'live' : 'demo')
const ownerPassword =
  live && env.OWNER_PASSWORD_FILE ? readFileSync(env.OWNER_PASSWORD_FILE, 'utf8').trim() : null
check(
  !live || (!env.OWNER_PASSWORD_FILE && !env.PUBLIC_ORIGIN) || ownerPassword?.length >= 20,
  'With PUBLIC_ORIGIN or OWNER_PASSWORD_FILE configured, provide an owner password file with at least 20 characters',
)
mkdirSync(folder, { recursive: true, mode: 0o700 })
// A second server must not quarantine deliveries belonging to a running worker.
// SQLite releases the exclusive lock if this process exits unexpectedly.
const lock = new DatabaseSync(join(folder, 'instance.sqlite'))
try {
  lock.exec('BEGIN EXCLUSIVE')
} catch {
  throw new Error('This workspace already has a running server.')
}
const keyPath = env.ENCRYPTION_KEY_FILE && live ? env.ENCRYPTION_KEY_FILE : join(folder, 'encryption.key')
const path = join(folder, 'workspace.sqlite')
if (!existsSync(keyPath) && !existsSync(path))
  writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
const key = readFileSync(keyPath)
check(key.length === 32, 'Expected a 32-byte binary key file')
const store = new Store({
  live,
  key,
  path,
  zone: env.WORKSPACE_TIMEZONE || 'America/Chicago',
  quotes: env.X_QUOTE_ENABLED === 'true',
  replies: env.X_REPLIES_ENABLED === 'true',
})
await seed(store)
const paused = env.POSTDESK_PAUSED ? live && env.POSTDESK_PAUSED !== 'false' : undefined
const { server, tick, isPaused } = createApp({ store, folder, origin, ownerPassword, paused })
server.on('close', () => lock.close())
server.listen(port, '127.0.0.1', () => {
  console.log(
    'Postdesk ' + (live ? (isPaused() ? 'API PAUSED' : 'API ENABLED') : 'SIMULATION') + ' ' + origin,
  )
  const run = () => tick().catch(() => console.error('Delivery paused. Check the local database.'))
  run()
  setInterval(run, 5000).unref()
})
