import { check } from './core.mjs'

const day = 86400000

export function permissions(store, id) {
  return Object.fromEntries(
    store.all('SELECT account,cap FROM agentPublishing WHERE agent=?', id).map((r) => [r.account, r.cap]),
  )
}

// Only undo the version this agent queued. An owner may have cancelled,
// edited and scheduled the same draft independently in the meantime.
export function stopPublishing(store, id, accountId) {
  const pending = store.all(
    `SELECT d.id,d.version FROM agentPosts p JOIN drafts d ON d.id=p.draft
     WHERE p.agent=? AND (? IS NULL OR p.account=?) AND d.version=p.version AND d.status='scheduled'`,
    id,
    accountId,
    accountId,
  )
  for (const row of pending) {
    store.run(
      "UPDATE drafts SET status='draft',version=version+1,scheduledAt=NULL,updatedAt=? WHERE id=?",
      new Date().toISOString(),
      row.id,
    )
    store.event(store.draft(row.id), 'auto-publish cancelled')
  }
  store.run(
    'DELETE FROM agentPublishing WHERE agent=? AND (? IS NULL OR account=?)',
    id,
    accountId,
    accountId,
  )
  return pending.length
}

export function setPublishing(store, { id, accountId, cap, confirm }) {
  return store.tx(() => {
    const agent = store.agents().find((a) => a.id === id)
    check(agent?.accountIds.includes(accountId), 'Account outside agent scope', 403)
    const account = store.account(accountId)
    check(account.platform === 'x' && account.method === 'api', 'Connect an X API account first.', 403)
    if (cap === 0) return { cancelled: stopPublishing(store, id, accountId) }
    check(
      Number.isInteger(cap) && cap >= 1 && cap <= 25 && confirm === true,
      'Confirm automatic publication and a limit of 1 to 25 posts per 24 hours.',
    )
    check(!agent.autoPublish[accountId], 'Already enabled. Refresh your settings.', 409)
    store.run('INSERT INTO agentPublishing(agent,account,cap) VALUES(?,?,?)', id, accountId, cap)
    return { cap }
  })
}

export function submitPost(store, data, agent, key) {
  const [target] = data.targets
  check(
    data.targets.length === 1 &&
      target.posts.length === 1 &&
      !target.replyTo &&
      !target.quoteId &&
      !target.article &&
      !target.poll &&
      !target.replySettings &&
      target.finisher === undefined &&
      target.posts[0].mediaIds.length <= 4 &&
      !data.planAt,
    'Auto-publish accepts one original X post for immediate delivery. Submit other content as a draft.',
  )
  check(key, 'Provide a unique Idempotency-Key for each post.')
  const account = store.account(target.accountId)
  return store.tx(() => {
    const cap = store.get(
      `SELECT p.cap FROM agentPublishing p JOIN agents a ON a.id=p.agent
      WHERE p.agent=? AND p.account=? AND a.revoked=0`,
      agent.id,
      account.id,
    )?.cap
    check(
      cap && account.platform === 'x' && account.method === 'api',
      'Auto-publish unavailable for this account.',
      403,
    )
    const draft = store.create(data, agent, key, true)
    // A replay can read the latest status but must never schedule a second send.
    if (store.get('SELECT 1 FROM agentPosts WHERE draft=?', draft.id)) return draft
    const now = Date.now()
    const { total } = store.get(
      'SELECT count(*) AS total FROM agentPosts WHERE agent=? AND account=? AND accepted>?',
      agent.id,
      account.id,
      now - day,
    )
    check(total < cap, 'Auto-publish limit reached for this account in the last 24 hours.', 429)
    const queued = store.change(draft.id, draft.version, 'approve', 'now', agent)
    store.run(
      'INSERT INTO agentPosts(draft,version,agent,account,accepted) VALUES(?,?,?,?,?)',
      draft.id,
      queued.version,
      agent.id,
      account.id,
      now,
    )
    return queued
  })
}
