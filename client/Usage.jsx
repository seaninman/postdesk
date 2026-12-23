import React, { useEffect, useState } from 'react'
import { DateTime } from 'luxon'
import { ArrowUpRight, Bell, Clock3, Gauge, Info, TriangleAlert, Wallet, X } from 'lucide-react'
import { api, Avatar, fmt, Modal, icon } from './kit'
import './usage.css'

const labels = {
  post: 'Posts',
  reply: 'Replies',
  link: 'Posts with links',
  replyLink: 'Replies with links',
  read: 'Post reads',
  user: 'Profile reads',
  upload: 'Media uploads',
  metadata: 'Media descriptions',
}
const colors = ['#3868f4', '#9383ee', '#19ae9f', '#e19a35', '#dd6684', '#6586aa', '#9a7356', '#738853']
const money = (mills) => '$' + (mills / 1000).toFixed(mills % 10 ? 3 : 2)
const levels = ['Healthy', 'Low balance', 'Very low', 'Critical']
function status(usage) {
  const b = usage.balance
  if (!b) return { level: 0, amount: 'Not set' }
  const remaining = Math.max(0, b.paid + b.free - usage.spent)
  return {
    level: usage.thresholds.filter((t) => remaining <= t).length,
    remaining,
    amount: money(remaining),
  }
}
export function UsageButton({ usage, current, navigate }) {
  const { level, amount } = status(usage)
  return (
    <button
      className={'icon usageIcon level' + level}
      aria-label="Usage"
      aria-current={current ? 'page' : undefined}
      title={
        'X API usage · ' +
        (usage.balance ? levels[level] + ' · ' + amount + ' estimated remaining' : 'Set credit balance')
      }
      onClick={() => navigate('Usage')}
    >
      <Gauge size={17} />
      {level > 0 && <span />}
    </button>
  )
}
export function UsageAlert({ usage, navigate, hidden }) {
  const { level, amount } = status(usage)
  const [dismissed, dismiss] = useState('')
  const key = usage.balance?.at + ':' + level
  if (hidden || !level || dismissed === key) return null
  return (
    <div role="status" className={'usageFloat usageNotice level' + level}>
      <TriangleAlert size={17} />
      <button onClick={() => navigate('Usage')}>
        {levels[level]} · {amount} in estimated X credits
      </button>
      {icon(X, 'Dismiss credit alert', () => dismiss(key))}
    </div>
  )
}
const consoleLink = (
  <a href="https://console.x.com/" target="_blank" rel="noopener noreferrer">
    X Developer Console <ArrowUpRight size={15} />
  </a>
)

export function UsageSettings({ state, action, close, reload, notify }) {
  const [initial] = useState(state.usage)
  const [error, setError] = useState(''),
    [busy, saving] = useState(false)
  const balance = action === 'balance'
  const fields = balance ? ['Paid credits', 'Free credits'] : ['Low balance', 'Very low', 'Critical']
  const values = balance ? [null, null] : initial.thresholds
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const inputs = new FormData(e.currentTarget)
    const amounts = fields.map((k) => Math.round(Number(inputs.get(k)) * 1000))
    saving(true)
    try {
      await api('/api/usage', {
        action,
        revision: initial.revision,
        ...(balance ? { paid: amounts[0], free: amounts[1] } : { thresholds: amounts }),
      })
      await reload()
      close()
      notify(balance ? 'X credit balance updated' : 'Credit alerts saved')
    } catch (err) {
      if (err.status === 409) {
        close()
        notify(err.message)
        await reload().catch((e) => notify(e.message))
        return
      }
      setError(err.message)
      saving(false)
    }
  }
  return (
    <Modal title={balance ? 'Update X credits' : 'Low balance alerts'} close={() => !busy && close()}>
      <form className="usageForm" onSubmit={submit}>
        {balance ? (
          <p>
            Enter current USD amounts from the {consoleLink}. Enter 0 for any empty balance. This restarts
            the estimate and keeps your history.
          </p>
        ) : (
          <p>
            Postdesk warns you when estimated X credits reach each amount. Alerts do not pause publishing
            or buy credits.
          </p>
        )}
        {fields.map((k, i) => (
          <label key={k}>
            {k} (USD)
            <input
              required
              type="number"
              min="0"
              max="100000"
              step="0.001"
              name={k}
              placeholder="0.00"
              defaultValue={values[i] === null ? '' : values[i] / 1000}
            />
          </label>
        ))}
        {error && <p role="alert">{error}</p>}
        <div className="usageActions">
          <button type="button" className="btn secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {balance ? 'Save balance' : 'Save alerts'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
function Switch({ options, value, set }) {
  return (
    <div className="usageSwitch">
      {options.map(([v, label]) => (
        <button key={v} aria-pressed={v === value} onClick={() => set(v)}>
          {label}
        </button>
      ))}
    </div>
  )
}
function breakdown(rows, accounts, byAccount, days) {
  const groups = new Map()
  for (const r of rows) {
    if (r.day < days[0]) continue
    const key = byAccount ? r.account : r.activity
    if (!groups.has(key)) {
      const account = byAccount && accounts.find((a) => a.id === key)
      groups.set(key, {
        key,
        account,
        label: byAccount ? account?.handle || 'Other X profiles' : labels[key],
        total: 0,
        units: 0,
        daily: {},
      })
    }
    const g = groups.get(key)
    g.units += r.units
    g.total += r.cost
    g.daily[r.day] = (g.daily[r.day] || 0) + r.cost
  }
  return [...groups.values()]
    .sort((a, b) => b.total - a.total)
    .map((g, i) => ({ ...g, color: colors[i % colors.length] }))
}
function Daily({ days, groups }) {
  const totals = days.map((day) => groups.reduce((s, g) => s + (g.daily[day] || 0), 0))
  const max = Math.max(...totals, 1)
  return (
    <>
      <div className="usageKeys">
        {groups.map((g) => (
          <span key={g.key}>
            <i style={{ background: g.color }} />
            {g.label}
          </span>
        ))}
      </div>
      <div className="usagePlot">
        {days.map((day, i) => {
          const label = DateTime.fromISO(day).toFormat('MMM d')
          const description = label + ' · ' + money(totals[i])
          return (
            <div className="usageBar" key={day} aria-label={description} role="img" title={description}>
              {groups.map((g) => (
                <div
                  key={g.key}
                  style={{ background: g.color, height: ((g.daily[day] || 0) * 100) / max + '%' }}
                />
              ))}
              {i % (days.length === 7 ? 1 : 7) === 0 && <small>{i === 0 ? label : day.slice(-2)}</small>}
              <b>{money(totals[i])}</b>
            </div>
          )
        })}
      </div>
    </>
  )
}
export function Usage({ state, button, warn, open }) {
  const { usage, zone } = state
  const [period, setPeriod] = useState(7),
    [byAccount, group] = useState(true),
    [history, setHistory] = useState(null)
  const today = DateTime.now().setZone(zone).toISODate()
  useEffect(() => {
    let active = true
    api('/api/usage')
      .then((data) => {
        if (active) setHistory(data)
      })
      .catch((e) => {
        if (active) warn(e)
      })
    return () => {
      active = false
    }
  }, [usage.revision, today])
  const b = usage.balance
  const { level, amount, remaining } = status(usage)
  const accounts = state.accounts.filter((a) => a.platform === 'x' && a.method !== 'browser')
  const day = DateTime.fromISO(history?.today || today, { zone })
  const days = Array.from({ length: period }, (_, i) => day.minus({ days: period - 1 - i }).toISODate())
  const rows = history?.rows || []
  const groups = breakdown(rows, accounts, byAccount, days)
  const spend = groups.reduce((sum, g) => sum + g.total, 0)
  const since = (n) => rows.filter((r) => r.day >= days.at(-n)).reduce((sum, r) => sum + r.cost, 0)
  const windowDays = Math.max(
    1,
    Math.min(
      7,
      1 +
        Math.round(
          day.startOf('day').diff(DateTime.fromISO(usage.started, { zone }).startOf('day'), 'days').days,
        ),
    ),
  )
  const rate = since(7) / windowDays
  const runway = remaining === 0 ? 0 : b && rate ? Math.floor(remaining / rate) : null
  return (
    <section className="column usagePage">
      <div className="toolbar">
        {button}
        <h2>Usage</h2>
        <div className="grow" />
        <button className="btn secondary" onClick={() => open('usage', 'alerts')}>
          <Bell size={15} />
          Alerts
        </button>
        <button className="btn primary" onClick={() => open('usage', 'balance')}>
          {b ? 'Update balance' : 'Set balance'}
        </button>
      </div>
      <div className="usageScroll">
        <div className="usageBody">
          <h1>X API usage</h1>
          <p>
            {state.live
              ? 'Shared across ' + accounts.length + ' X API account' + (accounts.length === 1 ? '' : 's')
              : 'Demo workspace · Simulations use no credits'}{' '}
            · {b ? 'Balance entered ' + fmt(b.at, zone) : 'Enter a balance to enable alerts'}
          </p>
          {level > 0 && (
            <div className={'usageNotice level' + level} role="status">
              <TriangleAlert size={18} />
              <strong>
                {levels[level]} · {amount} estimated remaining
              </strong>
              <span className="grow" />
              {consoleLink}
            </div>
          )}
          {usage.incomplete && (
            <p role="alert">Some activity could not be counted. Check X and update your balance.</p>
          )}
          <div className="usageMetrics">
            <div>
              <div className="usageLabel">
                <Gauge size={16} />
                Estimated balance{b && <span className={'level' + level}>{levels[level]}</span>}
              </div>
              <strong>{amount}</strong>
              {b && b.paid + b.free > 0 && (
                <div className="usageCreditBar" aria-hidden="true">
                  <div style={{ width: (100 * remaining) / (b.paid + b.free) + '%' }} />
                </div>
              )}
              {b ? (
                <small>
                  Last entered · {money(b.paid)} paid + {money(b.free)} free
                </small>
              ) : (
                <small>Use paid and free X credits</small>
              )}
            </div>
            <div>
              <div className="usageLabel">
                <Wallet size={16} />
                Estimated spend
              </div>
              <strong>{history ? money(spend) : '…'}</strong>
              <small>
                Last {period} days{history && ' · ' + money(since(1)) + ' today'}
              </small>
            </div>
            <div>
              <div className="usageLabel">
                <Clock3 size={16} />
                Time remaining
              </div>
              <strong>{runway === null ? 'Unknown' : runway + (runway === 1 ? ' day' : ' days')}</strong>
              <small>
                {rate
                  ? money(Math.round(rate)) + '/day · ' + windowDays + '-day average'
                  : 'Waiting for tracked spending'}
              </small>
            </div>
          </div>
          <div className="usageCard">
            <div className="usageHead">
              <h2>Daily spend</h2>
              <Switch
                options={[
                  [7, '7 days'],
                  [30, '30 days'],
                ]}
                value={period}
                set={setPeriod}
              />
            </div>
            {spend > 0 ? (
              <Daily days={days} groups={groups} />
            ) : (
              <p className="usageEmpty">
                {history ? 'No estimated charges in this period.' : 'Loading usage…'}
              </p>
            )}
          </div>
          <div className="usageCard">
            <div className="usageHead">
              <h2>Breakdown</h2>
              <Switch
                options={[
                  [true, 'By account'],
                  [false, 'By activity'],
                ]}
                value={byAccount}
                set={group}
              />
            </div>
            <div className="usageTable">
              <div>
                <span>{byAccount ? 'Account' : 'Activity'}</span>
                <span>Share of spend</span>
                <span>Units</span>
                <span>Est. cost</span>
              </div>
              {groups.map((g) => {
                const percent = spend ? Math.round((g.total * 100) / spend) : 0
                return (
                  <div key={g.key}>
                    <span>
                      {g.account ? (
                        <Avatar a={g.account} size={24} />
                      ) : (
                        <i style={{ background: g.color }} />
                      )}
                      {g.label}
                    </span>
                    <span>
                      <em>
                        <b style={{ width: percent + '%', background: g.color }} />
                      </em>
                      {percent}%
                    </span>
                    <span>{g.units}</span>
                    <span>{g.key === 'upload' ? 'Unpriced' : money(g.total)}</span>
                  </div>
                )
              })}
            </div>
            {history && !groups.length && <p className="usageEmpty">No X API activity recorded.</p>}
          </div>
          <div className="usageNote">
            <Info size={16} />
            <div>
              Tracking started {fmt(usage.started, zone, 'MMM d, yyyy')} · {zone}. Each unit is a post,
              resource read, upload or media description. Estimates exclude upload fees, external activity
              and credit changes at X. {b && money(usage.spent) + ' tracked since balance entry. '} Verify
              with the {consoleLink}.
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
