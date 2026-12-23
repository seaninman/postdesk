import React, { useEffect, useState } from 'react'
import { DateTime } from 'luxon'
import { Plus, Copy, X, Sparkles } from 'lucide-react'
import { api, icon } from './kit'
import { postingTimes, reservations } from '../server/calendar.mjs'
import './calendar.css'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function useSuggestions(enabled = true) {
  const [times, setTimes] = useState({})
  useEffect(() => {
    if (enabled)
      api('/api/analytics')
        .then((r) => setTimes(r.suggestedTimes || {}))
        .catch(() => {})
  }, [enabled])
  return times
}

export function recommended(suggestions, state, ids) {
  if (!suggestions?.length) return null
  const days = weekdays.map((_, i) =>
    suggestions
      .filter((s) => s.weekday === i + 1)
      .map((s) => s.time)
      .sort(),
  )
  const reserved = reservations(state.drafts, ids)
  for (const dt of postingTimes(days, DateTime.now().setZone(state.zone), 15))
    if (!reserved(dt)) return dt
  return null
}

export function PostingTimes({ account, state, busy, run, reload, close, notify, suggestions }) {
  const [days, setDays] = useState(account.weeklySlots)
  const [time, setTime] = useState('09:00')
  const [group, setGroup] = useState('weekdays')
  const save = () =>
    run(async () => {
      await api('/api/slots', { id: account.id, weeklySlots: days })
      await reload()
      close()
      notify('Posting times saved')
    })
  const add = (value, target) => {
    const selected = (i) =>
      target === 'all' ||
      (target === 'weekdays' && i < 5) ||
      (target === 'weekend' && i >= 5) ||
      target === String(i)
    if (
      !/^\d\d:\d\d$/.test(value) ||
      days.some((day, i) => selected(i) && day.length >= 12 && !day.includes(value))
    )
      return run(() => {
        throw new Error('Choose a time and keep each day to 12 slots or fewer.')
      })
    setDays(days.map((day, i) => (selected(i) ? [...new Set([...day, value])].sort() : day)))
  }
  return (
    <>
      <p>Recurring times in {state.zone}. Changing these leaves existing posts in place.</p>
      <div className="row slotAdd">
        <select aria-label="Add time to" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="all">Every day</option>
          <option value="weekdays">Weekdays</option>
          <option value="weekend">Weekends</option>
          {weekdays.map((day, i) => (
            <option value={i} key={day}>
              {day}
            </option>
          ))}
        </select>
        <input
          aria-label="Posting time"
          type="time"
          value={time}
          onChange={(e) => setTime(e.target.value)}
        />
        <button className="btn secondary" disabled={busy || !time} onClick={() => add(time, group)}>
          <Plus size={15} />
          Add
        </button>
      </div>
      {suggestions?.length > 0 && (
        <div className="slotHints">
          <small>
            <Sparkles size={13} /> Based on recent performance
          </small>
          {suggestions.map(({ weekday, time }) => (
            <button className="blue" key={weekday + time} onClick={() => add(time, String(weekday - 1))}>
              <Plus size={13} />
              {weekdays[weekday - 1].slice(0, 3)} {time}
            </button>
          ))}
        </div>
      )}
      {days.map((day, i) => (
        <div className="slotRow" key={i}>
          <strong>{weekdays[i].slice(0, 3)}</strong>
          <div className="grow">
            {day.length === 0 && <small>No times</small>}
            {day.map((t) => (
              <button
                key={t}
                disabled={busy}
                aria-label={'Remove ' + weekdays[i] + ' ' + t}
                onClick={() => setDays(days.map((d, j) => (j === i ? d.filter((v) => v !== t) : d)))}
              >
                {t}
                <X size={12} />
              </button>
            ))}
          </div>
          {icon(Plus, 'Add ' + time + ' to ' + weekdays[i], () => add(time, String(i)), {
            disabled: busy || !time || day.includes(time),
          })}
          {icon(Copy, 'Copy ' + weekdays[i] + ' to every day', () => setDays(days.map(() => day)), {
            disabled: busy || !day.length,
          })}
        </div>
      ))}
      <button className="btn primary full" disabled={busy || !days.some((d) => d.length)} onClick={save}>
        Save times
      </button>
    </>
  )
}
