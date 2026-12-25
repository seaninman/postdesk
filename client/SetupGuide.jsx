import React, { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Bot, Check, ChevronRight, Globe2, FilePenLine, Plus } from 'lucide-react'
import { Mark } from './kit'
import './setup-guide.css'

const guideKey = 'postdesk.setupGuide'
const steps = ['Account', 'Agent', 'Draft']
const choices = [
  ['x', 'X API', 'Schedule and publish from each authorized handle. X may charge for API use.'],
  ['linkedin', 'LinkedIn', 'Connect a personal profile or company Page using a LinkedIn developer app.'],
  [
    'browser',
    'X in your browser',
    'Start without API keys. Check the active account and finish posting on X.',
  ],
]

// Keep only navigation state across a provider redirect. Account and key status
// always come from the authenticated workspace, never from browser storage.
export function useSetupGuide(state) {
  const [progress, change] = useState(() => {
    try {
      return sessionStorage.getItem(guideKey)
    } catch {
      return null
    }
  })
  const available = state?.live && !state.drafts.length
  const visible =
    available &&
    (progress === 'start' ||
      progress === 'draft' ||
      (!progress && !state.accounts.length && !state.removedBrowsers?.length))
  const step = !state?.accounts.length ? 1 : progress === 'draft' || state.agents.length ? 3 : 2
  useEffect(() => {
    if (!state?.live) return
    const next = !available ? null : visible && step === 1 ? 'start' : progress
    if (next !== progress) change(next)
    try {
      if (next) sessionStorage.setItem(guideKey, next)
      else sessionStorage.removeItem(guideKey)
    } catch {
      // The guide also works in memory if storage is disabled.
    }
  }, [state?.live, available, visible, step, progress])
  return { visible, available, step, change }
}

export function SetupGuide({ guide, state, open, newDraft, accountId }) {
  const { step, change } = guide
  const [choice, choose] = useState('x')
  const [profile, select] = useState(null)
  const [busy, wait] = useState(false)
  const destination = state.accounts.find((a) => a.id === (profile || accountId)) || state.accounts[0]
  return (
    <div className="guideScroll">
      <section className="setupGuide" aria-labelledby="setupHeading">
        <ol aria-label="Setup progress">
          {steps.map((label, index) => (
            <li
              key={label}
              aria-current={index + 1 === step ? 'step' : undefined}
              className={index < step ? 'reached' : ''}
            >
              <span>
                {index + 1 < step && (index !== 1 || state.agents.length) ? (
                  <Check size={15} aria-label="Complete" />
                ) : (
                  index + 1
                )}
              </span>
              {label}
            </li>
          ))}
        </ol>
        <h1 id="setupHeading" aria-live="polite">
          {step === 1
            ? 'Add your first account'
            : step === 2
              ? 'Who will write your drafts?'
              : 'Start your first draft'}
        </h1>
        {step === 1 && (
          <>
            <p>Choose where you want to post. You can add more accounts later.</p>
            <div className="guideChoices" role="group" aria-label="Connection method">
              {choices.map(([id, title, description]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={choice === id}
                  aria-label={'Choose ' + title}
                  aria-describedby={'setup-' + id}
                  onClick={() => choose(id)}
                >
                  <span className="guideIcon" aria-hidden="true">
                    {id === 'browser' ? <Globe2 size={20} /> : <Mark platform={id} size={20} />}
                  </span>
                  <span>
                    <strong>{title}</strong>
                    <small id={'setup-' + id}>{description}</small>
                  </span>
                  <span className="guideChoiceMark">{choice === id && <Check size={13} />}</span>
                </button>
              ))}
            </div>
            <div className="guideActions">
              <button
                className="btn primary"
                onClick={() =>
                  open('connect', {
                    platform: choice === 'linkedin' ? 'linkedin' : 'x',
                    method: choice === 'browser' ? 'browser' : 'api',
                  })
                }
              >
                Add account <ArrowRight size={15} />
              </button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <p>
              An agent can prepare drafts for the profiles you choose. You can also write everything
              yourself.
            </p>
            <div className="guideChoices">
              <button onClick={() => open('grant')}>
                <span className="guideIcon">
                  <Bot size={21} />
                </span>
                <span>
                  <strong>Set up an agent</strong>
                  <small>Create a draft-only key. You decide what gets published.</small>
                </span>
                <ChevronRight size={16} />
              </button>
              <button onClick={() => change('draft')}>
                <span className="guideIcon">
                  <FilePenLine size={20} />
                </span>
                <span>
                  <strong>Write it myself</strong>
                  <small>Skip this step and add an agent later in Settings.</small>
                </span>
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="guideActions">
              <button className="btn secondary" onClick={() => open('agents')}>
                View connection guides
              </button>
              <button className="blue" onClick={() => open('connect')}>
                <Plus size={14} />
                Add another account
              </button>
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <p>Choose the account to write for. Creating a draft won’t schedule or publish anything.</p>
            <label>
              Destination
              <select value={destination.id} onChange={(e) => select(Number(e.target.value))}>
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.platform === 'x'
                      ? 'X · ' + a.handle + (a.method === 'browser' ? ' · Browser' : ' · API')
                      : (a.page ? 'LinkedIn Page · ' : 'LinkedIn · ') + a.name}
                  </option>
                ))}
              </select>
            </label>
            {!!state.agents.length && (
              <div className="guideKeys">
                <Bot size={18} />
                <span>
                  Agent key created. Follow a{' '}
                  <button className="blue" onClick={() => open('agents')}>
                    connection guide
                  </button>{' '}
                  to finish linking your agent.
                </span>
              </div>
            )}
            {destination.method === 'browser' ? (
              <p>Check the active handle on X before posting. A browser profile stores a label only.</p>
            ) : (
              state.paused && (
                <p>
                  {state.deliveryLocked
                    ? 'API delivery is paused by your server.'
                    : 'API delivery is paused. You can enable it later in Settings.'}
                </p>
              )
            )}
            <div className="guideActions">
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  wait(true)
                  try {
                    await newDraft(null, destination.id)
                  } finally {
                    wait(false)
                  }
                }}
              >
                Create first draft <ArrowRight size={15} />
              </button>
              {!state.agents.length && (
                <button className="blue" onClick={() => change('start')}>
                  <ArrowLeft size={14} />
                  Agent options
                </button>
              )}
              <button className="blue" onClick={() => open('connect')}>
                <Plus size={14} />
                Add another account
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
