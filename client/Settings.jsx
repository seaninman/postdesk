import React from 'react'
import {
  SlidersHorizontal,
  UsersRound,
  CalendarClock,
  ChartNoAxesCombined,
  Send,
  Bot,
  ChevronRight,
  Globe2,
  LogOut,
  SunMoon,
} from 'lucide-react'
import { Appearance } from './Appearance'
import { api, Mark } from './kit'
import './settings.css'

const XIcon = ({ size }) => (
  <span className="networkIcon" aria-hidden="true">
    <Mark size={size} />
  </span>
)
const LinkedInIcon = ({ size }) => (
  <span className="networkIcon" aria-hidden="true">
    <Mark platform="linkedin" size={size} />
  </span>
)

const groups = [
  [
    'Workspace',
    [
      ['settings', 'General', SlidersHorizontal],
      ['accounts', 'Accounts', UsersRound],
      ['slots', 'Posting times', CalendarClock],
      ['budget', 'X analytics', ChartNoAxesCombined, true],
      ['delivery', 'API delivery', Send, true],
    ],
  ],
  [
    'Connections',
    [
      ['agents', 'Agents & integrations', Bot],
      ['xapp', 'X API setup', XIcon, true],
      ['linkedinApp', 'LinkedIn setup', LinkedInIcon, true],
    ],
  ],
]
export function settingsSection(kind) {
  if (['agentGuide', 'agentPublishing', 'grant', 'revoke'].includes(kind)) return 'agents'
  return groups.some(([, items]) => items.some(([id]) => id === kind)) ? kind : null
}

export function SettingsNav({ section, open, state, busy }) {
  const sections = groups.map(([label, items]) => [
    label,
    items.filter(([, , , live]) => !live || state.live),
  ])
  return (
    <div className="settingsMenu">
      <div className="settingsBrand">
        <img src="/icon.svg" alt="" width="24" height="24" />
        Settings
      </div>
      <div role="navigation" aria-label="Settings sections">
        {sections.map(([label, items]) => (
          <div key={label}>
            <strong>{label}</strong>
            {items.map(([id, name, Icon]) => (
              <button
                type="button"
                key={id}
                aria-current={section === id ? 'page' : undefined}
                disabled={busy}
                onClick={() => open(id)}
              >
                <Icon size={16} />
                {name}
              </button>
            ))}
          </div>
        ))}
      </div>
      <select
        aria-label="Settings section"
        value={section}
        disabled={busy}
        onChange={(e) => open(e.target.value)}
      >
        {sections.map(([label, items]) => (
          <optgroup key={label} label={label}>
            {items.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <small className="settingsStatus">
        <span className={'dot ' + (state.live && !state.paused ? 'live' : '')} />
        {state.live ? (state.paused ? 'API paused' : 'API enabled') : 'Demo workspace'}
      </small>
    </div>
  )
}

export function GeneralSettings({ state, open, busy, run }) {
  return (
    <div className="generalSettings">
      <p>Manage this workspace and how Postdesk looks on this device.</p>
      <h3>Preferences</h3>
      <div className="prefGroup">
        <div>
          <SunMoon size={18} />
          <Appearance />
        </div>
        <div>
          <Globe2 size={18} />
          Time zone<span>{state.zone}</span>
        </div>
      </div>
      <h3>Workspace</h3>
      <div className="prefGroup">
        {[
          [
            'accounts',
            UsersRound,
            'Social accounts',
            state.accounts.length === 1 ? '1 profile' : state.accounts.length + ' profiles',
          ],
          [
            'agents',
            Bot,
            'Agent access',
            state.agents.length === 1 ? '1 key' : state.agents.length + ' keys',
          ],
          ...(state.live
            ? [
                ['delivery', Send, 'API delivery', state.paused ? 'Paused' : 'Enabled'],
                ['budget', ChartNoAxesCombined, 'X analytics', 'Daily limit & refresh'],
              ]
            : []),
        ].map(([id, Icon, name, value]) => (
          <button key={id} disabled={busy} onClick={() => open(id)}>
            <Icon size={18} />
            {name}
            <span>{value}</span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
      {state.live ? (
        <button
          className="btn secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await api('/api/logout', {})
              location.reload()
            })
          }
        >
          <LogOut size={15} />
          Sign out
        </button>
      ) : (
        <p>Demo profiles simulate publishing. No posts leave this workspace.</p>
      )}
    </div>
  )
}
