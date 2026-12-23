import React, { useState } from 'react'
import { api, Avatar } from './kit'

export function AgentPublishing({ agent, state, action, busy, run, reload, open, notify }) {
  const [selected, select] = useState(null)
  const [limit, setLimit] = useState('1')
  const [confirmed, confirm] = useState(false)
  const accounts = state.accounts.filter((a) => agent.accountIds.includes(a.id))
  const save = async (account, cap) => {
    const { cancelled } = await api('/api/agent-publishing', {
      id: agent.id,
      accountId: account.id,
      cap,
      confirm: confirmed,
    })
    await reload()
    open('agents')
    notify(
      cap
        ? 'Auto-publish enabled for ' + account.handle
        : 'Auto-publish off' + (cancelled ? ' · Returned to drafts: ' + cancelled : ''),
    )
  }
  return (
    <>
      <p>
        Choose where <strong>{agent.name}</strong> can publish without review. Ordinary draft requests
        always stay in Drafts.
      </p>
      {state.paused && (
        <div className="note">
          API delivery is paused. Automatic requests will be rejected until you enable delivery.
        </div>
      )}
      {accounts.map((account) => {
        const cap = agent.autoPublish?.[account.id]
        const eligible = account.platform === 'x' && account.method === 'api'
        return (
          <div key={account.id} className={'accountrow' + (cap ? ' blue' : '')}>
            <Avatar a={account} size={32} badge />
            <div className="grow">
              <strong>{account.handle}</strong>
              <small>
                {eligible ? 'X API' : account.platform === 'linkedin' ? 'LinkedIn' : 'Browser'} · ID{' '}
                {account.id}
              </small>
              <small>{cap ? 'Auto-publish · ' + cap + ' per 24h' : 'Draft only'}</small>
            </div>
            {eligible &&
              (cap ? (
                <button className="red" disabled={busy} onClick={() => run(() => save(account, 0))}>
                  Turn off
                </button>
              ) : (
                <button
                  className="btn"
                  disabled={busy || selected?.id === account.id}
                  onClick={() => {
                    select(account)
                    confirm(false)
                    setLimit('1')
                  }}
                >
                  Set up
                </button>
              ))}
          </div>
        )
      })}
      {Object.keys(agent.autoPublish || {}).length > 0 && (
        <details>
          <summary>Instructions for your bot</summary>
          <p>
            Use the existing key. Check the handle and ID in <code>GET /v2/social-sets</code> first. Only
            send original posts to accounts with <code>auto_publish</code> enabled and unpaused.
          </p>
          <p>
            For immediate delivery, include <code>"publish_at": "now"</code> and a unique{' '}
            <code>Idempotency-Key</code> on the draft request, or use <code>publish_x_post</code> over
            MCP. Check for <code>posted</code> before reporting success. Reuse the key on retries.
          </p>
        </details>
      )}
      {selected ? (
        <>
          <h3>Auto-publish to {selected.handle}</h3>
          <p>
            Only explicit requests for a single original X post can publish immediately. Replies, quotes,
            threads and schedules still need review.
          </p>
          <label>
            Maximum posts per rolling 24 hours
            <input
              type="number"
              min={1}
              max={25}
              step={1}
              value={limit}
              onChange={(e) => {
                setLimit(e.target.value)
                confirm(false)
              }}
            />
          </label>
          <div className="note warn">
            Anyone with this key can post publicly to {selected.handle} and spend X credits. Links can
            cost more. This limit counts requests accepted for delivery, including failed sends.
          </div>
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
            Allow {agent.name} to publish to {selected.handle} without my review
          </label>
          {action(
            'Enable auto-publish',
            () => save(selected, Number(limit)),
            !confirmed || !Number.isInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 25,
          )}
        </>
      ) : (
        <p>
          Turning off auto-publish returns pending automatic posts to Drafts. A send already in progress
          can finish.
        </p>
      )}
      <button className="btn full" disabled={busy} onClick={() => open('agents')}>
        Back to agents
      </button>
    </>
  )
}
