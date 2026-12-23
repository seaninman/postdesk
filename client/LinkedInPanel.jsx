import React, { useState, useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, Avatar, fmt } from './kit'

export const liLabels = {
  impressions: 'Impressions',
  engagements: 'Engagements',
  engagementRate: 'Engagement rate',
  newFollowers: 'New followers',
  reactions: 'Reactions',
  comments: 'Comments',
  reposts: 'Reposts',
}
const path = '/api/linkedin-analytics'
const number = (n) => (n == null ? '–' : n.toLocaleString('en-US'))

export function LinkedInPanel({ members, accountId, analyticsReturn, ...props }) {
  const [id, choose] = useState(null)
  const member = members.find((a) => a.id === (id || Number(analyticsReturn) || accountId)) || members[0]
  return <Member key={member.id} {...{ member, members, choose, ...props }} />
}

function Member({ member, members, choose, state, notify, Trend, Ranking, BestTimes }) {
  const [days, range] = useState(30)
  const [data, set] = useState(null)
  const [issue, fail] = useState('')
  const [busy, wait] = useState(false)
  const [version, reload] = useState(0)
  const [setup, configure] = useState(false)
  const [confirm, remove] = useState(false)
  const accountId = member.id
  const stamp = (ms) => fmt(new Date(ms).toISOString(), state.zone)
  useEffect(() => {
    let ignore = false
    set(null)
    api(path + '?accountId=' + accountId + '&days=' + days)
      .then((result) => {
        if (!ignore) set(result)
      })
      .catch((err) => {
        if (!ignore) fail(err.message)
      })
    return () => {
      ignore = true
    }
  }, [accountId, days, version])
  async function update(action, params = {}) {
    fail('')
    wait(true)
    try {
      const result = await api(path, { action, accountId, ...params })
      if (action === 'connect') {
        location.assign(result.link)
        return
      }
      remove(false)
      configure(false)
      notify(action === 'refresh' ? 'LinkedIn report updated' : 'Analytics settings saved')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
      if (action !== 'connect') reload((n) => n + 1)
    }
  }
  const report = data?.report
  const expired = data?.expires && data.expires <= Date.now()
  return (
    <>
      <div className="insRow insHeading">
        <h1>LinkedIn performance</h1>
        {members.length > 1 ? (
          <select
            aria-label="LinkedIn member"
            disabled={busy}
            value={accountId}
            onChange={(e) => choose(Number(e.target.value))}
          >
            {members.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        ) : (
          <>
            <Avatar a={member} size={26} />
            <span>{member.name}</span>
          </>
        )}
        {data?.connected && (
          <>
            <select
              aria-label="LinkedIn date range"
              value={days}
              disabled={busy}
              onChange={(e) => range(Number(e.target.value))}
            >
              {[7, 30, 90].map((n) => (
                <option key={n} value={n}>
                  Last {n} full days
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              disabled={busy || !!expired || !data.remaining}
              onClick={() => update('refresh')}
            >
              <RefreshCw size={15} /> Refresh from LinkedIn
            </button>
          </>
        )}
      </div>
      {(issue || data?.error) && <p role="alert">{issue || data.error}</p>}
      {!data &&
        (!issue ? (
          <p>Loading saved report…</p>
        ) : (
          <button
            className="btn"
            onClick={() => {
              fail('')
              reload((n) => n + 1)
            }}
          >
            Retry
          </button>
        ))}
      {data && (!data.connected || setup || expired) && (
        <section className="insSync liSetup">
          <h2>Connect read-only analytics</h2>
          <p>
            Posting is already connected. LinkedIn requires separate approval for personal profile
            reports.
          </p>
          <ol>
            <li>
              Create a separate app in the{' '}
              <a
                className="blue"
                href="https://www.linkedin.com/developers/apps"
                target="_blank"
                rel="noreferrer"
              >
                LinkedIn Developer Portal
              </a>
              . Have a company Page super admin verify it. LinkedIn asks for a registered business, a
              commercial use case, a business email and a privacy policy.
            </li>
            <li>
              Request the{' '}
              <a
                className="blue"
                href="https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review"
                target="_blank"
                rel="noreferrer"
              >
                Community Management API
              </a>{' '}
              Development tier before adding any other product. Use the app only as approved.
            </li>
            <li>
              Wait for approval. In Auth, confirm both <code>r_member_postAnalytics</code> and{' '}
              <code>r_member_profileAnalytics</code> appear under OAuth scopes. If either is missing,
              leave analytics disconnected. You can still publish.
            </li>
            <li>
              Under Auth, add this redirect URL. <code>{data.callback}</code>
            </li>
          </ol>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              update('connect', {
                clientId: form.get('id').trim(),
                clientSecret: form.get('secret').trim(),
                confirm: form.has('confirm'),
              })
            }}
          >
            <label>
              Analytics client ID
              <input name="id" autoComplete="off" required />
            </label>
            <label>
              Analytics client secret
              <input name="secret" type="password" autoComplete="new-password" required />
            </label>
            <label className="check">
              <input name="confirm" type="checkbox" required />
              I’ll authorize {member.name} on LinkedIn. Postdesk uses my selection to match the two apps.
            </label>
            <p>
              Reconnecting replaces this report and turns daily refresh off. Publishing and agent access
              stay unchanged.
            </p>
            <button disabled={busy} className="btn primary">
              Authorize analytics
            </button>
            {setup && !expired && (
              <button type="button" className="btn" onClick={() => configure(false)}>
                Cancel
              </button>
            )}
          </form>
        </section>
      )}
      {report && (
        <>
          <Trend
            report={report}
            labels={liLabels}
            note="Daily activity on all your LinkedIn posts. A dash means LinkedIn did not return a complete count."
          />
          <section className="insSync">
            <div>
              <strong>Followers at refresh · {number(report.followers)}</strong>
              <span>Members reached · {number(report.reach)}</span>
              <span>Profile views from posts · {number(report.profileViews)}</span>
            </div>
            <p>
              Engagement rate divides reactions, comments and reposts by impressions. Counts can lag
              behind LinkedIn. {report.partial && 'Some metrics are unavailable.'}
            </p>
          </section>
          <BestTimes
            state={state}
            suggestions={report.suggestedTimes.slice(0, 3).map((s) => ({ ...s, id: accountId }))}
          />
          {report.posts.length > 0 && (
            <>
              <Ranking report={report} state={state} linkedin />
              <p>
                Lifetime performance for up to six recent posts published through Postdesk within this
                date range.
              </p>
            </>
          )}
        </>
      )}
      {data?.connected && (
        <section className="insSync">
          <h2>Data source</h2>
          <p>
            {data.lastAt ? 'Updated ' + stamp(data.lastAt) : 'Refresh to load your first report.'} ·{' '}
            {data.remaining} of 2 refreshes left in the rolling 24-hour window. Each uses up to 36
            LinkedIn requests. Reports expire after 24 hours.
          </p>
          <div>
            <strong>{data.nextAt ? 'Next refresh ' + stamp(data.nextAt) : 'Manual refresh'}</strong>
            <button
              className="btn"
              disabled={busy || !!expired}
              onClick={() => update('schedule', { daily: !data.nextAt })}
            >
              {data.nextAt ? 'Stop daily refresh' : 'Refresh daily at 6 AM'}
            </button>
          </div>
          <p>
            Reporting days use UTC. Schedule times in {state.zone}. Authorization expires{' '}
            {stamp(data.expires)}.
          </p>
          <div>
            {!setup && !expired && (
              <button className="btn" disabled={busy} onClick={() => configure(true)}>
                Reconnect analytics
              </button>
            )}
            {!confirm ? (
              <button className="red" disabled={busy} onClick={() => remove(true)}>
                Disconnect analytics
              </button>
            ) : (
              <>
                <p>
                  Remove the analytics token and cached report from Postdesk? Publishing stays connected.
                  To restore reporting, authorize again.
                </p>
                <button
                  className="red"
                  disabled={busy}
                  onClick={() => update('disconnect', { confirm: true })}
                >
                  Remove analytics connection
                </button>
                <button className="btn" onClick={() => remove(false)}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </>
  )
}
