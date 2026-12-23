import { DateTime } from 'luxon'
import { check } from './core.mjs'

const scopes = ['r_member_postAnalytics', 'r_member_profileAnalytics']
const metrics = {
  impressions: 'IMPRESSION',
  reactions: 'REACTION',
  comments: 'COMMENT',
  reposts: 'RESHARE',
}
const windows = [7, 30, 90]
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)
const date = (d) => '(year:' + d.year + ',month:' + d.month + ',day:' + d.day + ')'
const period = (end, days) => '(start:' + date(end.minus({ days })) + ',end:' + date(end) + ')'
const key = ({ year, month, day } = {}) =>
  [year, month, day].every(Number.isInteger) ? DateTime.utc(year, month, day).toISODate() : null

function engagement(row) {
  const values = [row.reactions, row.comments, row.reposts]
  row.engagements = values.every((v) => v != null) ? values.reduce((s, n) => s + n, 0) : null
  row.engagementRate =
    row.impressions > 0 && row.engagements != null ? (100 * row.engagements) / row.impressions : null
  return row
}

export function linkedInReport(snapshot, days) {
  check(windows.includes(days), 'Choose 7, 30 or 90 days.')
  if (!snapshot) return null
  const series = snapshot.series.slice(-days)
  const totals = {}
  for (const field of [...Object.keys(metrics), 'newFollowers']) {
    const values = series.map((r) => r[field])
    totals[field] = values.every((v) => v != null) ? values.reduce((s, n) => s + n, 0) : null
  }
  const posts = snapshot.posts.filter((p) => p.day >= series[0].day && p.day <= series.at(-1).day)
  return {
    series,
    totals: engagement(totals),
    followers: snapshot.followers,
    ...snapshot.periods[days],
    posts,
    partial: snapshot.partial,
  }
}

// This grant is deliberately separate from member publishing. Community Management
// apps need two read permissions and may have no access to OpenID or sharing.
export function linkedInMetrics(request, version) {
  function authorize({ clientId, redirectUri, state }) {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      scope: scopes.join(' '),
    })
    return 'https://www.linkedin.com/oauth/v2/authorization?' + query.toString().replaceAll('+', '%20')
  }
  async function exchange({ clientId, clientSecret, redirectUri, code }) {
    const data = await request(
      'Analytics authorization',
      'https://www.linkedin.com/oauth/v2/accessToken',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          code,
        }),
      },
    )
    const granted = typeof data?.scope === 'string' ? data.scope.split(/[ ,]+/) : null
    check(
      !granted || scopes.every((s) => granted.includes(s)),
      'LinkedIn did not grant both analytics permissions.',
    )
    const seconds = Number(data?.expires_in)
    check(
      typeof data?.access_token === 'string' &&
        data.access_token &&
        Number.isSafeInteger(seconds) &&
        seconds > 0 &&
        seconds < 366 * 86400,
      'Invalid LinkedIn authorization.',
    )
    return { accessToken: data.access_token, expiresAt: Date.now() + 1000 * seconds }
  }

  async function load({ accessToken, at, posts, active }) {
    // Four daily series, two follower requests, two totals for each window,
    // and four totals per receipt. At most 36 provider requests, no retries.
    const end = DateTime.fromMillis(at, { zone: 'utc' }).startOf('day')
    const series = Array.from({ length: 90 }, (_, i) => ({
      day: end.minus({ days: 90 - i }).toISODate(),
    }))
    const rows = new Map(series.map((row) => [row.day, row]))
    const headers = {
      Authorization: 'Bearer ' + accessToken,
      'X-Restli-Protocol-Version': '2.0.0',
      'LinkedIn-Version': version,
    }
    let partial = false
    async function read(path, optional = false) {
      active()
      let response
      try {
        response = await request('LinkedIn analytics', 'https://api.linkedin.com/rest/' + path, {
          headers,
        })
      } catch (e) {
        if (!optional || ![400, 403, 404, 422].includes(e.providerStatus)) throw e
        partial = true
        return []
      }
      check(Array.isArray(response?.elements), 'Invalid analytics response.')
      if (
        response.paging?.total > response.elements.length ||
        response.paging?.links?.some((l) => l.rel === 'next')
      )
        partial = true
      return response.elements
    }
    async function total(query, field = 'count', optional = true) {
      const items = await read(query, optional)
      const value = items.length === 1 ? count(items[0]?.[field]) : null
      if (value === null) partial = true
      return value
    }
    const base = 'memberCreatorPostAnalytics?q='
    const range = '&dateRange=' + period(end, 90) + '&count=100'
    const followers = await total('memberFollowersCount?q=me', 'memberFollowersCount', false)
    for (const [field, type] of Object.entries({ ...metrics, newFollowers: null })) {
      const items = await read(
        (type
          ? base + 'me&queryType=' + type + '&aggregation=DAILY'
          : 'memberFollowersCount?q=dateRange') + range,
      )
      for (const item of items) {
        const row = rows.get(key(item.dateRange?.start))
        if (!row) continue
        check(!(field in row), 'Duplicate LinkedIn day.')
        row[field] = count(type ? item.count : item.memberFollowersCount)
      }
      if (series.some((r) => r[field] == null)) partial = true
    }
    const periods = {}
    for (const days of windows) {
      const query = base + 'me&aggregation=TOTAL&dateRange=' + period(end, days) + '&queryType='
      periods[days] = {
        reach: await total(query + 'MEMBERS_REACHED'),
        profileViews: await total(query + 'PROFILE_VIEW_FROM_CONTENT'),
      }
    }
    const ranked = []
    for (const post of posts.slice(0, 6)) {
      if (!/^urn:li:(share|ugcPost):\d+$/.test(post.id)) continue
      const kind = post.id.startsWith('urn:li:share:') ? 'share' : 'ugc'
      const query =
        base +
        'entity&entity=(' +
        kind +
        ':' +
        encodeURIComponent(post.id) +
        ')&aggregation=TOTAL&queryType='
      const stats = { ...post }
      for (const [field, type] of Object.entries(metrics)) stats[field] = await total(query + type)
      if (Object.keys(metrics).some((k) => stats[k] != null)) ranked.push(engagement(stats))
    }
    return { followers, series: series.map(engagement), periods, posts: ranked, partial }
  }
  return { authorize, exchange, load }
}
