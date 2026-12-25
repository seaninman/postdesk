import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createMcpServer, failures, result } from './mcp-tools.mjs'
import { routeAgent } from './agents.mjs'

// One stateless transport per request. Only registered tool handlers can make
// these in-process calls. Never forward a user's headers to an external URL.
export async function hostedMcp({ url, body, headers, store, recheck, isPaused }) {
  const server = createMcpServer(async (path, { method = 'GET', body, query = {}, key } = {}) => {
    try {
      const agent = recheck()
      const endpoint = new URL(path, url.origin)
      for (const [k, v] of Object.entries(query))
        if (v !== undefined) endpoint.searchParams.set(k, String(v))
      const data =
        path === '/v2/media' && method === 'POST'
          ? await store.media(body, agent, recheck)
          : await routeAgent({
              method,
              url: endpoint,
              body,
              agent,
              store,
              idempotencyKey: key,
              paused: isPaused(),
            })
      return result(JSON.stringify(data))
    } catch (error) {
      const code =
        Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500
      return result(
        'HTTP ' + code + '. ' + (failures[code] ?? 'Check the request status before retrying.'),
        true,
      )
    }
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  const httpHeaders = new Headers()
  for (const name of ['accept', 'content-type', 'mcp-protocol-version', 'mcp-session-id'])
    if (headers[name]) httpHeaders.set(name, headers[name])
  const request = new Request(url, { method: 'POST', headers: httpHeaders })
  try {
    await server.connect(transport)
    const response = await transport.handleRequest(request, { parsedBody: body })
    return new Response(response.body, { headers: response.headers, status: response.status })
  } finally {
    await server.close()
  }
}
