import React, { useEffect, useState } from 'react'
import { DateTime } from 'luxon'
import {
  ArrowUpRight,
  CalendarClock,
  ChartNoAxesCombined,
  Download,
  RefreshCw,
  Settings2,
} from 'lucide-react'
import { acct, api, Avatar, fmt, Modal } from './kit'
import { PublishingActivity } from './Organization'
import './analytics.css'
import { WebsiteAnalytics } from './WebsiteAnalytics'
import { LinkedInPanel, liLabels } from './LinkedInPanel'

const defaultLabels = {
  impressions: 'Impressions',
  engagements: 'Engagements',
  engagementRate: 'Engagement rate',
  followers: 'Followers',
  followerGrowth: 'Follower growth',
  profileVisits: 'Profile clicks',
  conversionRate: 'Est. conversion',
  urlClicks: 'Link clicks',
  likes: 'Likes',
  replies: 'Replies',
  reposts: 'Reposts',
  quotes: 'Quotes',
  bookmarks: 'Bookmarks',
  posts: 'Posts',
}
const postFields = [
  'impressions',
  'engagementRate',
  'engagements',
  'likes',
  'replies',
  'reposts',
  'quotes',
  'bookmarks',
  'profileVisits',
  'urlClicks',
]
const usd = (n) =>
  (n / 1000).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 })
function value(k, n) {
  if (n == null) return '–'
  if (k.endsWith('Rate')) return n.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%'
  return (k === 'followerGrowth' && n > 0 ? '+' : '') + n.toLocaleString('en-US')
}
const timestamp = (ms, zone) =>
  ms ? DateTime.fromMillis(ms, { zone }).toFormat('LLL d, h:mm a') : 'No data yet'

function Trend({ report, labels = defaultLabels, note, initialMetric = 'impressions', empty }) {
  const [key, metric] = useState(initialMetric)
  const [hover, point] = useState(null)
  const { totals, series } = report
  const samples = series.map((d) => d[key])
  const values = samples.filter((v) => v != null)
  const min = Math.min(0, ...values)
  const max = Math.max(1, ...values)
  const active =
    hover == null ? samples.findLastIndex((v) => v != null) : Math.min(series.length - 1, hover)
  const shown = series[active]
  const height = (v) => (100 * (v - min)) / (max - min)
  const hint =
    note ||
    (key === 'followers' || key === 'followerGrowth'
      ? 'Follower growth uses the change between complete snapshots. Missing days stay blank.'
      : key === 'conversionRate'
        ? 'Estimated conversion divides net follower growth by profile clicks. Attribution is approximate.'
        : 'Latest totals grouped by post date. Blank days have no data for this metric.')
  return (
    <section className="insChart">
      <div className="insMetrics">
        {Object.keys(labels)
          .slice(0, 4)
          .map((k) => (
            <button key={k} onClick={() => metric(k)} aria-pressed={key === k}>
              <span>{labels[k]}</span>
              <b>{value(k, totals[k])}</b>
            </button>
          ))}
      </div>
      <div className="insPlot">
        <div className="insRow">
          <select aria-label="Chart metric" value={key} onChange={(e) => metric(e.target.value)}>
            {Object.entries(labels).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          {shown && (
            <span aria-live="polite">
              {fmt(shown.day, 'UTC', 'LLL d')} · <strong>{value(key, shown[key])}</strong>
            </span>
          )}
        </div>
        {values.length ? (
          <>
            <div
              className="insGraph"
              role="slider"
              tabIndex={0}
              aria-label={labels[key] + ' by day'}
              aria-valuemin={1}
              aria-valuemax={series.length}
              aria-valuenow={active + 1}
              aria-valuetext={shown?.day + ' ' + value(key, shown?.[key])}
              onKeyDown={(e) => {
                if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) {
                  e.preventDefault()
                  point(
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? series.length - 1
                        : Math.max(
                            0,
                            Math.min(series.length - 1, active + (e.key === 'ArrowRight' ? 1 : -1)),
                          ),
                  )
                }
              }}
              onPointerLeave={() => point(null)}
              onPointerMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                point(Math.max(0, Math.floor((series.length * (e.clientX - rect.left)) / rect.width)))
              }}
            >
              {[0, 0.5, 1].map((n) => (
                <div key={n} className="insGuide" style={{ bottom: n * 100 + '%' }}>
                  <span>
                    {new Intl.NumberFormat('en-US', {
                      notation: 'compact',
                      maximumFractionDigits: 1,
                    }).format(min + n * (max - min))}
                    {key.endsWith('Rate') ? '%' : ''}
                  </span>
                </div>
              ))}
              {samples.map((v, i) => (
                <div key={i} className="insBar" data-current={i === active}>
                  {v != null && (
                    <i
                      style={{
                        bottom: height(Math.min(v, 0)) + '%',
                        height: Math.abs(height(v) - height(0)) + '%',
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="insDates">
              {(series.length < 5
                ? series.map((_, i) => i / Math.max(1, series.length - 1))
                : [0, 0.25, 0.5, 0.75, 1]
              ).map((n) => (
                <span key={n}>
                  {fmt(series[Math.round(n * (series.length - 1))].day, 'UTC', 'LLL d')}
                </span>
              ))}
            </div>
          </>
        ) : (
          <div className="insNoSamples">
            {empty ||
              (['followerGrowth', 'conversionRate'].includes(key)
                ? 'Growth needs two days of follower data.'
                : 'No samples for this metric yet.')}
          </div>
        )}
        <p>{hint}</p>
      </div>
      <div className="insDetails">
        {Object.keys(labels)
          .slice(4)
          .map((k) => (
            <button key={k} aria-pressed={key === k} onClick={() => metric(k)}>
              <span>{labels[k]}</span>
              <b>{value(k, totals[k])}</b>
            </button>
          ))}
      </div>
    </section>
  )
}

function exportPosts(rows, state) {
  const escape = (v) => {
    const s = String(v ?? '')
    return '"' + (/^[\s\u0000-\u001f]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'
  }
  const records = [
    ['Account', 'Date (UTC)', 'URL', 'Excerpt', ...postFields.map((k) => defaultLabels[k])],
    ...rows.map((p) => [
      acct(state, p.accountId)?.handle,
      p.createdAt,
      p.url,
      p.text,
      ...postFields.map((k) => p[k]),
    ]),
  ]
  const href = URL.createObjectURL(
    new Blob([records.map((row) => row.map(escape).join(',')).join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    }),
  )
  const link = document.createElement('a')
  link.href = href
  link.download = 'postdesk-x-posts.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

function Ranking({ report, state, linkedin = false }) {
  const labels = linkedin ? liLabels : defaultLabels
  const [sort, order] = useState('impressions')
  const [filter, search] = useState('')
  const [count, expand] = useState(10)
  const rows = report.posts
    .filter((p) => p.text.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1))
  const fields = [
    ...new Set([
      sort,
      'impressions',
      'engagementRate',
      ...(linkedin ? ['reactions', 'comments'] : ['likes', 'replies']),
      'reposts',
    ]),
  ].slice(0, 5)
  return (
    <section className="insList">
      <div className="insRow">
        <h2>Top posts</h2>
        <input
          aria-label="Filter posts"
          placeholder="Search posts"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="Rank posts by" value={sort} onChange={(e) => order(e.target.value)}>
          {(linkedin ? Object.keys(liLabels).filter((k) => k !== 'newFollowers') : postFields).map(
            (k) => (
              <option value={k} key={k}>
                {labels[k]}
              </option>
            ),
          )}
        </select>
        {!linkedin && (
          <button
            className="btn secondary"
            onClick={() => exportPosts(rows, state)}
            disabled={!rows.length}
          >
            <Download size={15} />
            CSV
          </button>
        )}
      </div>
      {report.totals.posts > report.posts.length && (
        <p>Showing the 100 posts with the most impressions in this period.</p>
      )}
      <div className="insTable">
        <table>
          <thead>
            <tr>
              <th>Post</th>
              {fields.map((k) => (
                <th key={k}>{labels[k]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, count).map((p) => {
              const a = acct(state, p.accountId)
              return (
                <tr key={p.id}>
                  <td>
                    <a target="_blank" rel="noopener noreferrer" href={p.url}>
                      {a && <Avatar a={a} size={30} />}
                      <span>
                        <small>
                          {a?.handle} · {fmt(p.createdAt, state.zone)} <ArrowUpRight size={13} />
                        </small>
                        <span>{p.text || (linkedin ? 'View on LinkedIn' : 'View on X')}</span>
                      </span>
                    </a>
                  </td>
                  {fields.map((k) => (
                    <td key={k}>{value(k, p[k])}</td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>No matching posts.</p>}
      {rows.length > count && (
        <button className="blue" onClick={() => expand(count + 10)}>
          Show more posts
        </button>
      )}
    </section>
  )
}

export function WorkspaceBudget({ state, open, complete, wait }) {
  const [summary, show] = useState(null)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    api('/api/analytics?days=30')
      .then((report) => {
        if (active) show(report.summary)
      })
      .catch((e) => {
        if (active) fail(e.message)
      })
    return () => {
      active = false
    }
  }, [])
  if (error) return <p role="alert">{error}</p>
  if (!summary) return <p>Loading saved settings…</p>
  if (!summary.accounts.length)
    return (
      <>
        <p>
          Connect an X API profile to set a daily analytics limit and choose which profiles refresh
          automatically.
        </p>
        <button className="btn secondary" onClick={() => open('accounts')}>
          Manage accounts
        </button>
      </>
    )
  return <Budget settings {...{ state, summary, complete, wait }} />
}
function Budget({ settings, state, summary, scope, close, complete, adjust, wait }) {
  const [accountId, choose] = useState(scope || summary.accounts[0]?.accountId)
  const [budget, setBudget] = useState(String(summary.dailyLimit / 1000))
  const [limit, setLimit] = useState(String(summary.limit))
  const [intervalHours, setIntervalHours] = useState(summary.intervalHours ?? 24)
  const [ids, include] = useState(summary.accounts.filter((a) => a.daily).map((a) => a.accountId))
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const available = summary.dailyLimit - summary.reserved
  const dailyLimit = Math.round(Number(budget) * 1000)
  const price = 10 + Number(limit) * 5
  const automatic = price * ids.length * (24 / intervalHours)
  const save = async (e) => {
    e.preventDefault()
    if (busy) return
    working(true)
    wait?.(true)
    try {
      const payload = settings
        ? { action: 'settings', dailyLimit, limit: Number(limit), accountIds: ids, intervalHours }
        : { action: 'refresh', accountId }
      const result = await api('/api/analytics', {
        ...payload,
        confirm: true,
        revision: summary.revision,
      })
      const failure = !settings && result.accounts.find((a) => a.accountId === accountId)?.error
      complete(failure || (settings ? 'Analytics settings saved' : 'X analytics updated'))
    } catch (err) {
      fail(err.message)
      working(false)
      wait?.(false)
    }
  }
  const form = (
    <form className="insForm" onSubmit={save}>
      {settings ? (
        <>
          <div className="note">
            {usd(Math.max(0, available))} available today · {usd(summary.reserved)} reserved from{' '}
            {usd(summary.dailyLimit)}
          </div>
          <div className="insRow">
            <label>
              Daily limit (USD)
              <input
                type="number"
                value={budget}
                min="0"
                step=".001"
                max="100000"
                required
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
            <label>
              Posts per refresh
              <input
                type="number"
                value={limit}
                min="5"
                max="100"
                required
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
          </div>
          <p>
            Each refresh checks one follower count and up to {limit} recent posts. It reserves{' '}
            {usd(price)} even if the request fails.
          </p>
          <label>
            Automatic refresh · {state.zone}
            <select value={intervalHours} onChange={(e) => setIntervalHours(Number(e.target.value))}>
              <option value={24}>Daily at 6 AM</option>
              {[12, 6, 3, 2, 1].map((n) => (
                <option value={n} key={n}>
                  {n === 1 ? 'Hourly' : 'Every ' + n + ' hours'}
                </option>
              ))}
            </select>
          </label>
          {summary.accounts.map(({ accountId: id }) => {
            const a = acct(state, id)
            return (
              a && (
                <label key={id} className="insChoice">
                  <Avatar a={a} size={26} />
                  {a.handle}
                  <input
                    type="checkbox"
                    checked={ids.includes(id)}
                    onChange={(e) =>
                      include(e.target.checked ? [...ids, id] : ids.filter((v) => v !== id))
                    }
                  />
                </label>
              )
            )
          })}
          <p>
            {ids.length
              ? usd(automatic) +
                ' per day for automatic reads if budget remains. ' +
                (intervalHours === 24
                  ? 'New schedules begin tomorrow.'
                  : 'New schedules start at the next matching hour, including today.')
              : 'Automatic reads are off. A zero limit also disables manual reads.'}
          </p>
          {dailyLimit < automatic && (
            <p role="alert">Refresh less often, select fewer accounts or raise the daily limit.</p>
          )}
        </>
      ) : (
        <>
          <label>
            Refresh account
            <select value={accountId} onChange={(e) => choose(Number(e.target.value))}>
              {summary.accounts.map((a) => (
                <option value={a.accountId} key={a.accountId}>
                  {acct(state, a.accountId)?.handle}
                </option>
              ))}
            </select>
          </label>
          <p>
            This checks one follower count and up to {summary.limit} posts from the last 29 days. Manual
            reads share the daily limit with scheduled reads.
          </p>
          <p>
            Today’s available budget is <strong>{usd(Math.max(0, available))}</strong>.{' '}
            {available < summary.cost && 'Increase the limit or wait until tomorrow.'}
          </p>
          {available < summary.cost && (
            <button type="button" className="btn secondary" disabled={busy} onClick={adjust}>
              Adjust daily limit
            </button>
          )}
        </>
      )}
      <p>
        Estimates use{' '}
        <a href="https://docs.x.com/x-api/getting-started/pricing" target="_blank" rel="noreferrer">
          X standard rates
        </a>
        . This limit covers Postdesk analytics only. X determines actual charges.
      </p>
      {error && <p role="alert">{error}</p>}
      <button
        className="btn primary full"
        disabled={busy || (settings ? dailyLimit < automatic : available < summary.cost)}
      >
        {busy
          ? 'Working…'
          : settings
            ? ids.length
              ? (intervalHours === 24 ? 'Enable daily reads · ' : 'Enable automatic reads · ') +
                usd(automatic)
              : 'Save settings'
            : 'Refresh now · ' + usd(summary.cost)}
      </button>
    </form>
  )
  if (!close) return form
  return (
    <Modal
      title={settings ? 'Analytics settings' : 'Refresh from X'}
      close={() => {
        if (!busy) close()
      }}
    >
      {form}
    </Modal>
  )
}

function BestTimes({ suggestions, state }) {
  return (
    <div className="insTimes">
      <h2>
        <CalendarClock size={18} /> Best times to post
      </h2>
      <p>
        {state.zone} · Ranked by engagement rate for weekday hours with at least two sampled posts and
        some engagement.
      </p>
      {suggestions.length ? (
        <div>
          {suggestions.map((s) => (
            <div key={[s.id, s.weekday, s.time].join('/')}>
              <small>{acct(state, s.id)?.handle}</small>
              <b>
                {DateTime.fromObject({ weekday: s.weekday }).toFormat('cccc')} ·{' '}
                {DateTime.fromFormat(s.time, 'HH:mm').toFormat('h a')}
              </b>
              <span>
                {value('engagementRate', s.engagementRate)} · {s.posts} posts
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p>No qualifying times yet. Suggested hours will also appear in Plan.</p>
      )}
    </div>
  )
}

function Results({ report, state, scope, show }) {
  const { summary, totals, suggestedTimes } = report
  const accounts = summary.accounts.filter((a) => !scope || scope === a.accountId)
  const hasData = accounts.some((a) => a.lastAt)
  const suggestions = accounts.flatMap((a) =>
    (suggestedTimes[a.accountId] || []).slice(0, 3).map((s) => ({ ...s, id: a.accountId })),
  )
  return (
    <>
      {hasData ? (
        <>
          <Trend report={report} />
          <p className="insNote">
            Engagement rate counts likes, replies, reposts and available profile and link clicks per
            impression.{' '}
            {totals.partial && 'X omitted some metrics. Rates use the interactions available.'} Profile
            clicks can include repeat visitors.
          </p>
          <BestTimes suggestions={suggestions} state={state} />
          {report.posts.length > 0 && <Ranking state={state} report={report} />}
        </>
      ) : (
        <div className="insEmpty">
          <ChartNoAxesCombined size={36} />
          <h2>
            {accounts.length ? 'See how your posts perform' : 'Connect an X account to track performance'}
          </h2>
          <p>
            {accounts.length
              ? 'Choose a daily budget and refresh from X. Your first refresh brings in recent posts and starts tracking followers.'
              : 'Analytics requires a live X API connection. Publishing activity is available for every account.'}
          </p>
          {accounts.length > 0 && (
            <button className="btn primary" onClick={() => show(summary.dailyLimit < summary.cost)}>
              {summary.dailyLimit < summary.cost ? 'Set a budget' : 'Load recent posts'}
            </button>
          )}
        </div>
      )}
      <section className="insSync">
        <h2>Data sources</h2>
        <p>
          {usd(summary.reserved)} of {usd(summary.dailyLimit)} reserved today · {usd(summary.used)}{' '}
          estimated reads · {summary.limit} posts per refresh
        </p>
        {accounts.map((a) => (
          <div key={a.accountId}>
            <strong>{acct(state, a.accountId)?.handle}</strong>
            <span>{timestamp(a.lastAt, state.zone)}</span>
            <span>{a.daily ? 'Next ' + timestamp(a.nextAt, state.zone) : 'Manual'}</span>
            {a.error && <p role="alert">{a.error}</p>}
          </div>
        ))}
        <p>
          Includes posts and replies from X, even those published outside Postdesk. Each refresh samples
          recent posts. Longer reports build over time.
        </p>
      </section>
    </>
  )
}

export function Analytics({
  state,
  select,
  button,
  accountId,
  notify,
  reload,
  analyticsReturn,
  budgetVersion,
}) {
  const members = state.accounts.filter(
    (a) => state.live && a.platform === 'linkedin' && a.method === 'api' && !a.page,
  )
  const [tab, switchTab] = useState(null)
  const current =
    tab ??
    (members.length &&
    (analyticsReturn ||
      members.some((a) => a.id === accountId) ||
      !state.accounts.some((a) => a.platform === 'x' && a.method === 'api'))
      ? 'linkedin'
      : 'x')
  const isX = current === 'x'
  const [days, range] = useState(30)
  const [selected, choose] = useState(null)
  const [report, set] = useState(null)
  const [error, fail] = useState('')
  const [modal, dialog] = useState(null)
  const [version, refresh] = useState(0)
  const profiles = state.accounts.filter((a) => state.live && a.platform === 'x' && a.method === 'api')
  const scope = profiles.find(
    (a) => a.id === (selected?.context === accountId ? selected.id : accountId),
  )?.id
  const query = '/api/analytics?days=' + days + (scope ? '&accountId=' + scope : '')
  useEffect(() => {
    let ignore = false
    set(null)
    fail('')
    if (isX)
      api(query)
        .then((result) => {
          if (!ignore) set(result)
        })
        .catch((e) => {
          if (!ignore) fail(e.message)
        })
    return () => {
      ignore = true
    }
  }, [isX, query, version, budgetVersion])
  const show = (settings) => dialog({ settings, summary: report.summary, scope })
  const complete = (msg) => {
    dialog(null)
    refresh((v) => v + 1)
    notify(msg)
    reload().catch(() => {})
  }
  return (
    <section className="column insights">
      <div className="toolbar">
        {button}
        <h2>Analyze</h2>
        <div className="grow" />
        {isX && !!report?.summary.accounts.length && (
          <>
            <button className="btn secondary" aria-label="Analytics settings" onClick={() => show(true)}>
              <Settings2 size={16} />
              <span>Settings</span>
            </button>
            <button className="btn primary" onClick={() => show(false)}>
              <RefreshCw size={15} />
              Refresh from X
            </button>
          </>
        )}
      </div>
      <div className="orgbody">
        <div className="insInner">
          <div className="insTabs">
            <button aria-pressed={isX} onClick={() => switchTab('x')}>
              X performance
            </button>
            {members.length > 0 && (
              <button aria-pressed={current === 'linkedin'} onClick={() => switchTab('linkedin')}>
                LinkedIn
              </button>
            )}
            {state.websiteAnalytics && (
              <button aria-pressed={current === 'website'} onClick={() => switchTab('website')}>
                Website
              </button>
            )}
            <button aria-pressed={current === 'activity'} onClick={() => switchTab('activity')}>
              Publishing activity
            </button>
          </div>
          {current === 'website' && state.websiteAnalytics ? (
            <WebsiteAnalytics Trend={Trend} />
          ) : current === 'linkedin' && members.length ? (
            <LinkedInPanel
              {...{ state, members, accountId, analyticsReturn, notify, Trend, Ranking, BestTimes }}
            />
          ) : current === 'activity' ? (
            <PublishingActivity {...{ state, select, accountId }} />
          ) : (
            <>
              <div className="insRow insHeading">
                <h1>Performance</h1>
                <select
                  aria-label="Analytics account"
                  value={scope || ''}
                  onChange={(e) => choose({ context: accountId, id: Number(e.target.value) })}
                >
                  <option value="">All X accounts</option>
                  {profiles.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.handle}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Date range"
                  value={days}
                  onChange={(e) => range(Number(e.target.value))}
                >
                  {[7, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      Last {n} days
                    </option>
                  ))}
                </select>
              </div>
              {report ? (
                <Results {...{ state, scope, report, show }} />
              ) : error ? (
                <p role="alert">
                  {error} <button onClick={() => refresh((v) => v + 1)}>Retry</button>
                </p>
              ) : (
                <p>Loading saved metrics…</p>
              )}
            </>
          )}
        </div>
      </div>
      {modal && (
        <Budget
          key={String(modal.settings)}
          adjust={() => show(true)}
          {...modal}
          state={state}
          close={() => dialog(null)}
          complete={complete}
        />
      )}
    </section>
  )
}
