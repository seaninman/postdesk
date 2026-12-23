import React, { useState } from 'react'
import { DateTime } from 'luxon'
import { acct, api, Avatar, empty, fmt, label, Modal, parts, timing } from './kit'
import { localFormat, localMinute, reservations } from '../server/calendar.mjs'

// Freeze the destination, content and version shown on open. An owner can never
// reschedule a later revision that arrived during an automatic workspace refresh.
export default function PlanDialog({ entry, state, zone, close, notify, reload, select }) {
  const { item, accounts, when: initial } = entry
  const [chosen, choose] = useState(item)
  const [when, setWhen] = useState(initial)
  const [account, setAccount] = useState(accounts[0]?.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [tags, setTags] = useState('')
  const options = entry.drafts.filter(
    (d) => d.status === 'draft' && !d.planAt && d.targets.some((t) => t.accountId === account),
  )
  const scheduled = chosen?.status === 'scheduled'
  const dt = localMinute(when, zone)
  const at = dt?.toUTC().toISO()
  const blocked =
    scheduled &&
    (state.paused || chosen.receipts.length > 0 || Date.parse(chosen.scheduledAt) <= Date.now())
  const destinations = chosen ? chosen.targets.map((t) => t.accountId) : [account]
  const taken =
    dt &&
    reservations(
      state.drafts.filter((d) => d.id !== chosen?.id),
      destinations,
    )(dt)
  const submit = async (remove = false) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (!remove && !(dt && dt > DateTime.now())) throw new Error('Choose an unambiguous future time.')
      if (scheduled) {
        await api('/api/change', {
          id: chosen.id,
          version: chosen.version,
          action: remove ? 'cancel' : 'reschedule',
          at: remove ? undefined : at,
        })
      } else if (chosen) {
        await api('/api/save', {
          id: chosen.id,
          version: chosen.version,
          data: { ...parts(chosen), planAt: remove ? null : at },
        })
      } else {
        await api('/api/create', {
          data: {
            planAt: at,
            tags: [
              ...new Set(
                tags
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean),
              ),
            ],
            targets: [empty(account, text)],
          },
        })
      }
      close()
      notify(
        scheduled
          ? remove
            ? 'Schedule canceled'
            : 'Post rescheduled'
          : remove
            ? 'Planned date removed'
            : 'Draft planned · Awaiting approval',
      )
      await reload().catch(() => notify('Saved. Refresh to see the latest calendar.'))
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title={scheduled ? 'Review schedule change' : item ? 'Change planned time' : 'Plan a draft'}
      close={() => !busy && close()}
    >
      {!item && (
        <>
          <label>
            Account
            <select
              value={account}
              onChange={(e) => {
                setAccount(Number(e.target.value))
                choose(null)
              }}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.handle} · {a.platform === 'x' ? 'X' : 'LinkedIn'} · ID {a.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Draft
            <select
              value={chosen?.id || ''}
              onChange={(e) => choose(options.find((d) => d.id === Number(e.target.value)))}
            >
              <option value="">Write a new post</option>
              {options.map((d) => (
                <option value={d.id} key={d.id}>
                  {label(d)}
                </option>
              ))}
            </select>
          </label>
          {!chosen && (
            <>
              <label>
                Post
                <textarea
                  rows={4}
                  placeholder="What’s happening?"
                  maxLength={10000}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              <label>
                Tags
                <input
                  placeholder="Separate with commas"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                />
              </label>
            </>
          )}
        </>
      )}
      {chosen && (
        <div className="planSummary">
          <button
            className="clip blue"
            disabled={busy}
            onClick={() => {
              close()
              select(chosen)
            }}
          >
            Open editor
          </button>
          <b>{label(chosen)}</b>
          {chosen.targets.map((t) => {
            const a = acct(state, t.accountId)
            return (
              <div key={t.accountId}>
                <div className="row">
                  <Avatar a={a} badge size={26} />
                  <strong>{a.handle}</strong>
                </div>
                {t.replyTo && <small>Reply to post {t.replyTo}</small>}
                {t.quoteId && <small>Quote post {t.quoteId}</small>}
                {t.posts.map((p, i) => (
                  <div className="planText" key={i}>
                    {p.text}
                    {p.mediaIds.length > 0 && <small>Attachments · {p.mediaIds.length}</small>}
                  </div>
                ))}
              </div>
            )
          })}
          {item && <small>Current time · {fmt(timing(chosen), zone, 'ccc, LLL d, h:mm a ZZZZ')}</small>}
        </div>
      )}
      <label>
        {scheduled ? 'New publishing time' : 'Planned time'} · {zone}
        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      </label>
      {at && state.zone !== zone && (
        <small>
          {fmt(at, state.zone, 'ccc, LLL d, h:mm a ZZZZ')} · {state.zone}
        </small>
      )}
      {taken && <p className="red">Another post already uses this time.</p>}
      <p>
        {scheduled
          ? blocked
            ? 'Scheduling is unavailable. You can still cancel an upcoming delivery.'
            : state.live
              ? 'This approved post will publish automatically at the new time. API charges may apply.'
              : 'Only the demo schedule will change.'
          : 'Planned drafts stay unpublished until you review and approve them.'}
      </p>
      {error && (
        <div role="alert" className="note warn">
          {error}
        </div>
      )}
      <button
        className="btn primary full"
        disabled={busy || blocked || (!chosen && !text.trim())}
        onClick={() => submit()}
      >
        {scheduled ? 'Confirm reschedule' : chosen ? 'Plan draft' : 'Create planned draft'}
      </button>
      {item && (
        <button className="btn secondary full" disabled={busy} onClick={() => submit(true)}>
          {scheduled ? 'Unschedule' : 'Remove planned date'}
        </button>
      )}
    </Modal>
  )
}
