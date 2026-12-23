import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { random, seal, unseal, Store } from '../server/store.mjs'
import { migrate } from '../scripts/cloud-migrate.mjs'
import { importWorkspace, hash } from '../cloud/import.mjs'

function setup(t, alterSource) {
  const folder = mkdtempSync(join(tmpdir(), 'postdesk-migration-'))
  const snapshot = join(folder, 'copy.sqlite')
  const key = randomBytes(32),
    writer = random(),
    accessToken = random(),
    token = random()
  const source = new Store({ live: true, path: snapshot, key })
  const accountId = source.connect(
    'x',
    { id: '321', name: 'Test', handle: '@test', photo: Buffer.from('fixture') },
    { accessToken },
  )
  source.grant('Writer', [accountId], writer)
  const agent = source.agent(writer)
  source.run("INSERT INTO config VALUES('delivery','enabled')")
  source.run("UPDATE config SET value='local-only' WHERE name='owner'")
  source.run(
    "INSERT INTO config VALUES('x-app',?)",
    seal(key, { X_CLIENT_ID: 'fixture' }, 'postdesk:x-oauth-app').toString('base64'),
  )
  const image = source.insertImage(Buffer.from('fake image'), 'image/png', 'alt', agent.id)
  const draft = source.create(
    { targets: [{ accountId, posts: [{ text: 'unpublished', mediaIds: [image.id] }] }] },
    agent,
    'test-key',
  )
  const video = source.run("INSERT INTO media(mime,alt) VALUES('video/mp4','')").lastInsertRowid
  source.run('INSERT INTO videoChunks VALUES(?,?,?)', video, 0, Buffer.from('fake '))
  source.run('INSERT INTO videoChunks VALUES(?,?,?)', video, 1, Buffer.from('video'))
  const posted = source.create({
    targets: [{ accountId, posts: [{ text: 'published', mediaIds: [video] }] }],
  })
  source.run(
    "UPDATE drafts SET status='posted',receipts=? WHERE id=?",
    JSON.stringify([{ id: '123', accountId, index: 0 }]),
    posted.id,
  )
  alterSource?.(source)
  source.db.close()
  const destination = new Store({ live: true, key })
  t.after(() => {
    destination.db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  destination.db.exec('ALTER TABLE media ADD COLUMN key TEXT; ALTER TABLE media ADD COLUMN size INTEGER')
  const objects = new Map(),
    steps = []
  const env = {
    POSTDESK_PAUSED: 'true',
    MIGRATION_TOKEN: token,
    MEDIA: {
      async put(path, stream, { sha256 }) {
        const bytes = Buffer.from(await new Response(stream).arrayBuffer())
        assert.equal(hash(bytes), sha256)
        objects.set(path, bytes)
      },
      async head(path) {
        const bytes = objects.get(path)
        return { size: bytes.length, checksums: { sha256: Buffer.from(hash(bytes), 'hex') } }
      },
    },
  }
  const options = {
    origin: 'https://test.invalid',
    snapshot,
    token,
    fetchImpl: async (url, init) => {
      assert.equal(init.redirect, 'error')
      const req = new Request(url, init)
      const step = req.headers.get('x-migration-step')
      steps.push(step)
      assert.ok(!req.headers.get('authorization').includes(token))
      if (step === 'commit') {
        const text = await req.clone().text()
        for (const secret of [writer, accessToken, key.toString('base64'), 'local-only', 'test-key'])
          assert.ok(!text.includes(secret))
      }
      return importWorkspace(req, destination, env)
    },
  }
  return { destination, objects, steps, env, options, key, accessToken, writer, draft, posted }
}

test('one-time migration preserves encrypted grants, post receipts, media and IDs but revokes writer access and pauses delivery', async (t) => {
  const { destination, objects, options, key, accessToken, writer, draft, posted } = setup(t)
  assert.deepEqual(await migrate(options), { accounts: 1, drafts: 2, media: 2 })
  assert.equal(
    unseal(key, destination.get('SELECT secret FROM accounts').secret, 'x:321').accessToken,
    accessToken,
  )
  assert.equal(
    unseal(
      key,
      Buffer.from(destination.get("SELECT value FROM config WHERE name='x-app'").value, 'base64'),
      'postdesk:x-oauth-app',
    ).X_CLIENT_ID,
    'fixture',
  )
  assert.equal(destination.get("SELECT value FROM config WHERE name='delivery'").value, 'paused')
  assert.equal(destination.get("SELECT value FROM config WHERE name='owner'").value, 'pending')
  assert.deepEqual(destination.draft(draft.id), draft)
  assert.equal(destination.draft(posted.id).receipts[0].id, '123')
  assert.equal(destination.draft(posted.id).status, 'posted')
  assert.deepEqual(
    [...objects.values()].map((v) => v.toString()),
    ['fake image', 'fake video'],
  )
  assert.equal(
    destination.get('SELECT count(*) AS n FROM media WHERE key IS NOT NULL AND bytes IS NULL').n,
    2,
  )
  assert.throws(() => destination.agent(writer), { status: 401 })
  assert.ok(destination.grant('New writer', [1], random()) > draft.agentId)
  await assert.rejects(migrate(options), /409/)
})

test('migration refuses active work, non-HTTPS origins, incorrect keys and unpaused workspaces', async (t) => {
  const { destination, steps, options, env } = setup(t)
  await assert.rejects(migrate({ ...options, origin: 'http://test.invalid' }), /HTTPS/)
  const busy = setup(t, (store) => store.run("UPDATE drafts SET status='scheduled'"))
  await assert.rejects(migrate(busy.options), /active schedules/)
  assert.deepEqual(busy.steps, [])
  env.POSTDESK_PAUSED = 'false'
  await assert.rejects(migrate(options), /404/)
  env.POSTDESK_PAUSED = 'true'
  await assert.rejects(migrate({ ...options, token: random() }), /403/)
  destination.run("UPDATE config SET value='wrong' WHERE name='mode'")
  await assert.rejects(migrate(options), /workspace key/)
  assert.deepEqual(steps, ['preflight', 'preflight', 'preflight'])
})

test('cloud import rejects corrupted media and rolls back invalid manifests without partial data', async (t) => {
  const { destination, env, options } = setup(t)
  const head = env.MEDIA.head
  env.MEDIA.head = async () => null
  await assert.rejects(migrate(options), /422/)
  assert.deepEqual(destination.accounts(), [])
  env.MEDIA.head = head
  assert.equal((await migrate(options)).drafts, 2)
  const bad = setup(t, (store) => store.run("UPDATE drafts SET data='{}' WHERE status='posted'"))
  await assert.rejects(migrate(bad.options), /422/)
  assert.deepEqual(bad.destination.accounts(), [])
  assert.deepEqual(bad.destination.drafts(), [])
})
