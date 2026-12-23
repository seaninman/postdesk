import { Buffer } from 'node:buffer'
import { check, digest, random, seal, unseal } from './core.mjs'

const tag = 'linkedin-page'
const scopes = ['rw_organization_admin', 'w_organization_social']
const base = 'https://api.linkedin.com/rest/'

// A Page is a separate destination. Never assume that a member grant, or a
// successful sign-in as an administrator of another Page, is sufficient.
export function linkedInPageClient(request, version) {
  return async ({ organizationId, clientId, clientSecret, redirectUri, code }) => {
    const token = await request(
      'LinkedIn Page sign-in',
      'https://www.linkedin.com/oauth/v2/accessToken',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
        }),
      },
    )
    const granted = token?.scope?.split(/[ ,]+/)
    const ttl = Number(token?.expires_in)
    check(
      typeof token?.access_token === 'string' &&
        token.access_token &&
        Number.isSafeInteger(ttl) &&
        ttl > 0 &&
        (!granted || scopes.every((s) => granted.includes(s))),
      'Missing LinkedIn Page permissions.',
    )
    const headers = {
      Authorization: 'Bearer ' + token.access_token,
      'LinkedIn-Version': version,
      'X-Restli-Protocol-Version': '2.0.0',
    }
    const id = 'organization:' + organizationId
    let allowed = false
    for (let start = 0; start < 500; start += 100) {
      const result = await request(
        'LinkedIn Page roles',
        base + 'organizationAcls?q=roleAssignee&state=APPROVED&count=100&start=' + start,
        { headers },
      )
      const roles = result?.elements
      check(Array.isArray(roles), 'LinkedIn did not return Page roles.')
      allowed = roles.some(
        (r) =>
          r.organization === 'urn:li:' + id &&
          r.state === 'APPROVED' &&
          ['ADMINISTRATOR', 'CONTENT_ADMINISTRATOR'].includes(r.role),
      )
      if (allowed || roles.length < 100) break
    }
    check(allowed, 'LinkedIn did not confirm Page administrator access.')
    const org = await request('LinkedIn Page lookup', base + 'organizations/' + organizationId, {
      headers,
    })
    const name = org?.localizedName
    check(
      String(org?.id) === organizationId && typeof name === 'string' && name.trim() && name.length <= 256,
      'LinkedIn returned an unexpected Page.',
    )
    return {
      identity: { id, name, handle: 'Page · ' + name },
      tokens: { page: id, accessToken: token.access_token, expiresAt: Date.now() + ttl * 1000 },
    }
  }
}

export function linkedInPages(store, exchange, origin, flows) {
  const redirectUri = origin + '/oauth/linkedin-page/callback'
  const account = (org) =>
    store.get(
      "SELECT id, secret FROM accounts WHERE platform='linkedin' AND remote=?",
      'organization:' + org,
    )
  function start({ organizationId, clientId, clientSecret, confirm, reconnectId }, session) {
    check(store.live && exchange && confirm === true, 'Confirm the LinkedIn Page connection.')
    check(
      typeof organizationId === 'string' && /^[1-9]\d{0,21}$/.test(organizationId),
      'Enter a numeric LinkedIn Page ID.',
    )
    check(
      [clientId, clientSecret].every((v) => typeof v === 'string' && /^[!-~]{1,2048}$/.test(v)),
      'Enter the Community Management app credentials.',
    )
    const current = account(organizationId)
    check(current?.id === reconnectId, 'Reconnect this Page from Accounts.', 409)
    const state = random(),
      key = digest(state)
    for (const [k, f] of flows)
      if (f.platform === tag && f.organizationId === organizationId) flows.delete(k)
    flows.set(key, {
      session,
      platform: tag,
      organizationId,
      revision: current && digest(Buffer.from(current.secret)),
      until: Date.now() + 600000,
      app: seal(store.key, { clientId, clientSecret }, tag + ':' + key).toString('base64'),
    })
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      scope: scopes.join(' '),
    })
    return { link: 'https://www.linkedin.com/oauth/v2/authorization?' + params }
  }
  async function finish(url, session, recheck) {
    const key = digest(url.searchParams.get('state') || ''),
      flow = flows.get(key)
    check(
      store.live && flow?.platform === tag && flow.session === session && flow.until > Date.now(),
      'LinkedIn Page connection expired. Start again.',
      403,
    )
    flows.delete(key)
    const code = url.searchParams.get('code')
    if (!code) return false
    const app = unseal(store.key, Buffer.from(flow.app, 'base64'), tag + ':' + key)
    const { organizationId } = flow
    let result
    try {
      result = await exchange({ ...app, redirectUri, organizationId, code })
    } catch {
      return false
    }
    recheck()
    const current = account(organizationId)
    check(
      (current && digest(Buffer.from(current.secret))) === flow.revision,
      'Page connection changed. Start again.',
      409,
    )
    check(
      result.identity.id === 'organization:' + organizationId &&
        result.tokens.page === result.identity.id,
      'LinkedIn Page changed.',
      409,
    )
    return store.connect('linkedin', result.identity, result.tokens)
  }
  return { start, finish }
}
