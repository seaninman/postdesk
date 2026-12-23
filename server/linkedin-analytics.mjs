import { suggestions } from './analytics.mjs'
import { Buffer } from 'node:buffer'
import { DateTime } from 'luxon'
import { check, digest, random, seal, unseal } from './core.mjs'
import { linkedInReport } from './linkedin-metrics.mjs'

const day = 86400000
const tag = 'linkedin-analytics'
export function linkedInAnalytics(store, client, origin, flows) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS linkedInInsights(
    account INTEGER PRIMARY KEY, revision TEXT, grantData BLOB, expires INTEGER,
    nextAt INTEGER, error TEXT, snapshot BLOB, savedAt INTEGER, attempts TEXT DEFAULT '[]'
  )`)
  const callback = origin + '/oauth/linkedin-analytics/callback'
  const get = (id) => store.get('SELECT * FROM linkedInInsights WHERE account=?', id)
  const profile = (id) => {
    check(store.live && Number.isSafeInteger(id), 'Choose a connected LinkedIn member.')
    const a = store.account(id)
    check(
      a.platform === 'linkedin' && !a.page && a.method === 'api',
      'Choose a connected LinkedIn member.',
    )
    return a
  }
  const tomorrow = () =>
    DateTime.now().setZone(store.zone).plus({ days: 1 }).startOf('day').set({ hour: 6 }).toMillis()
  const attempts = (row) => JSON.parse(row?.attempts || '[]').filter((at) => at > Date.now() - day)
  function report(id, days) {
    profile(id)
    const row = get(id)
    const connected = Boolean(row?.grantData)
    const cached = row?.savedAt > Date.now() - day
    const snapshot = cached ? unseal(store.key, row.snapshot, tag + ':data:' + id) : null
    const result = linkedInReport(snapshot, days)
    if (result) result.suggestedTimes = suggestions(result.posts)
    return {
      accountId: id,
      callback,
      connected,
      expires: row?.expires ?? null,
      nextAt: row?.nextAt ?? null,
      lastAt: cached ? row.savedAt : null,
      error: row?.error ?? null,
      remaining: 2 - attempts(row).length,
      report: result,
    }
  }
  function start({ accountId, clientId, clientSecret, confirm }, session) {
    profile(accountId)
    check(client && confirm === true, 'Confirm which member you will authorize.')
    check(
      [clientId, clientSecret].every((s) => typeof s === 'string' && /^[!-~]{1,2048}$/.test(s)),
      'Enter the analytics app credentials.',
    )
    const state = random(),
      key = digest(state)
    const flow = {
      session,
      accountId,
      platform: tag,
      until: Date.now() + 600000,
      revision: get(accountId)?.revision,
      app: seal(store.key, { clientId, clientSecret }, tag + ':flow:' + key).toString('base64'),
    }
    for (const [k, f] of flows) if (f.platform === tag && f.accountId === accountId) flows.delete(k)
    flows.set(key, flow)
    return { link: client.authorize({ clientId, redirectUri: callback, state }) }
  }
  async function finish(url, session, recheck) {
    const key = digest(url.searchParams.get('state') || '')
    const flow = flows.get(key)
    check(
      flow?.platform === tag && flow.session === session && flow.until > Date.now(),
      'Analytics connection expired. Start again.',
      403,
    )
    flows.delete(key)
    const id = flow.accountId
    profile(id)
    const code = url.searchParams.get('code')
    if (!code) return false
    const app = unseal(store.key, Buffer.from(flow.app, 'base64'), tag + ':flow:' + key)
    let grant
    try {
      grant = await client.exchange({ ...app, redirectUri: callback, code })
    } catch {
      return false
    }
    recheck()
    check(get(id)?.revision === flow.revision, 'Settings changed. Start again.', 409)
    store.run(
      `INSERT INTO linkedInInsights(account,revision,grantData,expires) VALUES(?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET revision=excluded.revision,grantData=excluded.grantData,
      expires=excluded.expires,nextAt=NULL,error=NULL,snapshot=NULL,savedAt=NULL`,
      id,
      random(),
      seal(store.key, grant, tag + ':grant:' + id),
      grant.expiresAt,
    )
    return id
  }
  function recent(id, at) {
    const end = DateTime.fromMillis(at, { zone: 'utc' }).startOf('day').toISO()
    const start = new Date(Date.parse(end) - 90 * day).toISOString()
    return store
      .all(
        `SELECT json_extract(r.value,'$.id') AS id, json_extract(r.value,'$.at') AS createdAt,
      json_extract(t.value,'$.posts[0].text') AS text
      FROM drafts d, json_each(d.receipts) r, json_each(d.data,'$.targets') t
      WHERE d.status='posted' AND json_extract(r.value,'$.accountId')=?
      AND json_extract(t.value,'$.accountId')=? AND json_extract(r.value,'$.at')>=?
      AND json_extract(r.value,'$.at')<? ORDER BY json_extract(r.value,'$.at') DESC LIMIT 6`,
        id,
        id,
        start,
        end,
      )
      .map((p) => ({
        ...p,
        accountId: id,
        day: p.createdAt.slice(0, 10),
        weekday: DateTime.fromISO(p.createdAt, { zone: store.zone }).weekday,
        time: DateTime.fromISO(p.createdAt, { zone: store.zone }).toFormat('HH:00'),
        text: p.text.slice(0, 240),
        url: 'https://www.linkedin.com/feed/update/' + p.id + '/',
      }))
  }
  const running = new Set()
  async function refresh(id, recheck = () => {}) {
    const row = get(id)
    check(row?.grantData && row.expires > Date.now(), 'Reconnect LinkedIn analytics.', 409)
    check(!running.has(id), 'Already refreshing LinkedIn.', 409)
    const at = Date.now(),
      used = attempts(row)
    if (used.length >= 2) {
      if (row.nextAt && row.nextAt <= at)
        store.run('UPDATE linkedInInsights SET nextAt=? WHERE account=?', used[0] + day + 1000, id)
      check(false, 'Two refreshes already started in the past 24 hours.', 429)
    }
    const grant = unseal(store.key, row.grantData, tag + ':grant:' + id)
    const active = () => {
      recheck()
      check(get(id)?.revision === row.revision, 'LinkedIn analytics settings changed.', 409)
    }
    store.run(
      'UPDATE linkedInInsights SET attempts=?,nextAt=?,error=? WHERE account=?',
      JSON.stringify([...used, at]),
      row.nextAt ? tomorrow() : null,
      'Refresh incomplete. Previous data may be shown.',
      id,
    )
    running.add(id)
    try {
      const data = await client.load({ ...grant, at, posts: recent(id, at), active })
      active()
      store.run(
        'UPDATE linkedInInsights SET snapshot=?,savedAt=?,error=NULL WHERE account=?',
        seal(store.key, data, tag + ':data:' + id),
        at,
        id,
      )
    } catch (e) {
      const denied = [401, 403].includes(e.providerStatus)
      const message = denied
        ? 'Reconnect with both LinkedIn analytics permissions.'
        : e.providerStatus === 429
          ? 'LinkedIn rate limit reached. Try later.'
          : 'LinkedIn refresh failed. Check your app access and try later.'
      store.run(
        'UPDATE linkedInInsights SET error=?,nextAt=CASE WHEN ? THEN NULL ELSE nextAt END WHERE account=? AND revision=?',
        message,
        denied ? 1 : 0,
        id,
        row.revision,
      )
      if (e.status === 401 || e.status === 409) throw e
      check(false, message)
    } finally {
      running.delete(id)
    }
  }
  async function update(body, session, recheck) {
    const { accountId: id, action } = body
    profile(id)
    if (action === 'connect') return start(body, session)
    const row = get(id)
    check(row?.grantData, 'Connect LinkedIn analytics first.')
    if (action === 'disconnect') {
      check(body.confirm === true, 'Confirm disconnect.')
      store.run(
        'UPDATE linkedInInsights SET revision=?,grantData=NULL,expires=NULL,nextAt=NULL,error=NULL,snapshot=NULL,savedAt=NULL WHERE account=?',
        random(),
        id,
      )
    } else if (action === 'schedule') {
      check(
        typeof body.daily === 'boolean' && (!body.daily || row.expires > Date.now()),
        'Reconnect LinkedIn analytics first.',
      )
      store.run(
        'UPDATE linkedInInsights SET nextAt=?,revision=? WHERE account=?',
        body.daily ? tomorrow() : null,
        random(),
        id,
      )
    } else {
      check(action === 'refresh', 'Choose an analytics action.')
      await refresh(id, recheck)
    }
    return { ok: true }
  }
  function due() {
    return store.get(`SELECT min(at) AS at FROM (
      SELECT min(nextAt) AS at FROM linkedInInsights UNION ALL SELECT min(savedAt)+86400000 FROM linkedInInsights
      UNION ALL SELECT min(expires) FROM linkedInInsights)`).at
  }
  async function tick() {
    const now = Date.now(),
      deadline = due()
    if (!deadline || deadline > now) return
    store.run('UPDATE linkedInInsights SET snapshot=NULL,savedAt=NULL WHERE savedAt<=?', now - day)
    store.run(
      "UPDATE linkedInInsights SET grantData=NULL,expires=NULL,revision=?,nextAt=NULL,error='Authorization expired. Reconnect LinkedIn analytics.' WHERE expires<=?",
      random(),
      now,
    )
    const next = store.get(
      'SELECT account FROM linkedInInsights WHERE nextAt<=? ORDER BY nextAt LIMIT 1',
      now,
    )
    if (next) await refresh(next.account)
  }
  function suggestedTimes() {
    return Object.fromEntries(
      store
        .all('SELECT account FROM linkedInInsights WHERE savedAt>?', Date.now() - day)
        .map(({ account }) => [account, report(account, 30).report?.suggestedTimes ?? []]),
    )
  }
  return { report, update, finish, due, tick, suggestedTimes }
}
