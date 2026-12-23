# Security policy

Postdesk is designed for a single owner on a trusted host. Keep the service private. An open-source codebase does not make a running workspace suitable for anonymous public access or multiple tenants.

## Cloudflare deployments

Follow the [Cloudflare guide](docs/cloudflare.md). Protect the canonical hostname with Access, disable alternate hostnames and keep the R2 bucket private. Use one deployment per owner. Keep provider settings, migration keys, the workspace key and owner password out of build variables, Git, screenshots and logs. Grant deployment rights only to trusted maintainers. Anyone able to change production Worker code can access its secrets. Disable preview deployments and review changes before deploying them to the workspace.

Cloudflare requires an owner password secret from the start. It stores session identifiers as digests and shows each new writer token once. On sign-out the session is removed. Restarting the Worker preserves valid sessions. Change the owner password to invalidate existing sessions. The Node server instructions below apply to local installations.

## Report a vulnerability

Use the repository's **Security → Report a vulnerability** option if available. If the repository has no private reporting option, contact the maintainer privately through a channel listed on their [GitHub profile](https://github.com/seaninman). If no private channel is listed, request one in a public issue without including vulnerability details.

Include the affected commit, impact and reproduction steps using synthetic data. Never include passwords, bearer tokens, OAuth callback URLs, private drafts, browser profiles or identifying logs. Avoid publishing details before a fix is available.

## Protect the owner account

- Complete first-run setup locally on a trusted machine before exposing any proxy or running untrusted software. A local process can reach a loopback service. For a remote service use an owner-only password file and a trusted HTTPS reverse proxy. See [operations](docs/operations.md).
- Live mode uses an owner session with an HttpOnly cookie, origin checks and a custom header for mutations. A configured HTTPS origin sets the Secure cookie flag. Protect the browser profile and sign out when finished.
- Demo mode has no owner authentication. Use only fictional content and keep it off shared networks.

## Understand what leaves the workspace

- Opening the [X composer](https://docs.x.com/x-for-websites/web-intents/overview) sends the prefilled text and any reply reference to X through a URL. Browser history or sync, extensions, proxy logs, clipboard managers and downloaded files can retain material. Review for sensitive content before opening or copying anything.
- A local handle is a label. Postdesk cannot choose the account signed in to X, read its cookies or verify what you ultimately posted. Check the author, audience, reply target, disclosures and media inside X. Treat a pasted post link as an owner's record.
- OAuth authorization, provider account lookups and API delivery send data to the configured providers. Pausing the API worker leaves browser publishing and account authorization available. Suppress sensitive request logs in proxies and monitoring tools.
- The optional workspace X app credentials are encrypted with the workspace key. Server environment overrides stay outside SQLite. Provider tokens use AES-256-GCM bound to the provider identity. The SQLite database stores agent key hashes. Each issued bearer key is also written to a private file. Drafts, images, videos, receipts, identity data and metadata are readable by anyone with database access. Protect the host and backups.

## Isolate agent access

Grant each writer only the account IDs it needs. Run it under a separate OS identity or isolated environment and mount only its own key. An agent with the server's filesystem access or control of the owner's browser can act outside the intended API permissions. Keep owner credentials, cookies, provider tokens, browser control and the full data directory out of agent environments.

Automatic publishing is off by default. Enabling it gives every holder of that key immediate public posting power on the selected X profile and can incur provider charges. A rolling request count limits volume. Set spending controls with your provider. Revocation cancels queued automatic sends and leaves owner-approved jobs intact. An in-flight send can still finish.

Treat draft content, links and media as untrusted. Keep FFmpeg up to date. MP4 files retain embedded metadata, which may include location or device details. Remove private metadata before upload. Uploaded media can consume disk even if a draft is never posted. Monitor storage and limit access to the data volume.

## Respond to suspected compromise

Stop the live process and restart with API delivery paused on a trusted host. Revoke affected writer grants, rotate exposed credentials and review the queue. Revocation prevents future calls but preserves existing approvals. Cancel pending deliveries individually. Revoke affected OAuth grants at the provider and review actual account activity. Avoid retrying ambiguous sends until you know what was published.
