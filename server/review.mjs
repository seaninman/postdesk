import { z } from 'zod'
import { check, seal, unseal } from './core.mjs'

export const reviewTables = `
CREATE TABLE IF NOT EXISTS draftVersions(draft INTEGER,version INTEGER,at TEXT,actor TEXT,data BLOB,media TEXT,PRIMARY KEY(draft,version));
CREATE TABLE IF NOT EXISTS draftComments(id INTEGER PRIMARY KEY,draft INTEGER,parent INTEGER,version INTEGER,actor TEXT,agent INTEGER,at TEXT,body BLOB,resolved INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS reviewDraft ON draftComments(draft,id);`

const key = (id, v) => 'revision:' + id + ':' + v
const content = ({ title, tags, targets }) => ({ title, tags, targets })
export function saveVersion(store, d, next) {
  const old = content(d)
  if (JSON.stringify(old) === JSON.stringify(content(next))) return
  const media = [...new Set(d.targets.flatMap((t) => t.posts.flatMap((p) => p.mediaIds)))]
  const actor =
    store.get(
      "SELECT actor FROM events WHERE draft=? AND action IN ('created','edited') ORDER BY id DESC LIMIT 1",
      d.id,
    )?.actor || d.author
  store.run(
    'INSERT INTO draftVersions VALUES (?,?,?,?,?,?)',
    d.id,
    d.version,
    d.updatedAt,
    actor,
    seal(store.key, old, key(d.id, d.version)),
    JSON.stringify(media),
  )
  store.run(
    'DELETE FROM draftVersions WHERE draft=? AND version NOT IN (SELECT version FROM draftVersions WHERE draft=? ORDER BY version DESC LIMIT 20)',
    d.id,
    d.id,
  )
}
export function eraseReview(store, id) {
  const ids = store
    .all('SELECT DISTINCT m.value AS id FROM draftVersions v,json_each(v.media) m WHERE draft=?', id)
    .map((m) => m.id)
  store.run('DELETE FROM draftVersions WHERE draft=?', id)
  store.run('DELETE FROM draftSuggestions WHERE draft=?', id)
  store.run('DELETE FROM draftComments WHERE draft=?', id)
  return ids
}

function revision(store, id, v) {
  const row = store.get('SELECT data FROM draftVersions WHERE draft=? AND version=?', id, v)
  check(row, 'Revision no longer available', 404)
  return unseal(store.key, row.data, key(id, v))
}
function comments(store, id) {
  return store
    .all('SELECT * FROM draftComments WHERE draft=? ORDER BY id', id)
    .map(({ id: cid, body, parent, version, actor, at, agent, resolved }) => ({
      id: cid,
      parent_id: parent,
      version,
      actor,
      from_agent: agent !== null,
      at,
      resolved: !!resolved,
      text: unseal(store.key, body, 'comment:' + id + ':' + cid),
    }))
}
const n = z.number().int().positive()
const add = z.strictObject({
  version: n,
  text: z.string().trim().min(1).max(2000),
  parent_id: n.optional(),
})
const resolve = z.strictObject({ version: n, comment_id: n, resolved: z.boolean() })
const restore = z.strictObject({ version: n, restore: n })
export function review(store, id, method, body, agent, preview) {
  check(Number.isSafeInteger(id) && id > 0, 'Choose a draft')
  const d = store.draft(id, agent)
  check(d.status !== 'trashed', 'Restore the draft first', 409)
  if (method === 'GET') {
    if (agent) return { version: d.version, comments: comments(store, id) }
    if (preview) return revision(store, id, Number(preview))
    return {
      version: d.version,
      comments: comments(store, id),
      revisions: store.all(
        'SELECT version,at,actor FROM draftVersions WHERE draft=? ORDER BY version DESC',
        id,
      ),
    }
  }
  check(method === 'POST', 'Use GET or POST', 405)
  store.current(id, body?.version, ['draft'], agent)
  if (!agent && restore.safeParse(body).success) {
    const saved = revision(store, id, body.restore)
    return store.update(id, { ...saved, planAt: d.planAt }, d.version)
  }
  if (!agent && resolve.safeParse(body).success) {
    check(
      store.run(
        'UPDATE draftComments SET resolved=? WHERE id=? AND draft=? AND parent IS NULL',
        Number(body.resolved),
        body.comment_id,
        id,
      ).changes,
      'Comment unavailable',
      404,
    )
    store.webhooks?.event(d, body.resolved ? 'resolved' : 'reopened', body.comment_id)
  } else {
    const result = add.safeParse(body)
    check(
      result.success,
      'Enter a comment of up to 2,000 characters. Only the owner can resolve or restore.',
    )
    const { parent_id: parent, text } = result.data
    if (parent)
      check(
        store.get(
          'SELECT 1 FROM draftComments WHERE id=? AND draft=? AND parent IS NULL AND resolved=0',
          parent,
          id,
        ),
        'Select an open conversation',
        409,
      )
    check(
      store.get('SELECT COUNT(*) AS total FROM draftComments WHERE draft=?', id).total < 200,
      'This draft reached the 200 comment limit.',
    )
    const cid = store.get('SELECT coalesce(max(id),0)+1 AS id FROM draftComments').id
    store.run(
      'INSERT INTO draftComments(id,draft,parent,version,actor,agent,at,body) VALUES(?,?,?,?,?,?,?,?)',
      cid,
      id,
      parent ?? null,
      d.version,
      agent?.name || 'Owner',
      agent?.id ?? null,
      new Date().toISOString(),
      seal(store.key, text, 'comment:' + id + ':' + cid),
    )
    store.webhooks?.event(d, 'comment', cid)
  }
  return { version: d.version, comments: comments(store, id) }
}
