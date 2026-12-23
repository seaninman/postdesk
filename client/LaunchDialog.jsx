import React, { useState } from 'react'
import { DateTime } from 'luxon'
import { X } from 'lucide-react'
import { acct, api, fmt, icon, label, Modal } from './kit'
import { localFormat, localMinute } from '../server/calendar.mjs'
import { Summary } from './PlanDialog'

const typeNames = {
  post: 'Publish post',
  quote: 'Quote the original on X',
  manual: 'Prepare a manual X quote',
}
const validDelay = (v) => v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 10080
const revision = ({ id, version }) => ({ id, version })

export default function LaunchDialog({ state, root, zone, close, complete }) {
  // Pin every review field and version while the app polls for changes.
  const [snapshot] = useState(state)
  const links = snapshot.launches || []
  const roots = [...new Set(links.map((link) => link.root))]
  const find = (id) => snapshot.drafts.find((d) => d.id === id)
  const account = (t) => acct(snapshot, t.accountId)
  const apiDraft = (d) => d.targets.every((t) => account(t).method !== 'browser')
  const describe = (d) => d.targets.map((t) => account(t).handle).join(' + ') + ' · ' + label(d)
  const choices = snapshot.drafts.filter((d) => d.status === 'draft')
  const [active, choose] = useState(root)
  const [source, select] = useState(root)
  const original = find(source)
  const [pending, setPending] = useState([])
  const items = active
    ? links.filter((l) => l.root === active).map((l) => ({ ...l, id: l.child }))
    : pending
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const initial = (d) => {
    const proposed = d?.scheduledAt || d?.planAt
    return proposed && Date.parse(proposed) > Date.now()
      ? fmt(proposed, zone, localFormat)
      : DateTime.now().setZone(zone).plus({ hours: 1 }).toFormat(localFormat)
  }
  const [when, setWhen] = useState(() => initial(original))
  const start = localMinute(when, zone)
  const pick = (id, existing) => {
    fail('')
    choose(existing && id ? id : null)
    select(id)
    setWhen(initial(find(id)))
    setPending([])
  }
  const occupied = new Set(
    [original, ...items.map(({ id }) => find(id))].flatMap(
      (d) => d?.targets.map((t) => t.accountId) || [],
    ),
  )
  const quoteKind = (d) => {
    const [t] = d.targets
    if (
      !original?.targets.some((v) => account(v).platform === 'x') ||
      d.targets.length !== 1 ||
      account(t).platform !== 'x' ||
      t.replyTo ||
      t.quoteId ||
      t.poll ||
      t.article ||
      t.replySettings ||
      t.finisher ||
      t.posts.length !== 1 ||
      t.posts[0].mediaIds.length
    )
      return null
    return apiDraft(d) && (!snapshot.live || snapshot.quotes) ? 'quote' : 'manual'
  }
  const available = choices.filter(
    (d) => d.targets.every((t) => !occupied.has(t.accountId)) && (apiDraft(d) || quoteKind(d)),
  )
  const update = (id, patch) =>
    setPending(items.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  const held = active && original.status !== 'scheduled'
  const submit = async (cancel = false) => {
    if (busy) return
    if (!cancel && !(start && start > DateTime.now())) return fail('Choose an unambiguous future time.')
    work(true)
    try {
      await api('/api/calendar', {
        action: cancel ? 'cancelLaunch' : active ? 'moveLaunch' : 'launch',
        confirm: true,
        ...revision(original),
        at: start?.toUTC().toISO(),
        links: active
          ? undefined
          : pending.map(({ id, kind, delay }) => ({
              ...revision(find(id)),
              kind,
              delay: delay === '' ? null : Number(delay),
            })),
      })
      complete(cancel ? 'Launch canceled' : active ? 'Launch moved' : 'Launch scheduled')
    } catch (err) {
      work(false)
      fail(err.message)
    }
  }
  return (
    <Modal wide title="Coordinated launch" close={() => !busy && close()}>
      <div className="launchEditor">
        {roots.length > 0 && (
          <label>
            Manage launch
            <select value={active || ''} onChange={(e) => pick(Number(e.target.value), true)}>
              <option value="">New launch</option>
              {roots.map((id) => (
                <option value={id} key={id}>
                  {describe(find(id))} · {find(id).status}
                </option>
              ))}
            </select>
          </label>
        )}
        {!active && (
          <>
            <p>
              Choose an original and up to seven follow-ups. Use a different profile for each draft.
              Delays start when all original posts are delivered.
            </p>
            <label>
              Original draft
              <select value={source || ''} onChange={(e) => pick(Number(e.target.value), false)}>
                <option value="">Choose an API draft</option>
                {choices.filter(apiDraft).map((d) => (
                  <option value={d.id} key={d.id}>
                    {describe(d)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {original && (
          <>
            <Summary draft={original} state={snapshot} zone={zone} />
            {held ? (
              <p role="alert">
                Original status · {original.status}. Check the delivery record. Follow-ups are on hold.
              </p>
            ) : (
              <label>
                Start time · {zone}
                <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
              </label>
            )}
            {items.map(({ id, kind, delay }, i) => {
              const d = find(id)
              const quote = quoteKind(d)
              return (
                <section key={id} className="launchItem">
                  <div className="row">
                    <b className="grow">Follow-up {i + 1}</b>
                    {!active &&
                      icon(X, 'Remove follow-up ' + (i + 1), () =>
                        setPending(items.filter((item) => item.id !== id)),
                      )}
                  </div>
                  <div className="launchFields">
                    <label>
                      Action
                      <select
                        disabled={!!active}
                        value={kind}
                        onChange={(e) => update(id, { kind: e.target.value })}
                      >
                        {Object.keys(typeNames)
                          .filter(
                            (key) =>
                              key === kind || (!active && (key === 'post' ? apiDraft(d) : key === quote)),
                          )
                          .map((key) => (
                            <option key={key} value={key}>
                              {typeNames[key]}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Delay (minutes)
                      <input
                        type="number"
                        min="0"
                        max="10080"
                        disabled={!!active}
                        value={delay}
                        onChange={(e) => update(id, { delay: e.target.value })}
                      />
                    </label>
                  </div>
                  {!validDelay(delay) && <p role="alert">Use 0 to 10,080 whole minutes.</p>}
                  {!held && start && validDelay(delay) && (
                    <small>
                      Estimated · {start.plus({ minutes: Number(delay) }).toFormat('LLL d, h:mm a ZZZZ')}
                    </small>
                  )}
                  {kind === 'manual' && (
                    <p>
                      This quote stays in Drafts. At the planned time, open it and choose Quote on X.
                      Automatic X quotes require Enterprise access.
                    </p>
                  )}
                  {kind === 'quote' && (
                    <p>
                      Quote the first X post after delivery. If API access is unavailable at that point,
                      the quote stays in Drafts.
                    </p>
                  )}
                  <Summary draft={d} state={snapshot} zone={zone} />
                </section>
              )
            })}
            {!active && items.length < 7 && (
              <label>
                Add follow-up
                <select
                  value=""
                  onChange={(e) => {
                    const d = find(Number(e.target.value))
                    if (d)
                      setPending([
                        ...items,
                        { id: d.id, kind: apiDraft(d) ? 'post' : 'manual', delay: 15 },
                      ])
                  }}
                >
                  <option value="">Choose another draft</option>
                  {available.map((d) => (
                    <option key={d.id} value={d.id}>
                      {describe(d)}
                    </option>
                  ))}
                </select>
                {!available.length && (
                  <small>Create another draft in Write using a different profile.</small>
                )}
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            {!held && (
              <>
                <p>
                  {state.paused
                    ? 'Publishing is paused.'
                    : state.live
                      ? 'Approving schedules automatic delivery except for manual quotes. X API posts can use credits.'
                      : 'Simulation only. No posts will be sent.'}
                </p>
                <button
                  className="btn primary full"
                  disabled={
                    busy ||
                    state.paused ||
                    !items.length ||
                    !start ||
                    items.some((item) => !validDelay(item.delay))
                  }
                  onClick={() => submit()}
                >
                  {active ? 'Move entire launch' : 'Approve and schedule launch'}
                </button>
              </>
            )}
            {active && original.status !== 'sending' && (
              <>
                <p>
                  Cancel to return waiting drafts to Write. Existing receipts and failed delivery records
                  stay in place.
                </p>
                <button className="btn secondary full" disabled={busy} onClick={() => submit(true)}>
                  Cancel launch
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
