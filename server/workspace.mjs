import { check, seal, unseal } from './core.mjs'
import { createProviders } from './providers.mjs'

// Operator-supplied settings take precedence. Never merge half of a client
// credential pair with a credential stored for another app.
export function workspaceProviders(store, source, customProviders, recordUsage) {
  if (customProviders) return { providers: customProviders }
  const env = { ...source }
  const providers = createProviders({ env, avatar: store.avatar, recordUsage })
  if (!store.live || env.X_CLIENT_ID || env.X_CLIENT_SECRET) return { providers }
  const context = 'postdesk:x-oauth-app'
  const saved = store.get("SELECT value FROM config WHERE name='x-app'")
  if (saved) Object.assign(env, unseal(store.key, Buffer.from(saved.value, 'base64'), context))
  function saveX({ clientId, clientSecret }) {
    check(
      [clientId, clientSecret].every((v) => typeof v === 'string' && /^[!-~]{1,2048}$/.test(v)) &&
        !clientId.includes(':'),
      'Enter the OAuth 2.0 client ID and client secret without spaces.',
    )
    if (store.get("SELECT 1 FROM accounts WHERE platform='x' AND method='api'"))
      check(
        env.X_CLIENT_ID === clientId,
        'Use the original X app to renew credentials for connected accounts.',
        409,
      )
    const pair = { X_CLIENT_ID: clientId, X_CLIENT_SECRET: clientSecret }
    store.run(
      "INSERT OR REPLACE INTO config VALUES('x-app',?)",
      seal(store.key, pair, context).toString('base64'),
    )
    Object.assign(env, pair)
  }
  return { providers, saveX }
}
