import React, { useState } from 'react'
import { DateTime } from 'luxon'
import { ChevronLeft, ChevronRight, Plus, Globe, Check, ArrowUpRight, Settings2 } from 'lucide-react'
import { acct, Avatar, icon, timing, label, fmt } from './kit'
export function Organization({ state, view, accountId, select, open, button, newDraft }) {
  const [offset, week] = useState(0)
  const today = DateTime.now().setZone(state.zone),
    first = today.startOf('week').plus({ weeks: offset })
  const accounts = state.accounts.filter((a) => !accountId || a.id === accountId)
  const filtered = state.drafts.filter(
    (d) =>
      !['archived', 'trashed'].includes(d.status) &&
      (!accountId || d.targets.some((t) => t.accountId === accountId)),
  )
  const slots = filtered
    .filter((d) => d.status === 'opened' || d.planAt || d.scheduledAt || d.postedAt)
    .sort((a, b) => timing(a).localeCompare(timing(b)))
  const plan = view === 'Plan'
  return (
    <section className="org column">
      <div className="toolbar">
        {button}
        <h2>{plan ? 'Plan' : 'Analyze'}</h2>
        <div className="grow" />
        <span className="muted zone">
          <Globe size={15} />
          {state.zone}
        </span>
        {plan && (
          <button className="btn secondary" onClick={() => open('slots')}>
            <Settings2 size={16} />
            Posting times
          </button>
        )}
      </div>
      <div className="orgbody">
        {plan ? (
          <>
            <div className="row week">
              <h2>
                {first.toFormat('MMM d')} – {first.plus({ days: 6 }).toFormat('MMM d, yyyy')}
              </h2>
              <div className="grow" />
              {icon(ChevronLeft, 'Previous week', () => week(offset - 1))}
              <button onClick={() => week(0)}>Today</button>
              {icon(ChevronRight, 'Next week', () => week(offset + 1))}
            </div>
            <div className="calendar">
              {Array.from({ length: 7 }, (_, i) => {
                const day = first.plus({ days: i }),
                  items = slots.filter(
                    (d) => fmt(timing(d), state.zone, 'yyyy-MM-dd') === day.toISODate(),
                  )
                return (
                  <div className={'calrow ' + (today.hasSame(day, 'day') ? 'today' : '')} key={i}>
                    <div className="daynum">
                      {day.toFormat('ccc')}
                      <b>{day.day}</b>
                    </div>
                    <div className="entries">
                      {items.map((d) => (
                        <button onClick={() => select(d)} key={d.id}>
                          <span>{fmt(timing(d), state.zone, 'h:mm a')}</span>
                          <b className="clip">{label(d)}</b>
                          {d.targets.map((t) => (
                            <Avatar key={t.accountId} a={acct(state, t.accountId)} size={23} badge />
                          ))}
                          <em>
                            {d.status === 'manual'
                              ? 'Confirm post'
                              : d.status === 'opened'
                                ? 'Opened on X'
                                : d.status === 'draft'
                                  ? 'Proposed'
                                  : !state.live && d.status === 'posted'
                                    ? 'Simulated'
                                    : d.status}
                          </em>
                        </button>
                      ))}
                      {!items.length && <span className="muted">No posts</span>}
                    </div>
                    {day.endOf('day') > today &&
                      icon(Plus, 'Plan for ' + day.toFormat('MMM d'), () =>
                        newDraft(
                          day.set({ hour: 12 }).toMillis() > Date.now()
                            ? day.set({ hour: 12 }).toUTC().toISO()
                            : today.plus({ minutes: 30 }).toUTC().toISO(),
                        ),
                      )}
                  </div>
                )
              })}
            </div>
          </>
        ) : (
          <>
            <h1>Publishing activity</h1>
            <p>
              {state.live ? 'Workspace delivery history' : 'Simulated activity from this demo'}. Network
              engagement is not collected.{' '}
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
                          (100 * posts) /
                            Math.max(1, filtered.filter((d) => d.status === 'posted').length) +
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
        )}
      </div>
    </section>
  )
}
