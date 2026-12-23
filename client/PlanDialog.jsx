import React, { useState } from 'react'
import { DateTime } from 'luxon'
import { acct, api, Avatar, empty, fmt, label, Modal, timing, PostMedia } from './kit'
import { FormatPreview, Finisher } from './FormatPreview'
import { localFormat, localMinute, reservations } from '../server/calendar.mjs'

export function canSwap(a, b, now) {
  return (
    a.id !== b.id &&
    timing(a) !== timing(b) &&
    [a, b].every(
      (d) =>
        !d.receipts.length &&
        Date.parse(d.status === 'scheduled' ? d.scheduledAt : d.status === 'draft' ? d.planAt : '') > now,
    )
  )
}

const stamp = (draft, zone) => fmt(timing(draft), zone, 'ccc, LLL d, yyyy · h:mm a ZZZZ')
const titleOf = (d) => (d.status === 'scheduled' ? 'Scheduled' : 'Planned')

export function Summary({ draft, other, state, zone, openEditor }) {
  return (
    <div className="planSummary">
      {openEditor && (
        <button className="clip blue" onClick={openEditor}>
          Open editor
        </button>
      )}
      <b>{label(draft)}</b>
      {other && (
        <div className="swapTimes">
          <small>
            {titleOf(draft)} · {stamp(draft, zone)}
          </small>
          <strong>New time · {stamp(other, zone)}</strong>
          {zone !== state.zone && (
            <small>
              {stamp(other, state.zone)} · {state.zone}
            </small>
          )}
        </div>
      )}
      {draft.targets.map((t) => {
        const a = acct(state, t.accountId)
        return (
          <div key={t.accountId}>
            <div className="row">
              <Avatar a={a} badge size={26} />
              <strong>{a.handle}</strong>
            </div>
            {t.replyTo && <small>Reply to post {t.replyTo}</small>}
            {t.quoteId && <small>Quote post {t.quoteId}</small>}
            {t.paidPartnership && <small>Paid partnership</small>}
            {t.madeWithAi && <small>Made with AI</small>}
            {t.mentions?.map((m) => (
              <small key={m.organizationId + m.name}>
                @{m.name} · LinkedIn Page {m.organizationId}
              </small>
            ))}
            {t.repostUrn && <small>Repost · {t.repostUrn}</small>}
            {t.posts.map((p, i) => (
              <div className="planText" key={i}>
                {!t.article && p.text}
                <PostMedia post={p} state={state} />
              </div>
            ))}
            <FormatPreview t={t} showBody />
            <Finisher t={t} />
          </div>
        )
      })}
      {!other && (draft.planAt || draft.scheduledAt) && (
        <small>Current time · {stamp(draft, zone)}</small>
      )}
    </div>
  )
}

// Keep both revisions fixed while the calendar refreshes in the background.
export default function PlanDialog({ entry, state, zone, close, notify, reload, select, remember }) {
  const { item, accounts, when: initial } = entry
  const [chosen, choose] = useState(item)
  const [other, setOther] = useState(entry.swap)
  const [when, setWhen] = useState(initial)
  const [account, setAccount] = useState(accounts[0]?.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [tags, setTags] = useState('')
  const options = entry.drafts.filter(
    (d) => d.status === 'draft' && !d.planAt && d.targets.some((t) => t.accountId === account),
  )
  const swaps = item
    ? entry.drafts
        .filter(
          (d) =>
            !state.launches?.some((l) => l.root === d.id) &&
            canSwap(item, d, entry.openedAt) &&
            d.targets.some((t) => accounts.some((a) => a.id === t.accountId)),
        )
        .sort((a, b) => timing(a).localeCompare(timing(b)))
    : []
  const scheduled = chosen?.status === 'scheduled'
  const affectsDelivery = scheduled || other?.status === 'scheduled'
  const dt = localMinute(when, zone)
  const at = dt?.toUTC().toISO()
  const blocked =
    (affectsDelivery && state.paused) ||
    (scheduled && (chosen.receipts.length > 0 || Date.parse(chosen.scheduledAt) <= Date.now()))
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
      if (other && !canSwap(chosen, other, Date.now()))
        throw new Error('Both times must still be in the future.')
      if (!remove && !other && !(dt && dt > DateTime.now()))
        throw new Error('Choose an unambiguous future time.')
      const body = chosen
        ? {
            id: chosen.id,
            version: chosen.version,
            ...(other
              ? { action: 'swap', otherId: other.id, otherVersion: other.version }
              : { action: 'move', at: remove ? null : at }),
          }
        : {
            action: 'create',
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
          }
      const { undo } = await api('/api/calendar', body)
      const message = other
        ? 'Post times swapped'
        : scheduled
          ? remove
            ? 'Schedule canceled'
            : 'Post rescheduled'
          : remove
            ? 'Planned date removed'
            : 'Draft planned · Awaiting approval'
      const detail =
        scheduled && remove
          ? 'Undo restores automatic delivery · ' + stamp(chosen, zone)
          : !chosen
            ? 'Undo keeps your draft without a planned date.'
            : affectsDelivery
              ? 'Undo restores the previous schedule.'
              : 'Undo restores the previous plan.'
      close()
      remember({ undo, message, detail, until: Date.now() + 60000 })
      await reload().catch(() => notify('Saved. Refresh to see the latest calendar.'))
    } catch (err) {
      setError(err.message)
      setBusy(false)
      if (err.status === 409) await reload().catch(() => {})
    }
  }
  return (
    <Modal
      title={
        other
          ? 'Review time swap'
          : scheduled
            ? 'Review schedule change'
            : item
              ? 'Change planned time'
              : 'Plan a draft'
      }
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
      {!!swaps.length && (
        <label>
          Swap times with
          <select
            disabled={busy}
            value={other?.id || ''}
            onChange={(e) => {
              setError('')
              setOther(swaps.find((d) => d.id === Number(e.target.value)))
            }}
          >
            <option value="">Choose a new time instead</option>
            {swaps.map((d) => (
              <option key={d.id} value={d.id}>
                {stamp(d, zone)} · {titleOf(d)} ·{' '}
                {d.targets.map((t) => acct(state, t.accountId).handle).join(', ')} · {label(d)}
              </option>
            ))}
          </select>
        </label>
      )}
      {chosen && (
        <Summary
          draft={chosen}
          other={other}
          state={state}
          zone={zone}
          openEditor={
            other || busy
              ? null
              : () => {
                  close()
                  select(chosen)
                }
          }
        />
      )}
      {other ? (
        <>
          <Summary draft={other} other={chosen} state={state} zone={zone} />
          <p>
            Only the times change. Each post keeps its accounts and approval status. Planned drafts stay
            unpublished.
          </p>
          {affectsDelivery && (
            <p className="note">
              {state.paused
                ? 'Publishing is paused. Scheduled posts cannot be swapped.'
                : state.live
                  ? 'Scheduled posts will publish automatically at their new times. API charges may apply.'
                  : 'Only the demo schedule will change.'}
            </p>
          )}
        </>
      ) : (
        <>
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
        </>
      )}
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
        {other
          ? 'Confirm time swap'
          : scheduled
            ? 'Confirm reschedule'
            : chosen
              ? 'Plan draft'
              : 'Create planned draft'}
      </button>
      {item && !other && (
        <button className="btn secondary full" disabled={busy} onClick={() => submit(true)}>
          {scheduled ? 'Unschedule' : 'Remove planned date'}
        </button>
      )}
    </Modal>
  )
}
