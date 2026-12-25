import React, { useState } from 'react'
import { Copy, Check, Download } from 'lucide-react'
import './agent-setup.css'

export function AgentSetup() {
  const [copied, show] = useState('')
  const [failed, fail] = useState(false)
  const endpoint = location.origin + '/v2/mcp'
  async function copy(value) {
    fail(false)
    try {
      await navigator.clipboard.writeText(value)
      show(value)
    } catch {
      fail(true)
    }
  }
  return (
    <section className="agentSetup">
      <h3>Connect an agent</h3>
      {Object.entries({
        'Hosted MCP': endpoint,
        'REST endpoint': location.origin + '/v2/social-sets',
      }).map(([name, value]) => (
        <div key={name}>
          <small>{name}</small>
          <div className="agentUrl">
            <code>{value}</code>
            <button aria-label={'Copy ' + name} onClick={() => copy(value)} type="button">
              {copied === value ? <Check size={15} /> : <Copy size={15} />}
            </button>
          </div>
        </div>
      ))}
      {failed && <small role="alert">Select the URL and copy it manually.</small>}
      <p>
        Use Streamable HTTP and the writer key as a bearer token. If Cloudflare Access protects this
        workspace, add its service headers too. Save credentials in your client’s secret fields.
      </p>
      <a className="btn secondary" href="/assets/postdesk-skill.zip" download="postdesk-skill.zip">
        <Download size={16} />
        Download agent skill
      </a>
      <small>
        Includes instructions for drafts, review requests and scheduling. Contains no credentials. The
        local stdio bridge is also available.
      </small>
    </section>
  )
}
