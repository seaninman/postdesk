import React, { useState } from 'react'
import { ArrowLeft, Bot, ChevronRight, Check, CodeXml, Copy, Download, Plus, Webhook } from 'lucide-react'
import { Webhooks } from './Webhooks'
import './agent-setup.css'

import grok from './icons/grokbot.svg?inline'
import claude from './icons/claudecode-color.svg?inline'
import cursor from './icons/cursor.svg?inline'
import skills from './icons/skills.svg?inline'
import mcp from './icons/mcp.svg?inline'

const methods = {
  grok: ['Grokbot', 'Copy a setup prompt for your bot', grok],
  claude: ['Claude Code', 'Set up a project with MCP', claude],
  cursor: ['Cursor', 'Connect your editor with MCP', cursor],
  skill: ['Agent skills', 'Download instructions for your agent', skills],
  mcp: ['Hosted MCP', 'Connect over Streamable HTTP', mcp],
  rest: ['REST API', 'Use scripts and automations', CodeXml],
  local: ['Local MCP', 'Run the Node.js stdio bridge', mcp],
  hooks: ['Webhooks', 'Send signed event notifications', Webhook],
}

function ConnectionIcon({ id }) {
  const Icon = methods[id][2]
  return (
    <span className={'connectionIcon brand-' + id} aria-hidden="true">
      {typeof Icon === 'string' ? <img alt="" src={Icon} width="28" height="28" /> : <Icon size={19} />}
    </span>
  )
}

export function WriterIcon({ name }) {
  const label = name.toLowerCase().replace(/[ _-]/g, '')
  const id =
    label === 'grokbot'
      ? 'grok'
      : label === 'claudecode'
        ? 'claude'
        : label === 'cursor'
          ? 'cursor'
          : null
  return id ? <ConnectionIcon id={id} /> : <Bot size={20} aria-hidden="true" />
}

export const guideTitle = (id) => methods[id][0]

export function AgentSetup({ open }) {
  return (
    <>
      <p>Choose how to connect. You can reuse an existing key for the same agent.</p>
      {Object.entries({
        Agents: ['grok', 'claude', 'cursor', 'skill'],
        Integrations: ['mcp', 'rest', 'local', 'hooks'],
      }).map(([title, keys]) => (
        <section className="connectionList" key={title}>
          <h3>{title}</h3>
          <div className="connectionGrid">
            {keys.map((id) => {
              const [name, description] = methods[id]
              return (
                <button
                  key={id}
                  type="button"
                  aria-label={name}
                  aria-describedby={'method-' + id}
                  onClick={() => open('agentGuide', id)}
                >
                  <ConnectionIcon id={id} />
                  <span>
                    <strong>{name}</strong>
                    <small id={'method-' + id}>{description}</small>
                  </span>
                  <ChevronRight size={14} />
                </button>
              )
            })}
          </div>
        </section>
      ))}
    </>
  )
}

function CopyBlock({ label, text }) {
  const [status, change] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      change('Copied')
    } catch {
      change('Select and copy the text below.')
    }
  }
  return (
    <div className="connectionSnippet">
      <div>
        <span aria-live="polite">{status}</span>
        <button type="button" onClick={copy}>
          {status === 'Copied' ? <Check size={15} /> : <Copy size={15} />}Copy {label}
        </button>
      </div>
      <code tabIndex={0}>{text}</code>
    </div>
  )
}

function config(id, access) {
  const env = (name) => '${' + (id === 'cursor' ? 'env:' : '') + name + '}'
  const entry =
    id === 'local'
      ? {
          command: 'node',
          args: ['/absolute/path/to/postdesk/server/mcp.mjs'],
          env: {
            POSTDESK_URL: location.origin,
            POSTDESK_TOKEN_FILE: '/run/secrets/postdesk-writer',
            ...(access && {
              POSTDESK_ACCESS_CLIENT_ID_FILE: '/run/secrets/access-id',
              POSTDESK_ACCESS_CLIENT_SECRET_FILE: '/run/secrets/access-secret',
            }),
          },
        }
      : {
          ...(id === 'claude' && { type: 'http' }),
          url: location.origin + '/v2/mcp',
          headers: {
            Authorization: 'Bearer ' + env('POSTDESK_TOKEN'),
            ...(access && {
              'CF-Access-Client-Id': env('POSTDESK_ACCESS_CLIENT_ID'),
              'CF-Access-Client-Secret': env('POSTDESK_ACCESS_CLIENT_SECRET'),
            }),
          },
        }
  return JSON.stringify({ mcpServers: { postdesk: entry } }, null, 2)
}

function grokPrompt() {
  return [
    'Connect to Postdesk using Streamable HTTP at ' + location.origin + '/v2/mcp.',
    'Reuse your existing Postdesk writer credentials for this workspace if available. Send Authorization: Bearer <writer key> on each request.',
    location.protocol === 'https:'
      ? 'If Cloudflare Access protects this API, also send CF-Access-Client-Id and CF-Access-Client-Secret from the service token for this workspace.'
      : '',
    'Use a private secrets card for missing credentials. Never request or display values in chat. Never forward credentials across redirects.',
    'If custom headers are unsupported, stop and explain which headers are unavailable. Keep any existing REST connection.',
    'Discover tools and call list_social_sets. Report the granted profiles and permissions. Check list_revision_requests for each profile and report the number of unique requests. Only read data. Do not create drafts, change permissions, schedule or publish.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function AgentGuide({ id, state, open }) {
  const [access, setAccess] = useState(() => {
    try {
      return (
        location.protocol === 'https:' &&
        !['grok', 'skill', 'hooks'].includes(id) &&
        sessionStorage.getItem('postdesk.accessHeaders') === 'yes'
      )
    } catch {
      return false
    }
  })
  const local = id === 'local',
    rest = id === 'rest',
    grok = id === 'grok'
  const configFile = id === 'cursor' ? '.cursor/mcp.json' : '.mcp.json'
  const https = location.protocol === 'https:'
  return (
    <div className="connectionGuide">
      <button type="button" className="blue backMethods" onClick={() => open('agents')}>
        <ArrowLeft size={15} />
        All connections
      </button>
      {id === 'skill' ? (
        <>
          <h3>Teach your agent the Postdesk workflow</h3>
          <p>
            The skill explains drafts, replies, revision requests and posting times. It contains no
            credentials and grants no permissions.
          </p>
          <a className="btn primary" href="/assets/postdesk-skill.zip" download="postdesk-skill.zip">
            <Download size={16} />
            Download agent skill
          </a>
          <ol>
            <li>Open the ZIP and review postdesk/SKILL.md.</li>
            <li>
              Import the ZIP in your agent or extract the postdesk folder into its skills directory.
            </li>
            <li>Connect through MCP or REST, then ask the agent to list its profiles.</li>
          </ol>
          <button className="btn secondary" onClick={() => open('agentGuide', 'mcp')}>
            Set up hosted MCP
          </button>
        </>
      ) : id === 'hooks' ? (
        <>
          <p>
            Notify a trusted HTTPS receiver about drafts, feedback and publishing across all workspace
            accounts. Verify each signature before acting on an event.
          </p>
          <a
            href="https://github.com/seaninman/postdesk/blob/main/docs/webhooks.md"
            target="_blank"
            rel="noreferrer"
          >
            Receiver setup and signature verification
          </a>
          {state.live ? <Webhooks /> : <p>Webhook delivery is unavailable in the demo.</p>}
        </>
      ) : (
        <>
          <h3>1. Choose a writer key</h3>
          <p>
            Use this agent’s saved key or create one with access to the profiles it needs. An existing key
            keeps its publishing permissions.
          </p>
          {state.accounts.length ? (
            <button className="btn secondary" onClick={() => open('grant', id)}>
              <Plus size={15} />
              New agent
            </button>
          ) : (
            <button className="btn secondary" onClick={() => open('accounts')}>
              Connect an account first
            </button>
          )}
          <h3>
            2.{' '}
            {grok
              ? 'Send this prompt to Grokbot'
              : rest
                ? 'Configure the request'
                : id === 'mcp'
                  ? 'Add a Streamable HTTP server'
                  : 'Configure the client'}
          </h3>
          {!https && (
            <p className="note">
              This address is for local clients. Remote agents need a trusted HTTPS workspace.
            </p>
          )}
          {https && !grok && (
            <label className="check">
              <input
                type="checkbox"
                checked={access}
                onChange={(e) => {
                  setAccess(e.target.checked)
                  try {
                    sessionStorage.setItem('postdesk.accessHeaders', e.target.checked ? 'yes' : 'no')
                  } catch {}
                }}
              />
              My API is protected by Cloudflare Access
            </label>
          )}
          {access && (
            <small>
              Use the service token for /v2/* on this workspace. Keep your personal login separate.
            </small>
          )}
          {grok ? (
            <>
              <p>
                Check that Grokbot can securely store custom headers. The prompt only asks it to verify
                access.
              </p>
              <CopyBlock label="prompt" text={grokPrompt()} />
            </>
          ) : rest || id === 'mcp' ? (
            <>
              <CopyBlock
                label="endpoint"
                text={location.origin + (rest ? '/v2/social-sets' : '/v2/mcp')}
              />
              <p>
                Set these headers in your client’s private settings. Replace the placeholders there. Never
                paste credentials into chat or forward them across redirects.
              </p>
              <CopyBlock
                key={String(access)}
                label="headers"
                text={
                  'Authorization: Bearer <writer key>' +
                  (access
                    ? '\nCF-Access-Client-Id: <service token ID>\nCF-Access-Client-Secret: <service token secret>'
                    : '')
                }
              />
              {!rest && (
                <p>
                  Use a client that supports custom headers. If it only offers browser sign-in, choose
                  Local MCP for a client that can run the stdio bridge.
                </p>
              )}
            </>
          ) : (
            <>
              {local ? (
                <p>
                  Install Node.js 22.19 or later and run npm ci in the Postdesk checkout. Add this server
                  to your MCP client. Replace the example paths with absolute paths to the bridge and
                  private credential files. Each file holds one value.
                </p>
              ) : (
                <p>
                  Merge this entry into {configFile} in a trusted project. Set POSTDESK_TOKEN
                  {access ? ', POSTDESK_ACCESS_CLIENT_ID and POSTDESK_ACCESS_CLIENT_SECRET' : ''} in the
                  client environment using your secret manager. Keep secret values out of the file.
                </p>
              )}
              <CopyBlock key={String(access)} label="configuration" text={config(id, access)} />
            </>
          )}
          <h3>3. Verify access</h3>
          <p>
            {rest
              ? 'Send a GET to the endpoint above.'
              : grok
                ? 'Review the profiles Grokbot reports.'
                : 'Ask the client to call list_social_sets.'}{' '}
            Check the handles and any automatic publishing grants before giving the agent work. This check
            does not post or refresh analytics.
          </p>
          {rest && (
            <a
              href="https://github.com/seaninman/postdesk/blob/main/docs/agents.md#rest"
              target="_blank"
              rel="noreferrer"
            >
              REST API reference
            </a>
          )}
        </>
      )}
    </div>
  )
}
