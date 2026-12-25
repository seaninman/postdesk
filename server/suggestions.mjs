import { z } from 'zod'
import { check, seal, unseal } from './core.mjs'

// One outstanding review per draft. A new request always gets a new identifier,
// even after cancellation, so an old suggestion cannot answer a later request.
export const suggestionTables = `
CREATE TABLE IF NOT EXISTS draftSuggestions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, draft INTEGER NOT NULL UNIQUE, version INTEGER NOT NULL,
  comment INTEGER NOT NULL, proposal BLOB
);
CREATE TRIGGER IF NOT EXISTS expireSuggestion AFTER UPDATE OF version,status ON drafts
WHEN NEW.status!='draft' OR NEW.version!=OLD.version BEGIN
  DELETE FROM draftSuggestions WHERE draft=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS resolveSuggestion AFTER UPDATE OF resolved ON draftComments
WHEN NEW.resolved=1 BEGIN
  DELETE FROM draftSuggestions WHERE draft=NEW.draft AND comment=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS revokeSuggestion AFTER UPDATE OF revoked,accountIds ON agents BEGIN
  DELETE FROM draftSuggestions WHERE draft IN (
    SELECT id FROM drafts d WHERE agent=NEW.id AND (NEW.revoked=1 OR EXISTS (
      SELECT 1 FROM json_each(d.data, '$.targets') t
      WHERE json_extract(t.value,'$.accountId') NOT IN (SELECT value FROM json_each(NEW.accountIds))
    ))
  );
END;`

const id = z.number().int().positive()
export const proposalSchema = z.strictObject({
  version: id,
  request_id: id,
  edits: z
    .array(
      z.strictObject({
        account_id: id,
        post_index: z.number().int().min(0).max(24),
        text: z
          .string()
          .max(100000)
          .refine((s) => !!s.trim()),
      }),
    )
    .min(1)
    .max(26),
  note: z.string().trim().min(1).max(1000).optional(),
})
const ownerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('request'), version: id, comment_id: id }),
  z.strictObject({ action: z.enum(['cancel', 'reject', 'accept']), version: id, request_id: id }),
])

function formatRequest(store, row) {
  return {
    draft_id: row.draft,
    version: row.version,
    request_id: row.id,
    comment_id: row.comment,
    feedback: unseal(store.key, row.body, 'comment:' + row.draft + ':' + row.comment),
  }
}
const fields = `SELECT s.id,s.draft,s.version,s.comment,c.body
  FROM draftSuggestions s JOIN draftComments c ON c.id=s.comment AND c.draft=s.draft`
export function listRequests(store, entries, agent) {
  check(agent?.id, 'Agent authentication required.', 401)
  const allowed = new Map(
    entries
      .filter(
        (d) =>
          d.agentId === agent.id &&
          d.status === 'draft' &&
          d.targets.every((t) => agent.accountIds.includes(t.accountId)),
      )
      .map((d) => [d.id, d.version]),
  )
  const results = store
    .all(
      fields +
        `
    JOIN drafts d ON s.draft=d.id
    WHERE d.agent=? AND s.proposal IS NULL AND c.resolved=0 ORDER BY s.id`,
      agent.id,
    )
    .filter((row) => allowed.get(row.draft) === row.version)
    .map((row) => formatRequest(store, row))
  return { results }
}
const key = (draft, request) => 'proposal:' + draft.id + ':' + draft.version + ':' + request
const available = (store, d) =>
  store
    .agents()
    .some((a) => a.id === d.agentId && d.targets.every((t) => a.accountIds.includes(t.accountId)))

function snapshot(store, d) {
  const row = store.get(fields + ' WHERE s.draft=? AND s.version=? AND c.resolved=0', d.id, d.version)
  if (!row) return { version: d.version, request: null }
  const bytes = store.get('SELECT proposal FROM draftSuggestions WHERE id=?', row.id).proposal
  return {
    version: d.version,
    request: {
      ...formatRequest(store, row),
      proposal: bytes ? unseal(store.key, bytes, key(d, row.id)) : null,
    },
  }
}
function revised(store, d, edits) {
  // A proposal changes only existing post bodies. Destinations, disclosures,
  // reply targets, planned times, attachments and all other settings stay put.
  const { title, tags, planAt } = d
  const targets = d.targets.map((t) => ({ ...t, posts: t.posts.map((p) => ({ ...p })) }))
  const seen = new Set()
  for (const edit of edits) {
    const target = targets.find((t) => t.accountId === edit.account_id)
    const post = target?.posts[edit.post_index]
    check(post && !seen.has(post), 'Choose each existing post once.')
    check(edit.text !== post.text, 'Only include changed posts.')
    seen.add(post)
    post.text = edit.text
  }
  return store.validate({ title, tags, planAt, targets })
}

export function suggestions(store, draftId, method, body, agent) {
  check(Number.isSafeInteger(draftId) && draftId > 0, 'Choose a draft.')
  const d = store.draft(draftId, agent)
  check(d.status === 'draft', 'Only unapproved drafts can receive revision requests.', 409)
  check(d.agentId && available(store, d), 'This draft has no active writer for every destination.', 409)
  if (method === 'GET') return snapshot(store, d)
  check(method === 'POST', 'Use GET or POST.', 405)
  const result = (agent ? proposalSchema : ownerSchema).safeParse(body)
  check(result.success, 'Check the revision request, version and proposed edits.')
  const input = result.data
  return store.tx(() => {
    store.current(draftId, input.version, ['draft'], agent)
    const { request } = snapshot(store, d)
    if (!agent && input.action === 'request') {
      check(!request, 'Finish the current request first.', 409)
      check(
        store.get(
          'SELECT 1 FROM draftComments WHERE draft=? AND id=? AND agent IS NULL AND parent IS NULL AND resolved=0',
          d.id,
          input.comment_id,
        ),
        'Select an open owner comment.',
        409,
      )
      store.run(
        'INSERT INTO draftSuggestions(draft,version,comment) VALUES (?,?,?)',
        d.id,
        d.version,
        input.comment_id,
      )
      store.event(d, 'requested revision')
      store.webhooks?.event(d, 'revision_requested', input.comment_id)
    } else {
      check(request && request.request_id === input.request_id, 'Request changed. Refresh comments.', 409)
      const cid = request.comment_id
      if (agent) {
        check(!request.proposal, 'Revision already submitted. Wait for owner review.', 409)
        revised(store, d, input.edits)
        store.run(
          'UPDATE draftSuggestions SET proposal=? WHERE id=?',
          seal(store.key, input, key(d, input.request_id)),
          input.request_id,
        )
        store.event(d, 'suggested revision', agent.name)
        store.webhooks?.event(d, 'revision_proposed', cid)
      } else {
        check(
          Boolean(request.proposal) === (input.action !== 'cancel'),
          'Suggestion changed. Refresh comments.',
          409,
        )
        if (input.action === 'accept') {
          const next = store.update(d.id, revised(store, d, request.proposal.edits), d.version)
          store.run('UPDATE draftComments SET resolved=1 WHERE id=? AND draft=?', cid, d.id)
          store.event(next, 'accepted revision')
          store.webhooks?.event(next, 'resolved', cid)
          return { version: next.version, request: null }
        }
        store.run('DELETE FROM draftSuggestions WHERE id=?', input.request_id)
        store.event(d, input.action === 'cancel' ? 'cancelled revision request' : 'rejected revision')
      }
    }
    return snapshot(store, d)
  })
}
