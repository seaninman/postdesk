import React from 'react'
import { Check, ArrowUpRight } from 'lucide-react'
import { Avatar, timing, label, fmt } from './kit'
export function PublishingActivity({ state, accountId, select }) {
  const accounts = state.accounts.filter((a) => !accountId || a.id === accountId)
  const filtered = state.drafts.filter(
    (d) =>
      !['archived', 'trashed'].includes(d.status) &&
      (!accountId || d.targets.some((t) => t.accountId === accountId)),
  )
  const slots = filtered
    .filter((d) => d.status === 'opened' || d.planAt || d.scheduledAt || d.postedAt)
    .sort((a, b) => timing(a).localeCompare(timing(b)))
  return (
    <>
      <h1>Publishing activity</h1>
      <p>
        {state.live ? 'Workspace delivery history' : 'Simulated activity from this demo'}.{' '}
        {filtered.some((d) => d.status === 'opened') &&
          'Unverified X replies are excluded from delivery counts.'}
      </p>
      <div className="numbers">
        {['draft', 'scheduled', 'posted', 'failed'].map((s, i) => (
          <div key={s}>
            <span>
              {['Drafts', 'Scheduled', state.live ? 'Posted' : 'Simulated', 'Needs attention'][i]}
            </span>
            <b>
              {
                filtered.filter(
                  (d) =>
                    d.status === s ||
                    (i === 3 && d.status === 'manual') ||
                    (i === 3 && d.status === 'uncertain'),
                ).length
              }
            </b>
          </div>
        ))}
      </div>
      <h3>Posts by account</h3>
      {accounts.map((a) => {
        const posts = filtered.filter(
          (d) => d.status === 'posted' && d.targets.some((t) => t.accountId === a.id),
        ).length
        return (
          <div className="accountrow" key={a.id}>
            <Avatar a={a} badge />
            {a.handle}
            <div className="grow" />
            <div className="bar">
              <div
                style={{
                  width:
                    (100 * posts) / Math.max(1, filtered.filter((d) => d.status === 'posted').length) +
                    '%',
                }}
              />
            </div>
            <strong>{posts}</strong>
          </div>
        )
      })}
      <h3>Recent deliveries</h3>
      {[...slots]
        .reverse()
        .filter((d) => d.status === 'posted')
        .slice(0, 10)
        .map((d) => (
          <button className="accountrow" key={d.id} onClick={() => select(d)}>
            <Check size={17} />
            <span className="clip">{label(d)}</span>
            <div className="grow" />
            <small>{fmt(d.postedAt, state.zone)}</small>
            <ArrowUpRight size={16} />
          </button>
        ))}
    </>
  )
}
