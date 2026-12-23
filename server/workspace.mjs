import { check, seal, unseal } from './core.mjs'
import { createProviders } from './providers.mjs'

// Operator-supplied settings take precedence independently for each provider.
// Never merge half of a client credential pair with a saved app.
export function workspaceProviders(store, source, customProviders, recordUsage) {
  if (customProviders) return { providers: customProviders }
  const env = { ...source }
  const providers = createProviders({ env, avatar: store.avatar, recordUsage })
  if (!store.live) return { providers }
  function app(platform, label, prefix) {
    const id = prefix + '_CLIENT_ID',
      secret = prefix + '_CLIENT_SECRET'
    if (env[id] || env[secret]) return
    const name = platform + '-app'
    const context = 'postdesk:' + platform + '-oauth-app'
    const saved = store.get('SELECT value FROM config WHERE name=?', name)
    if (saved) {
      const pair = unseal(store.key, Buffer.from(saved.value, 'base64'), context)
      env[id] = pair[id]
      env[secret] = pair[secret]
    }
    return ({ clientId, clientSecret }) => {
      check(
        [clientId, clientSecret].every((v) => typeof v === 'string' && /^[!-~]{1,2048}$/.test(v)) &&
          !clientId.includes(':'),
        'Enter the OAuth 2.0 client ID and client secret without spaces.',
      )
      if (
        store.get(
          "SELECT 1 FROM accounts WHERE platform=? AND method='api' AND remote NOT LIKE 'organization:%'",
          platform,
        )
      )
        check(
          env[id] === clientId,
          'Use the original ' + label + ' app to renew credentials for connected accounts.',
          409,
        )
      const pair = { [id]: clientId, [secret]: clientSecret }
      store.run(
        'INSERT OR REPLACE INTO config VALUES(?,?)',
        name,
        seal(store.key, pair, context).toString('base64'),
      )
      Object.assign(env, pair)
    }
  }
  return {
    providers,
    saveX: app('x', 'X', 'X'),
    saveLinkedIn:
      env.LINKEDIN_NATIVE_PKCE === 'true' ? undefined : app('linkedin', 'LinkedIn', 'LINKEDIN'),
  }
}
