import { DateTime } from 'luxon'
import { check, seal, unseal } from './core.mjs'

// Standard read prices in thousandths of a US dollar. Do not assume X will
// discount owned resources or deduplicate reads when enforcing this budget.
const costFor = (limit) => 10 + 5 * limit
const validId = (value) => typeof value === 'string' && /^\d{1,22}$/.test(value)
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null)
const pct = (n, d) => (n != null && d > 0 ? (n * 100) / d : null)
const fields = [
  'impressions',
  'likes',
  'replies',
  'reposts',
  'quotes',
  'bookmarks',
  'profileVisits',
  'urlClicks',
  'engagements',
]
function metrics(post) {
  const pub = post.public_metrics,
    priv = post.non_public_metrics
  const data = {
    impressions: count(pub?.impression_count) ?? count(priv?.impression_count),
    likes: count(pub?.like_count),
    reposts: count(pub?.retweet_count),
    replies: count(pub?.reply_count),
    quotes: count(pub?.quote_count),
    bookmarks: count(pub?.bookmark_count),
    profileVisits: count(priv?.user_profile_clicks),
    urlClicks: count(priv?.url_link_clicks),
  }
  const actions = [data.likes, data.reposts, data.replies, data.profileVisits, data.urlClicks]
  data.partial = actions.includes(null)
  data.engagements = actions.every((n) => n === null) ? null : actions.reduce((n, v) => n + (v ?? 0), 0)
  data.engagementRate = pct(data.engagements, data.impressions)
  return data
}
function aggregate(posts, followers = null, followerGrowth = null) {
  const data = { posts: posts.length, followers, followerGrowth, partial: posts.some((p) => p.partial) }
  for (const key of fields) {
    // Don't present totals from partial coverage as complete, or use
    // impressions from one post as the denominator for another's clicks.
    data[key] =
      posts.length && posts.every((p) => p[key] != null)
        ? posts.reduce((sum, p) => sum + p[key], 0)
        : null
  }
  data.engagementRate = pct(data.engagements, data.impressions)
  data.conversionRate = pct(followerGrowth, data.profileVisits)
  return data
}
export function suggestions(posts) {
  const groups = new Map()
  for (const p of posts) {
    if (p.engagementRate == null) continue
    const key = p.weekday + '/' + p.time
    if (!groups.has(key))
      groups.set(key, { weekday: p.weekday, time: p.time, posts: 0, engagements: 0, impressions: 0 })
    const group = groups.get(key)
    group.posts++
    group.engagements += p.engagements
    group.impressions += p.impressions
  }
  return [...groups.values()]
    .filter((g) => g.posts >= 2 && g.engagements > 0)
    .map(({ weekday, time, posts, engagements, impressions }) => ({
      weekday,
      time,
      posts,
      engagementRate: pct(engagements, impressions),
    }))
    .sort((a, b) => b.engagementRate - a.engagementRate || b.posts - a.posts)
    .slice(0, 7)
}

export function analyticsMeter(store, providers, record = () => {}) {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS xFollowerDays(account INTEGER,day TEXT,followers INTEGER,PRIMARY KEY(account,day));
    CREATE INDEX IF NOT EXISTS xFollowerDay ON xFollowerDays(day);
    CREATE TABLE IF NOT EXISTS xPostStats(account INTEGER,id TEXT,day TEXT,createdAt TEXT,metrics TEXT,preview BLOB,PRIMARY KEY(account,id));
    CREATE INDEX IF NOT EXISTS xPostDay ON xPostStats(day);
    CREATE INDEX IF NOT EXISTS xPostAccountDay ON xPostStats(account,day,id);`)
  const now = () => DateTime.now().setZone(store.zone)
  // Anchor to wall clock hours. Skip nonexistent spring hours and never
  // reserve a second sample during the repeated hour in the fall.
  function nextRead(interval, tomorrow = false) {
    const current = now()
    const midnight = current.startOf('day')
    for (let offset = tomorrow || interval === 24 ? 1 : 0; offset <= 1; offset++) {
      const day = midnight.plus({ days: offset })
      for (let hour = 6 % interval; hour < 24; hour += interval) {
        if (!offset && hour <= current.hour) continue
        const at = day.set({ hour })
        if (at.hour === hour && at > current) return at.toMillis()
      }
    }
    return null
  }
  const inFlight = new Set()
  const profiles = "FROM accounts WHERE platform='x' AND method='api'"
  store.run(
    "INSERT OR IGNORE INTO config(name,value) VALUES('x-analytics',?)",
    JSON.stringify({
      revision: 0,
      day: now().toISODate(),
      dailyLimit: 0,
      limit: 10,
      reserved: 0,
      used: 0,
      accounts: [],
    }),
  )
  function summary() {
    const state = JSON.parse(store.get("SELECT value FROM config WHERE name='x-analytics'").value)
    const day = now().toISODate()
    if (state.day < day) Object.assign(state, { day, reserved: 0, used: 0 })
    const ids = store.live ? store.all('SELECT id ' + profiles + ' ORDER BY id') : []
    state.accounts = ids.map(
      ({ id }) =>
        state.accounts.find((a) => a.accountId === id) ?? {
          accountId: id,
          daily: false,
          lastAt: null,
          nextAt: null,
          error: null,
          followers: null,
        },
    )
    return { intervalHours: 24, ...state, cost: costFor(state.limit) }
  }
  function save(state) {
    store.run(
      "UPDATE config SET value=? WHERE name='x-analytics'",
      JSON.stringify({ ...state, revision: state.revision + 1 }),
    )
  }
  function settings(body) {
    const state = summary()
    check(body.revision === state.revision, 'Analytics changed. Review the latest settings.', 409)
    const { dailyLimit, accountIds, limit = state.limit, intervalHours = state.intervalHours } = body
    check([1, 2, 3, 6, 12, 24].includes(intervalHours), 'Select a valid refresh frequency.')
    check(count(limit) >= 5 && limit <= 100, 'Choose between 5 and 100 posts per refresh.')
    check(count(dailyLimit) != null && dailyLimit <= 100000000, 'Enter a daily analytics budget in USD.')
    check(
      Array.isArray(accountIds) &&
        new Set(accountIds).size === accountIds.length &&
        accountIds.every((id) => state.accounts.some((a) => a.accountId === id)),
      'Select connected X API accounts.',
    )
    check(
      dailyLimit >= costFor(limit) * accountIds.length * (24 / intervalHours),
      'Increase the daily budget, refresh less often or select fewer accounts.',
    )
    for (const account of state.accounts) {
      account.daily = accountIds.includes(account.accountId)
      account.nextAt = !account.daily
        ? null
        : account.nextAt && intervalHours === state.intervalHours
          ? account.nextAt
          : nextRead(intervalHours)
    }
    save({ ...state, dailyLimit, limit, intervalHours, settingsRevision: state.revision + 1 })
  }
  // Expiry runs even if the owner turns off all scheduled X requests.
  function expiry() {
    const { oldest } = store.get(`SELECT min(day) AS oldest FROM (
      SELECT min(day) AS day FROM xPostStats UNION ALL SELECT min(day) FROM xFollowerDays)`)
    return oldest ? DateTime.fromISO(oldest, { zone: store.zone }).plus({ days: 90 }).toMillis() : null
  }
  function due() {
    const deadlines = summary()
      .accounts.filter((a) => a.daily && a.nextAt)
      .map((a) => a.nextAt)
    const sweep = expiry()
    if (sweep) deadlines.push(sweep)
    return deadlines.length ? Math.min(...deadlines) : null
  }
  function cleanup() {
    const cutoff = now().minus({ days: 89 }).toISODate()
    store.run('DELETE FROM xPostStats WHERE day<?', cutoff)
    store.run('DELETE FROM xFollowerDays WHERE day<?', cutoff)
    const state = summary()
    let changed = false
    for (const account of state.accounts) {
      if (
        account.followers != null &&
        DateTime.fromMillis(account.lastAt, { zone: store.zone }).toISODate() < cutoff
      ) {
        account.followers = null
        changed = true
      }
    }
    // Retention never changes the confirmed cost or the owner's choices.
    if (changed) store.run("UPDATE config SET value=? WHERE name='x-analytics'", JSON.stringify(state))
  }
  async function tick() {
    const sweep = expiry()
    if (sweep && sweep <= Date.now()) store.tx(cleanup)
    if (summary().accounts.some((a) => a.daily && a.nextAt && a.nextAt <= Date.now())) await refresh()
  }
  // Persist the full reservation and disarm this account before obtaining a
  // token. A process restart cannot replay a potentially paid request.
  function reserve(body) {
    const state = summary()
    if (body)
      check(body.revision === state.revision, 'Analytics changed. Review the latest settings.', 409)
    const account = body
      ? state.accounts.find((a) => a.accountId === body.accountId)
      : state.accounts
          .filter((a) => a.daily && a.nextAt && a.nextAt <= Date.now())
          .sort((a, b) => a.nextAt - b.nextAt)[0]
    if (!body && !account) return null
    check(account && store.live, 'Connect an X API account first.')
    const id = account.accountId
    const profile = store.get('SELECT * ' + profiles + ' AND id=?', id)
    if (!validId(profile.remote) || !providers?.analyticsUser || !providers?.analyticsPosts) {
      check(!body, 'Reconnect this X profile.')
      Object.assign(account, { daily: false, nextAt: null, error: 'Reconnect this X profile.' })
      save(state)
      return null
    }
    if (state.day !== now().toISODate() || state.reserved + state.cost > state.dailyLimit) {
      check(!body, 'Daily analytics budget reached. Review the limit or wait until tomorrow.', 409)
      account.nextAt = nextRead(state.intervalHours, true)
      account.error = 'Skipped because the daily analytics budget was reached.'
      save(state)
      return null
    }
    const at = Date.now()
    if (inFlight.has(id) || account.lastAttempt > at - 60000) {
      check(!body, 'Wait a minute between refreshes for this account.', 429)
      account.nextAt = nextRead(state.intervalHours)
      save(state)
      return null
    }
    const daily = account.daily
    Object.assign(account, {
      daily: false,
      nextAt: null,
      lastAttempt: at,
      error: 'Refresh interrupted. Refresh manually to check the connection.',
    })
    state.reserved += state.cost
    save(state)
    return {
      profile,
      daily,
      at,
      day: state.day,
      limit: state.limit,
      settingsRevision: state.settingsRevision,
    }
  }
  function persist(account, day, followers, posts) {
    const cutoff = now().minus({ days: 89 }).toISODate()
    store.run('INSERT OR REPLACE INTO xFollowerDays VALUES(?,?,?)', account, day, followers)
    for (const post of posts) {
      const created = DateTime.fromISO(post.created_at, { zone: store.zone })
      check(created.isValid && created <= now() && created.toISODate() >= cutoff, 'Invalid post date.')
      const stats = { ...metrics(post), weekday: created.weekday, time: created.toFormat('HH:00') }
      const preview = seal(store.key, post.text.slice(0, 500), 'analytics:' + account + ':' + post.id)
      store.run(
        'INSERT OR REPLACE INTO xPostStats VALUES(?,?,?,?,?,?)',
        account,
        post.id,
        created.toISODate(),
        created.toUTC().toISO(),
        JSON.stringify(stats),
        preview,
      )
    }
  }
  async function refresh(body, recheck) {
    if (body) {
      const sweep = expiry()
      if (sweep && sweep <= Date.now()) store.tx(cleanup)
    }
    const request = store.tx(() => reserve(body))
    if (!request) return
    const { profile, at, daily, day, limit, settingsRevision } = request
    const { id, remote } = profile
    inFlight.add(id)
    let used = 0
    function active() {
      recheck?.()
      const current = summary()
      check(
        current.day === day &&
          current.accounts.find((a) => a.accountId === id)?.lastAttempt === at &&
          current.settingsRevision === settingsRevision &&
          current.dailyLimit >= current.reserved,
        'Analytics settings changed.',
        409,
      )
      return current
    }
    try {
      const tokens = await store.tokensFor(profile, providers)
      active()
      const user = await providers.analyticsUser({ remote, tokens })
      if (user?.data) {
        record(remote, 'user', remote)
        used += 10
      }
      const followers = count(user?.data?.public_metrics?.followers_count)
      check(user?.data?.id === remote && followers !== null, 'Missing X account metrics.')
      active()
      const page = await providers.analyticsPosts({ remote, tokens, limit })
      const posts = page?.data ?? (page?.meta?.result_count === 0 ? [] : null)
      check(Array.isArray(posts) && posts.length <= limit, 'Invalid X timeline.')
      used += posts.length * 5
      for (const p of posts) {
        check(
          p?.author_id === remote &&
            validId(p.id) &&
            typeof p.text === 'string' &&
            typeof p.created_at === 'string',
          'Invalid X post.',
        )
        record(remote, 'read', p.id)
      }
      store.tx(() => {
        const state = active()
        const account = state.accounts.find((a) => a.accountId === id)
        persist(id, day, followers, posts)
        Object.assign(account, {
          followers,
          lastAt: Date.now(),
          error: null,
          daily,
          nextAt: daily ? nextRead(state.intervalHours) : null,
        })
        state.used += used
        save(state)
      })
    } catch (error) {
      store.tx(() => {
        const state = summary()
        const account = state.accounts.find((a) => a.accountId === id)
        if (account?.lastAttempt === at) {
          const code = Number.isInteger(error?.providerStatus)
            ? ' (HTTP ' + error.providerStatus + ')'
            : ''
          account.error =
            'Could not refresh X analytics' + code + '. Check the connection and refresh manually.'
          if (state.settingsRevision === settingsRevision) {
            account.daily = false
            account.nextAt = null
          }
        }
        if (state.day === day) state.used += used
        save(state)
      })
      recheck?.()
    } finally {
      inFlight.delete(id)
    }
  }
  async function update(body, recheck) {
    recheck?.()
    check(body?.confirm === true, 'Confirm the analytics settings or refresh.')
    if (body.action === 'settings') {
      check(!inFlight.size, 'Wait for the current refresh to finish before changing settings.', 409)
      store.tx(() => settings(body))
    } else {
      check(body.action === 'refresh', 'Unknown analytics action.')
      await refresh(body, recheck)
    }
    return summary()
  }
  function report({ days = 30, accountId = null } = {}) {
    check([7, 30, 90].includes(days), 'Choose a 7, 30 or 90 day report.')
    const state = summary()
    const accounts = state.accounts.filter((a) => accountId === null || a.accountId === accountId)
    check(accountId === null || accounts.length, 'Select a connected X API account.')
    const first = now()
      .minus({ days: days - 1 })
      .toISODate()
    // Work with date labels, not 24-hour steps across daylight saving changes.
    const groups = new Map()
    for (let i = 0; i < days; i++) {
      const date = new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10)
      groups.set(date, { posts: [], followers: [] })
    }
    const posts = []
    const suggestedTimes = {}
    for (const { accountId: id } of accounts) {
      // Page the compact counters. Only fetch ciphertext for ranked posts.
      const own = []
      let afterDay = first,
        afterId = ''
      while (true) {
        const page = store.all(
          `SELECT rowid,id,day,createdAt,metrics FROM xPostStats
          WHERE account=? AND (day,id)>(?,?) AND day<=? ORDER BY day,id LIMIT 500`,
          id,
          afterDay,
          afterId,
          state.day,
        )
        for (const { metrics, ...row } of page) {
          const post = { accountId: id, ...row, ...JSON.parse(metrics) }
          own.push(post)
          posts.push(post)
          groups.get(row.day)?.posts.push(post)
        }
        if (page.length < 500) break
        afterDay = page.at(-1).day
        afterId = page.at(-1).id
      }
      suggestedTimes[id] = suggestions(own)
      for (const row of store.all(
        'SELECT day,followers FROM xFollowerDays WHERE account=? AND day BETWEEN ? AND ?',
        id,
        first,
        state.day,
      )) {
        groups.get(row.day)?.followers.push(row.followers)
      }
    }
    // A missing snapshot must never look like a mass unfollow. Compare the
    // same set of accounts at both ends and keep unsampled days unknown.
    let baseline = null,
      latest = null
    const series = [...groups.entries()].map(([day, group]) => {
      const complete = accounts.length && group.followers.length === accounts.length
      const followers = complete ? group.followers.reduce((n, v) => n + v, 0) : null
      const growth = latest != null && followers != null ? followers - latest : null
      if (followers != null) {
        if (!baseline) baseline = { day, followers }
        latest = followers
      }
      return { day, ...aggregate(group.posts, followers, growth) }
    })
    const snapshots = series.filter((d) => d.followers != null)
    const growth = snapshots.length >= 2 ? latest - baseline.followers : null
    const totals = aggregate(posts, latest, growth)
    const ranked = posts
      .sort(
        (a, b) => (b.impressions ?? -1) - (a.impressions ?? -1) || b.createdAt.localeCompare(a.createdAt),
      )
      .slice(0, 100)
    const previews = ranked.length
      ? store.all(
          'SELECT rowid,preview FROM xPostStats WHERE rowid IN (' + ranked.map(() => '?').join(',') + ')',
          ...ranked.map((p) => p.rowid),
        )
      : []
    const snippets = new Map(previews.map((r) => [r.rowid, r.preview]))
    const top = ranked.map(({ rowid, ...p }) => ({
      ...p,
      url: 'https://x.com/i/status/' + p.id,
      text: unseal(store.key, snippets.get(rowid), 'analytics:' + p.accountId + ':' + p.id),
    }))
    return { summary: state, days, totals, series, posts: top, suggestedTimes }
  }
  return { summary, report, update, due, tick }
}
