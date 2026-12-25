import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createMcpServer, failures, result } from './mcp-tools.mjs'

export function apiOrigin(raw = 'http://127.0.0.1:4317') {
  const url = new URL(raw)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('POSTDESK_URL must be an origin.')
  if (url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1'
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('Use HTTPS or loopback HTTP for POSTDESK_URL.')
  return url.origin
}

export function makeMcp({ token, origin, access, fetchImpl = fetch }) {
  const base = apiOrigin(origin)
  if (access && (!base.startsWith('https://') || !access.id || !access.secret))
    throw new Error('Cloudflare Access requires HTTPS and both service token files.')
  async function request(path, { method = 'GET', query = {}, body, key } = {}) {
    const url = new URL(path, base)
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value))
    }
    const headers = { Authorization: `Bearer ${token}` }
    if (access) {
      headers['CF-Access-Client-Id'] = access.id
      headers['CF-Access-Client-Secret'] = access.secret
    }
    if (body) headers['Content-Type'] = 'application/json'
    if (key) headers['Idempotency-Key'] = key
    try {
      const response = await fetchImpl(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      })
      if (!response.ok)
        return result(
          `HTTP ${response.status}. ${failures[response.status] ?? 'Check the server.'}`,
          true,
        )
      return result(JSON.stringify(await response.json()))
    } catch {
      return result(
        'Could not verify the result. Check the server before retrying. Reuse the original key on create.',
        true,
      )
    }
  }
  return createMcpServer(request)
}

async function credential(path) {
  const value = (await readFile(path, 'utf8')).trim()
  if (!/^[\x21-\x7e]{1,4096}$/.test(value)) throw new Error('Invalid credential file.')
  return value
}

export async function mcpOptions(env) {
  const origin = apiOrigin(env.POSTDESK_URL)
  const token = await credential(env.POSTDESK_TOKEN_FILE)
  const id = env.POSTDESK_ACCESS_CLIENT_ID_FILE
  const secret = env.POSTDESK_ACCESS_CLIENT_SECRET_FILE
  if (id == null && secret == null) return { origin, token }
  if (!origin.startsWith('https://') || !id || !secret)
    throw new Error('Cloudflare Access requires HTTPS and both service token files.')
  return { origin, token, access: { id: await credential(id), secret: await credential(secret) } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mcp = makeMcp(await mcpOptions(process.env))
    await mcp.connect(new StdioServerTransport())
  } catch {
    console.error(
      'Could not start Postdesk MCP. Check POSTDESK_URL, POSTDESK_TOKEN_FILE and any Cloudflare Access files.',
    )
    process.exitCode = 1
  }
}
