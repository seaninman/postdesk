import React, { useEffect, useState } from 'react'
import { ChevronDown, Webhook } from 'lucide-react'
import { api } from './kit'
import './webhooks.css'

const labels = {
  drafts: 'New drafts',
  comments: 'Comments and revision requests or proposals',
  publishing: 'Published posts, failures and uncertain delivery',
}

function Settings() {
  const [info, show] = useState(null),
    [selected, select] = useState([]),
    [confirm, request] = useState(null)
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const apply = (result) => {
    show(result)
    select(result.topics)
    request(null)
  }
  useEffect(() => {
    let live = true
    api('/api/webhooks')
      .then((result) => {
        if (live) apply(result)
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [])
  async function change(payload) {
    wait(true)
    fail('')
    try {
      apply(await api('/api/webhooks', payload))
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const enabled = !!info?.topics.length
  return (
    <div className="hookSettings">
      {error && (
        <p role="alert" className="red">
          {error}
        </p>
      )}
      {!info && !error && <p>Loading settings…</p>}
      {info && !info.configured && (
        <>
          <strong>Webhooks are off</strong>
          <p>
            Configure <code>POSTDESK_WEBHOOK_URL</code> and <code>POSTDESK_WEBHOOK_SECRET</code> privately
            on the server, then return here to choose events.
          </p>
        </>
      )}
      {info?.configured && (
        <>
          <p>
            <strong>{enabled ? 'On' : 'Off'}</strong> · {info.host}
          </p>
          <small>
            Signed events cover every account in this workspace. They contain IDs, draft version, event
            type and time. Text and media stay private.
          </small>
          {Object.entries(labels).map(([key, label]) => (
            <label className="check" key={key}>
              <input
                type="checkbox"
                disabled={busy || !!confirm}
                checked={selected.includes(key)}
                onChange={(e) =>
                  select(e.target.checked ? [...selected, key] : selected.filter((t) => t !== key))
                }
              />
              {label}
            </label>
          ))}
          {enabled && (
            <>
              <p className="hookStats">
                {info.pending} pending · {info.delivered} delivered · {info.failed} failed ·{' '}
                {info.dropped} dropped
              </p>
              {info.last && (
                <small>
                  Last attempt · {new Date(info.last.at).toLocaleString()} · {info.last.result}
                  {info.last.code ? ' · HTTP ' + info.last.code : ''}
                </small>
              )}
            </>
          )}
          {confirm ? (
            <div className="note">
              {confirm.length ? (
                <p>
                  Send future events to {info.host} for{' '}
                  {confirm.map((key) => labels[key].toLowerCase()).join(', ')}?
                </p>
              ) : (
                <p>Stop sending events to {info.host}?</p>
              )}
              {enabled && (
                <p>
                  This clears pending events and delivery totals. Requests already sent cannot be
                  recalled.
                </p>
              )}
              <div className="hookActions">
                <button
                  type="button"
                  className="btn secondary"
                  disabled={busy}
                  onClick={() => request(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => change({ topics: confirm, revision: info.revision, confirm: true })}
                >
                  {busy ? 'Saving…' : 'Confirm'}
                </button>
              </div>
            </div>
          ) : (
            <div className="hookActions">
              <button type="button" className="btn secondary" disabled={busy} onClick={() => change()}>
                Refresh status
              </button>
              {enabled && (
                <button type="button" className="btn red" disabled={busy} onClick={() => request([])}>
                  Turn off
                </button>
              )}
              <button
                type="button"
                className="btn primary"
                disabled={
                  busy ||
                  !selected.length ||
                  (selected.length === info.topics.length &&
                    selected.every((t) => info.topics.includes(t)))
                }
                onClick={() => request(selected)}
              >
                {enabled ? 'Save events' : 'Enable webhooks'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
export function Webhooks() {
  const [open, expand] = useState(false)
  return (
    <section className="agentHooks">
      <button type="button" className="accountrow" aria-expanded={open} onClick={() => expand(!open)}>
        <Webhook size={17} />
        <span className="grow">Webhooks</span>
        <ChevronDown size={15} />
      </button>
      {open && <Settings />}
    </section>
  )
}
