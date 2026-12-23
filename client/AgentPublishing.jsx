import React, { useState } from 'react'
import { api, Avatar } from './kit'

export function AgentPublishing({ agent, state, action, busy, run, reload, open, notify }) {
  const [selected, select] = useState(null)
  const [limit, setLimit] = useState('1')
  const [confirmed, confirm] = useState(false)
  const members = state.accounts.filter((a) => a.platform === 'linkedin' && a.method === 'api')
  const accounts = state.accounts.filter((a) => a.platform === 'x' && agent.accountIds.includes(a.id))
  const changeAccess = async (account, enabled) => {
    await api('/api/linkedin-drafts', { id: agent.id, accountId: account.id, enabled, confirm: true })
    await reload()
    open('agents')
    notify(enabled ? 'LinkedIn draft access granted' : 'LinkedIn draft access removed')
  }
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
      {members.length > 0 && (
        <>
          <h3>LinkedIn drafts</h3>
          <p>
            <strong>{agent.name}</strong> can prepare drafts for selected profiles and Pages. You approve
            every LinkedIn post.
          </p>
          {members.map((member) => {
            const allowed = agent.accountIds.includes(member.id)
            const last = allowed && agent.accountIds.length === 1
            return (
              <React.Fragment key={member.id}>
                <div className="accountrow">
                  <Avatar a={member} size={32} badge />
                  <div className="grow">
                    <strong>{member.page ? member.handle : member.name}</strong>
                    <small>
                      {allowed ? 'Draft only' : 'No access'} · ID {member.id}
                    </small>
                  </div>
                  <button
                    className="btn"
                    disabled={busy || last || selected?.id === member.id}
                    onClick={() => select(member)}
                  >
                    {allowed ? 'Remove access' : 'Allow drafts'}
                  </button>
                </div>
                {last && <small>Revoke the key to remove its last account.</small>}
                {selected?.id === member.id && (
                  <>
                    <p>
                      {allowed
                        ? 'Existing drafts will stay in your workspace.'
                        : 'Anyone with this key can create drafts, edit its own drafts and suggest times for this profile.'}
                    </p>
                    {action(
                      (allowed ? 'Remove draft access for ' : 'Grant draft access for ') +
                        (member.page ? member.handle : member.name),
                      () => changeAccess(member, !allowed),
                    )}
                  </>
                )}
              </React.Fragment>
            )
          })}
        </>
      )}
      {accounts.length > 0 && (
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
            const eligible = account.method === 'api'
            return (
              <div key={account.id} className={'accountrow' + (cap ? ' blue' : '')}>
                <Avatar a={account} size={32} badge />
                <div className="grow">
                  <strong>{account.handle}</strong>
                  <small>
                    {eligible ? 'X API' : 'Browser'} · ID {account.id}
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
                Use the existing key. Check the handle and ID in <code>GET /v2/social-sets</code> first.
                Only send original posts to accounts with <code>auto_publish</code> enabled and unpaused.
              </p>
              <p>
                For immediate delivery, include <code>"publish_at": "now"</code> and a unique{' '}
                <code>Idempotency-Key</code> on the draft request, or use <code>publish_x_post</code> over
                MCP. Check for <code>posted</code> before reporting success. Reuse the key on retries.
              </p>
            </details>
          )}
          {selected?.platform === 'x' ? (
            <>
              <h3>Auto-publish to {selected.handle}</h3>
              <p>
                Only explicit requests for a single original X post can publish immediately. Replies,
                quotes, threads and schedules still need review.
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
              Turning off auto-publish returns pending automatic posts to Drafts. A send already in
              progress can finish.
            </p>
          )}
        </>
      )}
      <button className="btn full" disabled={busy} onClick={() => open('agents')}>
        Back to agents
      </button>
    </>
  )
}
