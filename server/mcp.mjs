import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { createSchema, patchSchema, statuses, keySchema } from './agents.mjs'

const id = z.number().int().positive()
const paging = {
  limit: id.max(50).optional(),
  offset: z.number().int().nonnegative().optional(),
}
const range = {
  start_date: z.iso.date().optional(),
  end_date: z.iso.date().optional(),
}
const set = '/v2/social-sets'
const list = (sid) => `${set}/${sid}/drafts`
const entry = (sid, did) => `${list(sid)}/${did}`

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

const failures = {
  400: 'Check the request body.',
  401: 'Check the agent key or ask the owner about revocation.',
  403: 'Check account grants and attachment ownership. Agents cannot publish.',
  404: 'Draft or account unavailable.',
  409: 'Check the current version, status, and idempotency key before retrying.',
  413: 'Reduce the request size.',
  422: 'Check the post fields, dates, disclosures, and destination IDs.',
  429: 'Too many requests. Try again later.',
}

function result(text, isError = false) {
  return { isError, content: [{ type: 'text', text }] }
}

export function makeMcp({ token, origin, fetchImpl = fetch }) {
  const base = apiOrigin(origin)
  const mcp = new McpServer({ name: 'postdesk', version: '0.3.0' })
  async function request(path, { method = 'GET', query = {}, body, key } = {}) {
    const url = new URL(path, base)
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value))
    }
    const headers = { Authorization: `Bearer ${token}` }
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
  function tool(name, description, fields, readOnly, run) {
    mcp.registerTool(
      name,
      {
        description,
        inputSchema: z.strictObject(fields),
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      run,
    )
  }
  tool('list_social_sets', 'List granted accounts and their local numeric IDs.', paging, true, (params) =>
    request(set, { query: params }),
  )
  tool(
    'list_drafts',
    "List this agent's drafts by account and optional status.",
    { social_set_id: id, status: statuses.optional(), ...paging },
    true,
    ({ social_set_id, ...query }) => request(list(social_set_id), { query }),
  )
  tool(
    'get_draft',
    'Read a draft, including current version and platform text.',
    { social_set_id: id, draft_id: id },
    true,
    ({ social_set_id, draft_id }) => request(entry(social_set_id, draft_id)),
  )
  tool(
    'get_queue',
    "Read this agent's proposed and approved posts by inclusive UTC dates. A plan never auto-publishes.",
    { social_set_id: id, ...range },
    true,
    ({ social_set_id, ...query }) => request(`${set}/${social_set_id}/queue`, { query }),
  )
  tool(
    'create_draft',
    'Submit for owner review. Use a unique stable key for each draft. Use X as primary with explicit linkedin.account_id for a cross-post. plan_at only suggests a time.',
    {
      social_set_id: id,
      idempotency_key: keySchema,
      ...createSchema.shape,
    },
    false,
    ({ social_set_id, idempotency_key, ...body }) =>
      request(list(social_set_id), {
        method: 'POST',
        key: idempotency_key,
        body,
      }),
  )
  tool(
    'update_draft',
    'Edit an unapproved draft using its current version. Supplying platforms replaces every destination and post. Use the X account for cross-posts.',
    {
      social_set_id: id,
      draft_id: id,
      ...patchSchema.shape,
    },
    false,
    ({ social_set_id, draft_id, ...body }) =>
      request(entry(social_set_id, draft_id), { method: 'PATCH', body }),
  )
  tool(
    'upload_image',
    'Upload a JPEG or PNG up to 5 MB for drafts. Provide raw base64 only. No URL or local file path.',
    {
      mime: z.enum(['image/jpeg', 'image/png']),
      base64: z.string().min(1).max(6666668),
      alt: z.string().max(1000).optional(),
    },
    false,
    (body) => request('/v2/media', { method: 'POST', body }),
  )
  return mcp
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const token = (await readFile(process.env.POSTDESK_TOKEN_FILE, 'utf8')).trim()
    if (!/^[\x21-\x7e]{1,4096}$/.test(token)) throw new Error()
    const mcp = makeMcp({ token, origin: process.env.POSTDESK_URL })
    await mcp.connect(new StdioServerTransport())
  } catch {
    console.error('Could not start Postdesk MCP. Check POSTDESK_TOKEN_FILE and POSTDESK_URL.')
    process.exitCode = 1
  }
}
