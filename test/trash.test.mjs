import test from 'node:test'
import assert from 'node:assert/strict'
import { Store, random } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const days30 = 30 * 24 * 60 * 60 * 1000
const data = (text = 'Keep this draft', mediaIds = []) => ({
  title: 'Working draft',
  tags: ['test'],
  planAt: '2030-03-17T14:30:00.000Z',
  targets: [{ accountId: 1, posts: [{ text, mediaIds }] }],
})
function setup(t) {
  const store = new Store({ live: true })
  store.addBrowser('Test', '@example')
  t.after(() => store.db.close())
  return store
}
test('owner can restore an archived or editable draft from Trash with all content intact', (t) => {
  const store = setup(t)
  const d = store.create(data())
  assert.throws(() => store.purgeDraft(d.id, d.version), { status: 409 })
  const archived = store.change(d.id, d.version, 'archive')
  assert.equal(store.purgeExpired(Date.now() + 2 * days30), 0)
  const gone = store.change(d.id, archived.version, 'trash')
  assert.equal(gone.status, 'trashed')
  assert.equal(Date.parse(gone.purgeAt) - Date.parse(gone.updatedAt), days30)
  assert.throws(() => store.purgeDraft(d.id, archived.version), { status: 409 })
  for (const action of ['approve', 'trash', 'archive', 'confirm'])
    assert.throws(() => store.change(d.id, gone.version, action, 'now'), { status: 409 })
  assert.throws(() => store.handoff(d.id, gone.version), { status: 409 })
  assert.throws(() => store.update(d.id, data('replacement'), gone.version), { status: 409 })
  const back = store.change(d.id, gone.version, 'restore')
  assert.equal(back.status, 'draft')
  assert.equal(back.purgeAt, undefined)
  for (const key of Object.keys(data())) assert.deepEqual(back[key], d[key])
  assert.equal(back.scheduledAt, null)
  assert.throws(() => store.purgeDraft(d.id, gone.version), { status: 409 })
  assert.equal(store.purgeExpired(Date.now() + 2 * days30), 0)
})
test('cleanup respects the exact 30-day boundary and pending, published and scheduled work', (t) => {
  const store = setup(t)
  const d = store.create(data())
  const gone = store.change(d.id, d.version, 'trash')
  for (const status of ['manual', 'scheduled', 'sending', 'posted', 'failed', 'uncertain']) {
    const row = store.create(data())
    store.run('UPDATE drafts SET status=? WHERE id=?', status, row.id)
    assert.throws(() => store.change(row.id, row.version, 'trash'), { status: 409 })
    assert.throws(() => store.purgeDraft(row.id, row.version), { status: 409 })
  }
  assert.equal(store.purgeExpired(Date.parse(gone.purgeAt) - 1), 0)
  assert.equal(store.purgeExpired(Date.parse(gone.purgeAt)), 1)
  assert.equal(store.purgeExpired(Date.parse(gone.purgeAt)), 0)
  assert.equal(store.drafts().length, 6)
  assert.throws(() => store.draft(d.id), { status: 404 })
})
test('purge removes events, unique attachments and chunks, retains shared images and prevents ID reuse', (t) => {
  const store = setup(t)
  const image = () => store.insertImage(Buffer.from('fixture'), 'image/png', 'private').id
  const shared = image(),
    unique = image()
  const other = store.create(data('Other', [shared]))
  const d = store.create(data('Delete', [shared, unique]))
  const video = store.run("INSERT INTO media(mime,alt) VALUES('video/mp4','')").lastInsertRowid
  store.run('INSERT INTO videoChunks VALUES(?,?,?)', video, 0, Buffer.from('fixture'))
  const clip = store.create(data('Clip', [video]))
  for (const item of [clip, d]) {
    const gone = store.change(item.id, item.version, 'trash')
    store.purgeDraft(item.id, gone.version)
    assert.equal(store.get('SELECT 1 FROM events WHERE draft=?', item.id), undefined)
  }
  assert.equal(store.get('SELECT 1 FROM videoChunks WHERE media=?', video), undefined)
  assert.throws(() => store.image(unique), { status: 404 })
  assert.throws(() => store.image(video), { status: 404 })
  assert.equal(store.image(shared).alt, 'private')
  assert.deepEqual(store.draft(other.id), other)
  assert.ok(image() > video)
  assert.ok(store.create(data()).id > clip.id)
})
test('agents cannot see discarded drafts or recreate a purged one by replaying its key', (t) => {
  const store = setup(t)
  const token = random()
  store.grant('Writer', [1], token)
  const agent = store.agent(token)
  const d = store.create(data(), agent, 'stable-key')
  const gone = store.change(d.id, d.version, 'trash')
  assert.deepEqual(store.drafts(agent), [])
  assert.throws(() => store.draft(d.id, agent), { status: 404 })
  assert.throws(() => store.create(data(), agent, 'stable-key'), { status: 409 })
  store.purgeDraft(d.id, gone.version)
  assert.throws(() => store.create(data(), agent, 'stable-key'), { status: 409 })
  assert.ok(store.create(data(), agent, 'new-key').id > d.id)
})
test('expired trash is removed at server startup with API delivery paused', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'postdesk-trash-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const options = { path: join(dir, 'db.sqlite'), live: true, key: Buffer.alloc(32, 1) }
  const first = new Store(options)
  first.addBrowser('Test', '@example')
  const d = first.create(data())
  const gone = first.change(d.id, d.version, 'trash')
  first.run(
    'UPDATE drafts SET updatedAt=? WHERE id=?',
    new Date(Date.now() - days30 - 5000).toISOString(),
    d.id,
  )
  assert.throws(() => first.change(d.id, gone.version, 'restore'), { status: 409 })
  first.db.close()
  const store = new Store(options)
  const { server } = createApp({ store, paused: true, origin: 'http://127.0.0.1:4000', env: {} })
  assert.equal(store.drafts().length, 0)
  server.close()
  store.db.close()
})
