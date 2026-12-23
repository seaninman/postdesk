import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  SlidersHorizontal,
  Globe,
  Clock3,
  Sparkles,
  ListFilter,
  Undo2,
  Link2,
  X,
} from 'lucide-react'
import { acct, api, fmt, icon, label, Mark, Modal, timing } from './kit'
import { localFormat, postingTimes, reservations } from '../server/calendar.mjs'
import { useSuggestions } from './PostingTimes'
import PlanDialog, { canSwap } from './PlanDialog'
import LaunchDialog from './LaunchDialog'
import './calendar.css'

const modes = ['Week', 'Month', 'Flex']
const palette = ['#305ff4', '#0b8766', '#a041bf', '#bb570d', '#ba375b', '#16788d']
const colors = (id) => ({ '--accent': palette[(id - 1) % palette.length] })
const status = (d, live) =>
  ({
    draft: 'Planned',
    scheduled: 'Scheduled',
    waiting: 'Waiting',
    posted: live ? 'Posted' : 'Simulated',
    opened: 'Unverified',
    manual: 'Confirm post',
    failed: 'Failed',
    sending: 'Sending',
    uncertain: 'Check delivery',
  })[d.status]
const weekStart = (day, sunday) =>
  day.startOf('day').minus({ days: sunday ? day.weekday % 7 : day.weekday - 1 })
const zones = Intl.supportedValuesOf?.('timeZone') || []
const hours = Array.from({ length: 24 }, (_, i) => i)
const timeLabels = hours.map((i) => (i % 12 || 12) + (i < 12 ? ' AM' : ' PM'))
const preferences = {
  mode: 'Week',
  sunday: false,
  compact: false,
  tags: true,
  platforms: true,
  slots: true,
}
function readPreferences() {
  try {
    const data = JSON.parse(localStorage.getItem('postdesk.calendar'))
    if (modes.includes(data?.mode)) return { ...preferences, ...data }
  } catch {
    /* Private windows may restrict local storage. */
  }
  return preferences
}

export default function Calendar({ state, button, select, accountId, open, reload, notify }) {
  const [view, setView] = useState(readPreferences)
  const { mode, sunday } = view
  const [zone, setZone] = useState(state.zone)
  const now = DateTime.now().setZone(zone)
  const [date, setDate] = useState(now.toISODate())
  const [filters, filter] = useState({})
  const [modal, show] = useState(null)
  const [entry, edit] = useState(null)
  const [launch, manage] = useState(null)
  const linked = (d) => state.launches?.find((l) => l.root === d.id || l.child === d.id)
  const [lastChange, remember] = useState(null)
  const [undoing, setUndoing] = useState(false)
  useEffect(() => {
    if (!lastChange) return
    const timer = setTimeout(() => remember(null), Math.max(0, lastChange.until - Date.now()))
    return () => clearTimeout(timer)
  }, [lastChange])
  const undo = async () => {
    if (!lastChange || undoing) return
    setUndoing(true)
    try {
      await api('/api/calendar', { action: 'undo', undo: lastChange.undo })
      remember(null)
      notify('Calendar change undone')
    } catch (err) {
      if ([404, 409, 410, 422].includes(err.status)) remember(null)
      notify('Could not undo. ' + err.message)
    } finally {
      await reload().catch(() => notify('Refresh to see the latest calendar.'))
      setUndoing(false)
    }
  }
  const [size, setSize] = useState({ width: 1000, height: 740 })
  const scroll = useRef(null)
  const drag = useRef(null)
  const suggestions = useSuggestions()
  const close = () => {
    show(null)
    edit(null)
  }
  const week = mode === 'Week',
    month = mode === 'Month'
  const small = size.width < 790
  const cursor = DateTime.fromISO(date, { zone })
  const first = weekStart(month ? cursor.startOf('month') : cursor, sunday)
  const weeks = month
    ? Math.ceil((cursor.endOf('month').startOf('day').diff(first, 'days').days + 1) / 7)
    : week
      ? 1
      : Math.max(2, Math.min(6, Math.floor((size.height - 30) / 146)))
  const total = 7 * weeks
  const last = first.plus({ days: total - 1 })
  const dates = Array.from({ length: total }, (_, i) => first.plus({ days: i }))
  const accounts = state.accounts.filter((a) => !accountId || a.id === accountId)
  const focused = accounts.filter((a) => !filters.ids?.length || filters.ids.includes(a.id))
  const single = focused.length === 1 ? focused[0] : null
  const allTags = [...new Set(state.drafts.flatMap((d) => d.tags))].sort()
  const update = (name, value) => filter({ ...filters, [name]: value })
  const change = (name, value) => setView({ ...view, [name]: value })
  const navigate = (n) =>
    setDate(n === 0 ? now.toISODate() : cursor.plus(month ? { months: n } : { weeks: n }).toISODate())
  const activeFilters = Object.values(filters).some((v) => v?.length)
  const title = month
    ? cursor.toFormat('LLLL yyyy')
    : first.toFormat(first.year === last.year ? 'LLL d' : 'LLL d, yyyy') +
      ' – ' +
      last.toFormat(first.month === last.month ? 'd, yyyy' : 'LLL d, yyyy')

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) =>
      setSize({ width: e.contentRect.width, height: e.contentRect.height }),
    )
    observer.observe(scroll.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem('postdesk.calendar', JSON.stringify(view))
    } catch {
      /* Optional preferences. */
    }
  }, [view])
  useEffect(() => {
    filter({})
  }, [accountId])
  useLayoutEffect(() => {
    const node = scroll.current
    node.scrollTop = week && !small ? (node.querySelector('[data-hour="7"]')?.offsetTop || 0) - 48 : 0
  }, [mode, date, small])
  useEffect(() => {
    const press = (e) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.querySelector('dialog[open]') ||
        e.target.closest('input,select,textarea,[contenteditable]')
      )
        return
      const key = e.key.toLowerCase()
      const next = modes.find((m) => m[0].toLowerCase() === key)
      if (next) change('mode', next)
      else if (key === 'v') change('mode', modes[(modes.indexOf(mode) + 1) % 3])
      else if (key === 't') navigate(0)
      else if (key === 'arrowleft' || key === 'arrowright') navigate(key === 'arrowleft' ? -1 : 1)
      else if (key === 'escape') filter({})
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  })

  const entries = new Map(dates.map((day) => [day.toISODate(), []]))
  for (const d of state.drafts) {
    if (!status(d, state.live) || (d.status === 'draft' && !d.planAt)) continue
    if ((filters.status && d.status !== filters.status) || (filters.tag && !d.tags.includes(filters.tag)))
      continue
    if (
      !d.targets.some((t) => {
        const a = acct(state, t.accountId)
        return (
          (!accountId || accountId === a.id) &&
          (!filters.ids?.length || filters.ids.includes(a.id)) &&
          (!filters.platform || filters.platform === a.platform)
        )
      })
    )
      continue
    const dt = DateTime.fromISO(timing(d), { zone })
    entries.get(dt.toISODate())?.push({ dt, d })
  }
  if (
    single &&
    view.slots &&
    !filters.tag &&
    !filters.status &&
    (!filters.platform || filters.platform === single.platform) &&
    last.endOf('day') > now
  ) {
    const occupied = reservations(state.drafts, [single.id])
    const start = DateTime.max(now, first.minus({ minutes: 1 })).setZone(state.zone)
    const end = last.endOf('day')
    const recommended = suggestions[single.id] || []
    const slots = single.weeklySlots.map((times, i) =>
      [
        ...new Set([...times, ...recommended.filter((s) => s.weekday === i + 1).map((s) => s.time)]),
      ].sort(),
    )
    for (const dt of postingTimes(slots, start, total + 2)) {
      const local = dt.setZone(zone)
      if (local > end) break
      if (!occupied(dt))
        entries.get(local.toISODate())?.push({
          dt: local,
          best: recommended.some((s) => s.weekday === dt.weekday && s.time === dt.toFormat('HH:mm')),
        })
    }
  }
  for (const day of entries.values()) day.sort((a, b) => a.dt - b.dt)
  const plan = (day, item = null, time = null, swap = null) => {
    if (undoing) return
    const openedAt = Date.now()
    if (swap) {
      if (swap.id === item.id) return
      if (linked(swap)) return notify('Manage a coordinated launch as a group.')
      if (!canSwap(item, swap, openedAt))
        return notify('Choose two upcoming planned or scheduled posts with different times.')
    }
    if (!item && !focused.length) return open('connect')
    const suggested = time || (item ? fmt(timing(item), zone, 'HH:mm') : '12:00')
    let when = day.toISODate() + 'T' + suggested
    if (!item && !time && when <= now.toFormat(localFormat))
      when = now.plus({ minutes: 30 }).toFormat(localFormat)
    edit({ item, when, accounts: focused, drafts: state.drafts, swap, openedAt })
  }
  const drop = (day, time, swap) => ({
    onDragOver: (e) => {
      if (drag.current) {
        e.preventDefault()
        e.stopPropagation()
        e.currentTarget.classList.add('dropping')
      }
    },
    onDragLeave: (e) => e.currentTarget.classList.remove('dropping'),
    onDrop: (e) => {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.classList.remove('dropping')
      if (drag.current) plan(day, drag.current, time, swap)
      drag.current = null
    },
  })
  const card = ({ dt, d, best }) => {
    const time = dt.toFormat('h:mm a')
    if (!d)
      return (
        <button
          key={dt.toISO()}
          className={'timeSlot ' + (best ? 'best' : '')}
          title={best ? 'Suggested by recent performance' : 'Open posting time'}
          onClick={() => plan(dt, null, dt.toFormat('HH:mm'))}
          {...drop(dt, dt.toFormat('HH:mm'))}
        >
          {best ? <Sparkles size={13} /> : <Plus size={13} />}
          {time}
        </button>
      )
    const link = linked(d)
    const move = !link && ['scheduled', 'draft'].includes(d.status)
    const targets = d.targets.map((t) => acct(state, t.accountId))
    const selected = targets.find((a) => focused.includes(a)) || targets[0]
    return (
      <div
        key={d.id}
        className={'planCard ' + d.status}
        style={colors(selected.id)}
        draggable={move}
        {...drop(dt, null, d)}
        onDragStart={(e) => {
          if (!move) return
          drag.current = d
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(d.id))
        }}
        onDragEnd={() => {
          drag.current = null
          scroll.current?.querySelectorAll('.dropping').forEach((el) => el.classList.remove('dropping'))
        }}
      >
        <button
          className="planInfo"
          onClick={() => select(d)}
          title={targets.map((a) => a.handle).join(', ') + ' · ' + label(d)}
        >
          <strong>{time}</strong>
          <span className="clip">
            {link
              ? link.root === d.id
                ? 'Launch · ' + status(d, state.live)
                : (link.kind === 'post' ? 'Post' : 'Quote') + ' · +' + link.delay + ' min'
              : status(d, state.live)}
          </span>
          <b>{label(d)}</b>
          {!view.compact && (
            <span className="clip">
              {targets.map((a) => (
                <React.Fragment key={a.id}>
                  {view.platforms && <Mark platform={a.platform} size={12} />} {a.handle}{' '}
                </React.Fragment>
              ))}
            </span>
          )}
          {view.tags && d.tags.length > 0 && (
            <small className="clip">{d.tags.map((t) => '#' + t).join(' ')}</small>
          )}
        </button>
        {link && icon(Link2, 'Manage launch for ' + label(d), () => manage({ root: link.root }))}
        {move && icon(Clock3, 'Change time for ' + label(d), () => plan(dt, d))}
      </div>
    )
  }
  const heading = (day, showDate) => (
    <div key={day.toISODate()} className={'planDate ' + (day.hasSame(now, 'day') ? 'current' : '')}>
      <span>{day.toFormat('ccc')}</span>
      {showDate && <b>{day.toFormat(small ? 'LLL d' : 'd')}</b>}
      {showDate &&
        day.endOf('day') > now &&
        icon(Plus, 'Plan for ' + day.toFormat('MMM d'), () => plan(day))}
    </div>
  )
  const dayEntries = (day) => entries.get(day.toISODate())
  const weekGrid = week && !small
  const unit = month ? 'month' : 'week'
  return (
    <section className="column planner">
      <div className="toolbar">
        {button}
        <h2>Plan</h2>
        <div className="grow" />
        <button className="zone muted" onClick={() => show('Display')}>
          <Globe size={15} />
          {zone}
        </button>
        <button className="btn secondary launchButton" onClick={() => manage({ root: null })}>
          <Link2 size={15} />
          Launch
        </button>
        <button className="btn secondary" onClick={() => open('slots', single?.id)}>
          <Clock3 size={15} />
          Posting times
        </button>
        {icon(SlidersHorizontal, 'Display', () => show('Display'))}
      </div>
      <div className="planControls">
        <div className="row planNav">
          <h2>{title}</h2>
          {icon(ChevronLeft, 'Previous ' + unit, () => navigate(-1))}
          <button className="secondary" onClick={() => navigate(0)}>
            Today
          </button>
          {icon(ChevronRight, 'Next ' + unit, () => navigate(1))}
        </div>
        <div className="grow" />
        <div className="tabs">
          {modes.map((m) => (
            <button
              key={m}
              className={m === mode ? 'selected' : ''}
              aria-pressed={m === mode}
              onClick={() => change('mode', m)}
            >
              {m}
            </button>
          ))}
        </div>
        <button
          className={'btn secondary ' + (activeFilters ? 'blue' : '')}
          onClick={() => show('Filters')}
        >
          <ListFilter size={16} />
          {activeFilters ? 'Filtered' : 'Filter'}
        </button>
      </div>
      <div className="planAccounts">
        {small && (
          <button className="muted" onClick={() => show('Display')} title={zone}>
            <Globe size={13} />
            {now.toFormat('ZZZZ')}
          </button>
        )}
        {accounts.map((a) => (
          <button
            key={a.id}
            style={colors(a.id)}
            aria-pressed={!!filters.ids?.includes(a.id)}
            onClick={() => {
              const ids = filters.ids || []
              update('ids', ids.includes(a.id) ? ids.filter((id) => id !== a.id) : [...ids, a.id])
            }}
          >
            <i />
            <Mark platform={a.platform} size={13} />
            {a.handle}
          </button>
        ))}
        {activeFilters && (
          <button className="blue" onClick={() => filter({})}>
            Clear filters
          </button>
        )}
      </div>
      <div
        ref={scroll}
        className={
          'calendar planScroll ' +
          (weekGrid ? 'hourGrid' : small ? 'agendaGrid' : 'dateGrid') +
          (view.compact ? ' compact' : '')
        }
      >
        {!small && (
          <div className="planWeekdays">
            {weekGrid && <div />}
            {dates.slice(0, 7).map((day) => heading(day, week))}
          </div>
        )}
        {weekGrid ? (
          hours.map((h) => (
            <div key={h} data-hour={h} className="planHour">
              <small>{timeLabels[h]}</small>
              {dates.map((day) => {
                const time = String(h).padStart(2, '0') + ':00'
                const future = day.toISODate() + 'T' + time > now.toFormat(localFormat)
                return (
                  <div key={day.toISODate()} className="planCell" {...drop(day, time)}>
                    {future && (
                      <button
                        className="emptyCell"
                        aria-label={'Plan ' + day.toFormat('MMM d') + ' at ' + time}
                        onClick={() => plan(day, null, time)}
                      >
                        <Plus size={15} />
                      </button>
                    )}
                    {dayEntries(day)
                      .filter((e) => e.dt.hour === h)
                      .map(card)}
                  </div>
                )
              })}
            </div>
          ))
        ) : (
          <div className="planDates">
            {dates.map((day) => (
              <div
                key={day.toISODate()}
                className={'planCell ' + (month && day.month !== cursor.month ? 'outside' : '')}
                {...drop(day)}
              >
                {heading(day, true)}
                {dayEntries(day).map(card)}
              </div>
            ))}
          </div>
        )}
      </div>
      {lastChange && (
        <div className="planUndo" role="status">
          <div className="grow">
            <strong>{lastChange.message}</strong>
            <small>{lastChange.detail}</small>
          </div>
          <button className="btn secondary" disabled={undoing} onClick={undo}>
            <Undo2 size={15} />
            Undo
          </button>
          {icon(X, 'Dismiss undo', () => remember(null), { disabled: undoing })}
          <span key={lastChange.until} className="undoDuration" />
        </div>
      )}
      {launch && (
        <LaunchDialog
          state={state}
          zone={zone}
          root={launch.root}
          close={() => manage(null)}
          complete={(message) => {
            manage(null)
            remember(null)
            notify(message)
            reload().catch(() => notify('Saved. Refresh to see the latest calendar.'))
          }}
        />
      )}
      {entry && <PlanDialog {...{ entry, state, zone, close, notify, reload, select, remember }} />}
      {modal && (
        <Modal title={modal} close={close}>
          {modal === 'Filters' ? (
            <>
              <label>
                Status
                <select value={filters.status || ''} onChange={(e) => update('status', e.target.value)}>
                  <option value="">All statuses</option>
                  {[
                    'draft',
                    'scheduled',
                    'waiting',
                    'posted',
                    'failed',
                    'manual',
                    'opened',
                    'uncertain',
                    'sending',
                  ].map((s) => (
                    <option key={s} value={s}>
                      {status({ status: s }, state.live)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Platform
                <select
                  value={filters.platform || ''}
                  onChange={(e) => update('platform', e.target.value)}
                >
                  <option value="">All platforms</option>
                  <option value="x">X</option>
                  <option value="linkedin">LinkedIn</option>
                </select>
              </label>
              <label>
                Tag
                <select value={filters.tag || ''} onChange={(e) => update('tag', e.target.value)}>
                  <option value="">All tags</option>
                  {allTags.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <button className="btn secondary full" onClick={() => filter({})}>
                Clear filters
              </button>
            </>
          ) : (
            <>
              <label>
                Display timezone
                <select value={zone} onChange={(e) => setZone(e.target.value)}>
                  {[...new Set([state.zone, 'UTC', ...zones])].map((z) => (
                    <option key={z}>{z}</option>
                  ))}
                </select>
              </label>
              <p>Posting times use {state.zone}. Changing the display leaves the schedule in place.</p>
              {Object.entries({
                sunday: 'Start week on Sunday',
                compact: 'Compact cards',
                tags: 'Show tags',
                platforms: 'Show platform icons',
                slots: 'Show free slots for one selected account',
              }).map(([k, text]) => (
                <label className="check" key={k}>
                  <input
                    type="checkbox"
                    checked={view[k]}
                    onChange={(e) => change(k, e.target.checked)}
                  />
                  {text}
                </label>
              ))}
              <p>
                F, M and W choose a view. V cycles views. Use the arrow keys to navigate and T for today.
              </p>
            </>
          )}
          <button className="btn primary full" onClick={close}>
            Done
          </button>
        </Modal>
      )}
    </section>
  )
}
