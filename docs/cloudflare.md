# Run Postdesk on Cloudflare

Postdesk runs one private workspace per Worker. A single SQLite-backed Durable Object holds accounts, grants, drafts, sessions, OAuth state and delivery receipts. An alarm wakes it for the next approved job or cleanup. The Mac running your browser can be offline. An agent still needs its own running host or scheduler.

## Choose the installation

- **New text workspace.** Start with the [Deploy to Cloudflare button](https://deploy.workers.cloudflare.com/?url=https://github.com/seaninman/postdesk). It uses the root `wrangler.jsonc` and requires no Docker, R2 or media processor. It supports OAuth, text, threads, approvals and scheduling within your plan's limits. Uploads and automatic profile pictures are disabled.
- **Small media on Workers Free.** Follow [SQLite media setup](free-media.md) to enable images up to 5 MB and H.264 MP4 files up to 32 MB. The shared attachment quota is 512 MB.
- **Automatic profile photos, larger videos or a local migration.** Use the [media configuration](#enable-media). For a migration, prepare the [offline backup](migration.md) first. Use the original encryption key on the first request. Creating a blank workspace with a different key will prevent import.

Cloudflare's [guided deployment](https://developers.cloudflare.com/workers/platform/deploy-buttons/) uses your Git provider and Cloudflare account. Review the selected account, repository permissions, replacement names and billing before confirming. Each fork deploys its own database. Review production build triggers so untrusted branches cannot deploy code with production credentials.

## Secrets and access

1. Generate a unique random owner password of at least 20 characters in a password manager. Store it as the Worker secret `OWNER_PASSWORD`.
2. For a **fresh workspace only**, generate 32 random bytes encoded as standard base64 (44 characters including the final padding character). Store the value as the Worker secret `WORKSPACE_KEY` and keep a separate protected backup. For example, on macOS, `openssl rand -base64 32 | tr -d '\n' | pbcopy` places a new key on the clipboard. Save it immediately and clear the clipboard. Changing or losing this key prevents the workspace from opening.
3. Cloudflare should prompt for both secrets from `.dev.vars.example`. If omitted, set them through the Worker dashboard under **Settings → Variables and Secrets** before signing in. Missing or invalid settings fail closed. Keep secret values out of Wrangler config, frontend build variables and Git. Never use a shared example key.
4. The button runs `npm run build` and `npm run deploy`. Verify both commands in the dashboard. The first HTTPS workers.dev hostname is pinned on first use. Without a custom domain, protect that hostname using Cloudflare Access. On a custom domain, bind the hostname to the Worker, set `PUBLIC_ORIGIN` to its exact HTTPS origin without a trailing slash, and turn off workers.dev and preview URLs. Keep custom bindings and variables consistent on subsequent deploys. The Worker rejects other origins once configured.
5. Before adding real data, [configure Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the entire hostname, limited to the owner with MFA at the identity provider. Protect `/v2/*` separately with a Service Auth policy for authorized writers. Require both the Access service token and the Postdesk bearer token. Verify an unauthenticated request is denied and a writer cannot reach owner routes. Keep OAuth callbacks on the owner's protected hostname. Never bypass Access for the agent API.

## Connect and test

Sign in and add profiles under **Accounts**. Register the exact OAuth callback shown for each provider, including `/oauth/x/callback` or `/oauth/linkedin/callback`. Configure X in Workspace settings or use the `X_CLIENT_ID` and `X_CLIENT_SECRET` Worker secrets. For LinkedIn use **Workspace settings → LinkedIn setup** or configure `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` as Worker secrets. See [provider setup](providers.md). Use `WORKSPACE_TIMEZONE` to change the default America/Chicago calendar. Reply and quote flags default off.

Create a separate [writer key](agents.md) for each agent. From its always-on host, use the HTTPS REST API or the local stdio MCP bridge pointed at the same HTTPS origin. Submit a draft, confirm the destination and verify cross-account denial. API delivery starts paused. A planned date never grants approval. Owner approval queues the post. You can also [enable automatic X publishing](agents.md#automatic-x-publishing) for one key and profile at a time. Check **Queue** and **Posted** for final status.

Set `POSTDESK_PAUSED` to `true` to force delivery off. Remove it to restore the saved workspace setting. Reconcile pending schedules first. Never run local and hosted publishing against the same queue. If a send was interrupted, check the provider before retrying. An alarm may run more than once, so Postdesk claims scheduled work before calling a provider, records each receipt, and flags interrupted sends for review. There is no exactly-once guarantee across a social provider and the database.

Use [Plan](calendar.md) to set recurring times. [Analyze](analytics.md) reads saved metrics. Optional X imports have a separate daily budget and schedule. A delivery pause leaves analytics active. To stop those reads, disable the schedule and set the analytics budget to zero.

## Enable media

For small uploads, use [SQLite media](free-media.md). The separate processor deployment below needs Workers Paid, a private R2 bucket, Docker with Linux amd64 build support and Cloudflare Containers. Review [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/) and [container charges](https://developers.cloudflare.com/containers/pricing/) first. Usage can exceed the base plan. Postdesk addresses a single processor by name and requests shutdown after 60 seconds of inactivity. It processes Sharp and FFmpeg requests without workspace secrets or outbound Internet access.

1. Use Node.js 22.19 or later, run `npm ci` and `npm run build`. Verify your selected account with `npx wrangler whoami`. Select the intended account privately using the Cloudflare CLI. Never commit an account ID.
2. Create a dedicated private bucket. Configure its name in a private copy of `wrangler.media.jsonc` and match the Worker name used at setup. Keep the same database class, binding and migration history. A fresh deployment uses both migrations. For an existing deployment, ensure no automatic text-only builds can overwrite the upgraded Worker. Use the media configuration consistently thereafter.
3. Verify the Docker build and bindings with `npm run deploy:media -- --dry-run` for the checked-in configuration. For a private configuration in the project root use `npx wrangler deploy -c .wrangler-private.jsonc --dry-run`. These commands build locally. Review the output before deploying.
4. Deploy using `npm run deploy:media` or the equivalent private config command without the dry-run flag. Set the required Worker secrets on the correct deployment. Keep the bucket private. The only public entry point is the Worker. The processor receives attachment bytes only. Test with a sample image and a small H.264 MP4 before moving real content.

## Recovery and operations

Monitor errors, storage and usage with sensitive request logging disabled. Check the queue after deployments. Back up the workspace key separately. SQLite-backed Durable Objects support [point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). Restoring SQL does not restore deleted R2 objects. Keep an independent protected media backup. A restore may bring back old grants and schedules. Pause publishing, reconcile provider receipts, review all keys and verify media before resuming.

To roll back a code change, force delivery off and restore a compatible Worker version. Preserve the database namespace, bucket and secrets. Reverting code cannot recall a public post or reverse usage charges. For isolated testing, `npm run test:cloud` runs workerd locally with temporary data and simulated social endpoints.

### Optional website analytics

Analyze shows a Website tab only when the Worker has a private Cloudflare service binding named `WEBSITE_REPORTS`. Supply a Worker you control with a named reporting entrypoint. Leave the binding absent to disable this feature. The default deployment makes no requests to a marketing site.

The owner-only endpoint `GET /api/website-analytics?days=30` calls the binding at `GET https://reports.internal/report?days=30` without forwarding credentials. Implement 7, 30 and 90 day ranges. Return only aggregate JSON with `totals`, `converted` (distinct visitors with a current vote cast in the period) and a nonempty chronological `series` of UTC daily rows. Each row has `day` (YYYY-MM-DD), `active` (running vote count), `upvotes` (new votes still active), `visitors` (unique browsers) and `conversionRate` (percentage or null when there are no measured visitors). Totals use the same metrics across the whole period, deduplicating visitors and using today's active count. Keep visitor identifiers and individual votes out of the response.
