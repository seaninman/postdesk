import { createHmac, randomUUID } from 'node:crypto'
import { check, digest } from './core.mjs'

const types = new Map([
  ['created', 'draft.created'],
  ['comment', 'comment.created'],
  ['resolved', 'comment.resolved'],
  ['reopened', 'comment.reopened'],
  ['revision_requested', 'revision.requested'],
  ['revision_proposed', 'revision.proposed'],
  ['posted', 'publication.succeeded'],
  ['manually confirmed on X', 'publication.confirmed'],
  ['failed', 'publication.failed'],
  ['uncertain', 'publication.uncertain'],
  ['missed', 'publication.missed'],
])
const topics = ['drafts', 'comments', 'publishing']
const delays = [60_000, 300_000, 1_800_000]
const capacity = 256

// Only a trusted operator can set the endpoint. No URL, path or query parameter
// comes from the request or event. The receiver must control its own public DNS.
function receiver(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\#]/.test(value)) return
  let url
  try {
    url = new URL(value)
  } catch {
    return
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return
  const host = url.hostname
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return
  if (/\.(localhost|local|internal|intranet|lan|home|arpa|onion|invalid)$/.test(host)) return
  return url
}

export function webhooks(store, env = {}, { send = fetch, now = Date.now } = {}) {
  const url = receiver(env.POSTDESK_WEBHOOK_URL)
  const secret = env.POSTDESK_WEBHOOK_SECRET
  const configured = Boolean(
    store.live && url && typeof secret === 'string' && /^[!-~]{32,256}$/.test(secret),
  )
  const target = configured ? digest(JSON.stringify([url.href, secret])) : ''
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS webhookQueue (
      id TEXT PRIMARY KEY, draft INTEGER REFERENCES drafts(id) ON DELETE CASCADE,
      payload TEXT NOT NULL, nextAt INTEGER NOT NULL, attempts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS webhookDue ON webhookQueue(nextAt);`)
  const read = () =>
    JSON.parse(store.get("SELECT value FROM config WHERE name='webhooks'")?.value || 'null')
  function save(state) {
    store.run("INSERT OR REPLACE INTO config(name,value) VALUES('webhooks',?)", JSON.stringify(state))
  }
  // Pending deliveries and owner confirmation belong to one exact URL and key.
  function reset(selected) {
    store.run('DELETE FROM webhookQueue')
    save({
      target,
      topics: selected,
      revision: randomUUID(),
      delivered: 0,
      failed: 0,
      dropped: 0,
      last: null,
    })
  }
  if (read()?.target !== target) store.tx(() => reset([]))

  function status() {
    const { revision, topics, delivered, failed, dropped, last } = read()
    return {
      configured,
      host: configured ? url.hostname : null,
      revision,
      topics,
      pending: store.get('SELECT count(*) AS n FROM webhookQueue').n,
      delivered,
      failed,
      dropped,
      last,
    }
  }
  function update(body) {
    return store.tx(() => {
      check(configured, 'Configure a valid webhook destination and signing secret first.', 409)
      check(
        body?.revision === read().revision,
        'Webhook configuration changed. Reload before confirming.',
        409,
      )
      check(
        body.confirm === true &&
          Object.keys(body).every((key) => ['topics', 'revision', 'confirm'].includes(key)),
        'Confirm this change to the configured destination.',
      )
      const selected = body.topics
      check(
        Array.isArray(selected) &&
          selected.length <= topics.length &&
          new Set(selected).size === selected.length &&
          selected.every((topic) => topics.includes(topic)),
        'Choose the webhook events to send.',
      )
      reset(selected)
      return status()
    })
  }

  function event(d, action, commentId) {
    const type = types.get(action)
    if (!configured || !type) return
    const topic = type.startsWith('publication.')
      ? 'publishing'
      : type === 'draft.created'
        ? 'drafts'
        : 'comments'
    try {
      const state = read()
      if (state.target !== target || !state.topics.includes(topic)) return
      if (store.get('SELECT count(*) AS n FROM webhookQueue').n >= capacity) {
        state.dropped++
        save(state)
        return
      }
      const id = randomUUID()
      const time = now()
      const payload = {
        id,
        type,
        created_at: new Date(time).toISOString(),
        draft_id: d.id,
        version: d.version,
        account_ids: d.targets.map((t) => t.accountId),
        ...(topic === 'comments' && Number.isSafeInteger(commentId) && { comment_id: commentId }),
      }
      store.run('INSERT INTO webhookQueue VALUES(?,?,?,?,0)', id, d.id, JSON.stringify(payload), time)
    } catch {
      // A notification failure must never cause a duplicate provider write.
      console.error('Could not queue a webhook.')
    }
  }

  function due() {
    return configured ? store.get('SELECT min(nextAt) AS time FROM webhookQueue').time : null
  }

  function settle(job, code, success, retry) {
    store.tx(() => {
      const remaining = delays[job.attempts - 1]
      const next = retry && remaining !== undefined
      // A disable, key rotation, purge or later lease invalidates this result.
      const change = next
        ? store.run(
            'UPDATE webhookQueue SET nextAt=? WHERE id=? AND attempts=?',
            now() + remaining,
            job.id,
            job.attempts,
          )
        : store.run('DELETE FROM webhookQueue WHERE id=? AND attempts=?', job.id, job.attempts)
      if (!change.changes) return
      const state = read()
      if (success) state.delivered++
      else if (!next) state.failed++
      state.last = {
        at: new Date(now()).toISOString(),
        result: success ? 'delivered' : next ? 'retrying' : 'failed',
        code,
      }
      save(state)
    })
  }

  async function deliver(job) {
    if (job.attempts > delays.length) return settle(job, null, false, false)
    // Count attempts before network I/O. An interrupted delivery can retry
    // after a minute but cannot keep the alarm alive indefinitely.
    if (
      !store.run(
        'UPDATE webhookQueue SET nextAt=?, attempts=attempts+1 WHERE id=? AND attempts=? AND nextAt<=?',
        now() + 60_000,
        job.id,
        job.attempts,
        now(),
      ).changes
    )
      return
    job.attempts++
    const timestamp = String(Math.floor(now() / 1000))
    const signature = createHmac('sha256', secret)
      .update(timestamp + '.' + job.payload)
      .digest('hex')
    let code = null
    try {
      const res = await send(url.href, {
        method: 'POST',
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'application/json',
          'X-Postdesk-Timestamp': timestamp,
          'X-Postdesk-Signature': 'sha256=' + signature,
        },
        body: job.payload,
      })
      code = res.status
      res.body?.cancel().catch(() => {})
    } catch {
      // Never log a destination, signed request, network error or response.
    }
    settle(
      job,
      code,
      code >= 200 && code < 300,
      code === null || code >= 500 || [408, 425, 429].includes(code),
    )
  }
  let busy = false
  async function tick() {
    if (!configured || busy) return
    busy = true
    try {
      const state = read()
      if (state.target !== target || !state.topics.length) return
      const jobs = store.all(
        'SELECT id,payload,attempts FROM webhookQueue WHERE nextAt<=? ORDER BY nextAt,rowid LIMIT 4',
        now(),
      )
      await Promise.allSettled(jobs.map(deliver))
    } finally {
      busy = false
    }
  }
  return { status, update, event, due, tick }
}
