import { DateTime } from 'luxon'
import twitter from 'twitter-text'
import { check, digest } from './core.mjs'

// USD thousandths. Store the estimated cost at the time of each operation.
// https://docs.x.com/x-api/getting-started/pricing
const rates = {
  post: 15,
  reply: 15,
  link: 200,
  replyLink: 200,
  user: 10,
  read: 5,
  metadata: 5,
  upload: null,
  articleDraft: null,
  article: null,
}
export function publicationType(text, reply) {
  const link = twitter.extractUrls(text).length > 0
  return reply ? (link ? 'replyLink' : 'reply') : link ? 'link' : 'post'
}

export function usageMeter(store) {
  store.db.exec(`
 CREATE TABLE IF NOT EXISTS xUsage(day TEXT,remote TEXT,activity TEXT,units INTEGER,cost INTEGER,PRIMARY KEY(day,remote,activity));
 CREATE TABLE IF NOT EXISTS xReads(day TEXT,resource TEXT,PRIMARY KEY(day,resource));`)
  let incomplete = false
  if (!store.get("SELECT 1 FROM config WHERE name='x-usage'")) {
    store.run(
      "INSERT INTO config(name,value) VALUES('x-usage',?)",
      JSON.stringify({
        revision: 0,
        thresholds: [25000, 10000, 5000],
        balance: null,
        spent: 0,
        started: new Date().toISOString(),
      }),
    )
  }
  function summary() {
    const row = store.get("SELECT value FROM config WHERE name='x-usage'")
    const data = JSON.parse(row.value)
    return { ...data, incomplete: data.incomplete || incomplete }
  }
  function save(data) {
    store.run(
      "INSERT OR REPLACE INTO config(name,value) VALUES('x-usage',?)",
      JSON.stringify({ ...data, revision: data.revision + 1 }),
    )
  }
  // A metering failure must never turn a successful publication into a failed job.
  function record(remote, activity, resource) {
    if (!store.live) return
    try {
      const now = DateTime.utc(),
        day = now.setZone(store.zone).toISODate()
      const rate = rates[activity]

      store.tx(() => {
        let cost = rate ?? 0
        if (resource) {
          const utc = now.toISODate()
          store.run('DELETE FROM xReads WHERE day<?', utc)
          if (
            !store.run('INSERT OR IGNORE INTO xReads VALUES(?,?)', utc, digest(activity + ':' + resource))
              .changes
          )
            cost = 0
        }
        store.run(
          `INSERT INTO xUsage VALUES(?,?,?,1,?)
 ON CONFLICT(day,remote,activity) DO UPDATE SET units=units+1,cost=cost+excluded.cost`,
          day,
          remote,
          activity,
          cost,
        )
        const data = summary()
        save({ ...data, spent: data.spent + cost })
      })
    } catch {
      incomplete = true
    }
  }
  const hour = 3600000
  const due = () => summary().sync?.nextAt
  let syncing = false
  // Reserve the lookup before any external I/O. An interrupted alarm must
  // never automatically repeat a potentially billable request.
  async function refresh(providers, body, recheck) {
    const current = summary()
    const scheduled = body === undefined
    const now = Date.now()
    if (scheduled && (!current.sync?.nextAt || current.sync.nextAt > now || syncing)) return
    check(store.live && typeof providers.credits === 'function', 'Connect an X API account first.')
    if (!scheduled) {
      check(body.confirm === true && typeof body.hourly === 'boolean', 'Confirm the X balance request.')
      check(
        body.revision === current.revision,
        'Usage changed. Review the latest balance and try again.',
        409,
      )
    }
    check(
      !syncing && !(current.sync?.lastAttempt > now - 60000),
      'Wait a minute between balance checks.',
      429,
    )
    const accountId = scheduled ? current.sync.accountId : body.accountId
    check(Number.isSafeInteger(accountId), 'Select a connected X profile.')
    const account = store.get(
      "SELECT * FROM accounts WHERE id=? AND platform='x' AND method='api'",
      accountId,
    )
    if (!scheduled) check(account, 'Select a connected X profile.')
    const sync = {
      accountId,
      lastAttempt: now,
      nextAt: null,
      error: 'Balance check interrupted. Refresh to resume.',
    }
    save({ ...current, sync })
    syncing = true
    try {
      check(account, 'Reconnect the X profile.')
      const tokens = await store.tokensFor(account, providers)
      recheck?.()
      const credits = await providers.credits(tokens)
      const latest = summary()
      if (latest.revision !== current.revision + 1) {
        // Never reset usage if a publication or manual edit raced the lookup.
        if (latest.sync?.lastAttempt === now && latest.sync.error)
          save({
            ...latest,
            sync: { ...sync, error: 'Activity changed during the check. Refresh again.' },
          })
        return summary()
      }
      const balance = { ...credits, source: 'x', at: new Date().toISOString() }
      incomplete = false
      save({
        ...latest,
        balance,
        spent: 0,
        incomplete: false,
        sync: { ...sync, error: null, nextAt: scheduled || body.hourly ? Date.now() + hour : null },
      })
    } catch (err) {
      const latest = summary()
      if (latest.sync?.lastAttempt === now && latest.sync.error) {
        const code = Number.isInteger(err.providerStatus) ? err.providerStatus : null
        const error = code
          ? 'X declined the balance check (HTTP ' + code + ').'
          : 'Could not refresh X credits. Check the connection.'
        save({ ...latest, sync: { ...sync, error } })
      }
    } finally {
      syncing = false
    }
    return summary()
  }
  function update(body) {
    const data = summary()
    check(data.revision === body.revision, 'Usage changed. Review the latest balance and try again.', 409)
    const valid = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100000000
    if (body.action === 'stop') {
      check(data.sync?.nextAt || syncing, 'Hourly refresh is already off.')
      data.sync = { lastAttempt: data.sync.lastAttempt, accountId: data.sync.accountId, nextAt: null }
    } else if (body.action === 'balance') {
      if (data.sync)
        data.sync = { lastAttempt: data.sync.lastAttempt, accountId: data.sync.accountId, nextAt: null }
      const { paid, free } = body
      check(valid(paid) && valid(free), 'Enter paid and free credits in USD.')
      data.balance = { paid, free, at: new Date().toISOString() }
      data.spent = 0
      data.incomplete = false
    } else {
      const t = body.thresholds
      check(
        body.action === 'alerts' &&
          Array.isArray(t) &&
          t.length === 3 &&
          t.every(valid) &&
          t[0] > t[1] &&
          t[1] > t[2],
        'Enter three descending alert levels.',
      )
      data.thresholds = t
    }
    save(data)
    if (body.action === 'balance') incomplete = false
    return summary()
  }
  function history() {
    const today = DateTime.now().setZone(store.zone)
    const rows = store.all(
      `SELECT u.day, COALESCE(a.id,0) AS account, u.activity, u.units, u.cost
 FROM xUsage u LEFT JOIN accounts a ON a.platform='x' AND a.remote=u.remote
 WHERE u.day>=? AND u.day<=? ORDER BY u.day`,
      today.minus({ days: 29 }).toISODate(),
      today.toISODate(),
    )
    return { rows, today: today.toISODate(), revision: summary().revision }
  }
  return { record, summary, history, update, refresh, due }
}
