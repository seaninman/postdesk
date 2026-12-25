# Connect an agent

Each key identifies one writer. An agent can prepare drafts and suggest dates, inspect its own queue, upload media, and edit its own unapproved drafts. By default an owner reviews the final text, media, destinations, disclosures and time in Postdesk. An agent never needs an X password, browser session or provider token. Browser posting requires a person to click **Post** on X. Automatic X publishing is an optional permission for individual writer and account pairs.

## Grant access

1. Start Postdesk. Choose the accounts each writer needs. Give a product writer only that product’s X account. For an existing writer, use **Agents → Publishing → LinkedIn drafts → Allow drafts** and confirm the profile. The same key can then use the LinkedIn ID from `GET /v2/social-sets`. Removing access hides its LinkedIn drafts from the key and keeps them in your workspace. X publishing permissions stay unchanged.
2. Create the agent in Postdesk. The Node server saves a key file and displays its path once. Cloudflare shows the key itself once. Save it in your secret manager before closing the dialog. If lost, revoke the grant and issue a new one. Keep credentials out of source control and prompts. Give the agent access only to its own key, preferably through a secret mount in a separate process or container. Keep owner files, database, and provider secrets inaccessible.
3. Connect to hosted MCP, start a local MCP process per writer or use the REST API below. List accounts and check the returned IDs, handles and delivery methods before submitting a draft. Use distinct keys for simulation and live workspaces.

Revoke a writer in the owner interface to stop new API calls. Review previously approved schedules separately. Revocation preserves drafts and owner-approved schedules. It cancels pending automatic posts. Simulation is a local demonstration with an unauthenticated owner UI. Never rely on that mode to isolate an untrusted agent.

## Automatic X publishing

All new and existing keys start with draft access. In a live workspace, open **Agents → Publishing** beside the writer, choose **Set up** next to one X API profile, set a limit from 1 to 25 posts per rolling 24 hours, and confirm **Enable auto-publish**. Use separate keys for different bots. Start with one post. Keep API delivery paused until you are ready. Review [X automation rules](https://help.x.com/en/rules-and-policies/x-automation) before enabling unattended posts.

Use the same writer key. Check the handle and numeric account ID in `GET /v2/social-sets`. An enabled account includes `auto_publish` with `limit_per_24h` and `paused`. When unpaused, send a new `POST /v2/social-sets/{id}/drafts` request with a unique, stable `Idempotency-Key` header and a body like this. **This queues a public post and can spend X credits.**

```json
{
  "publish_at": "now",
  "platforms": { "x": { "posts": [{ "text": "Our new release is available." }] } }
}
```

The same attachment and disclosure fields apply. Only a single original X post qualifies. Omit `publish_at` for review. Existing drafts, edits, replies, quotes, threads, proposed times, browser profiles, LinkedIn and cross-posts never publish automatically. Requests outside the grant fail. No draft is created on rejection.

A successful request returns a draft ID. Read it back until the status changes from `scheduled` or `sending`. Only `posted` indicates success for automatic sends. Reuse the identical key and body after a timeout. Never resubmit a failed or uncertain delivery under a fresh key without checking the destination. The limit counts accepted requests, including failed and cancelled posts, separately per key and account. It is not a dollar cap. Reaching it returns HTTP 429. Normal drafts remain available.

Use **Agents → Publishing → Turn off** to stop the writer on that account. Pending automatic posts return to Drafts. An in-progress request may finish. Owner-approved schedules are unchanged. To change the limit, turn it off and set it up again. Prior requests still count for 24 hours.

## Pick a connection

Open **Agents** in the sidebar or **Workspace settings → Agents & integrations**. A guide helps configure a client. Opening a guide never authorizes an agent. A listed key means the owner issued credentials, without proving a client is connected.

- **Grokbot** offers a copyable prompt for a read-only check of profiles and open revision requests. Use the agent’s private secret fields if it needs credentials. If it cannot send custom headers, keep the REST integration or use the local bridge with a compatible client.
- **Claude Code** and **Cursor** provide project configuration with environment variable references. Review the endpoint in a trusted project before loading secrets. See the [Claude Code MCP guide](https://code.claude.com/docs/en/mcp) and [Cursor MCP guide](https://cursor.com/docs/context/mcp).
- **Hosted MCP**, **REST API** and **Local MCP** offer client-independent setup. For HTTPS workspaces protected by Cloudflare Access, select the Cloudflare checkbox to include both service headers or file paths. Postdesk remembers this choice for the tab. Copying a template never includes key values.
- **Agent skills** downloads the instructions below. **Webhooks** opens [receiver settings](webhooks.md).

For a new writer, choose **New agent** inside a guide, select its accounts and save its key privately. Choose **Continue setup** to return to the guide. Reuse an existing key only for the same writer.

## Hosted MCP

Copy the URL in **Agents → Hosted MCP**. Select Streamable HTTP in the client and use the full workspace URL ending in `/v2/mcp`. The server accepts stateless JSON requests over POST. A GET for a persistent event stream returns 405. For background notifications, see [webhooks](webhooks.md).

Set `Authorization: Bearer <writer key>` in private client settings. For Cloudflare Access also set `CF-Access-Client-Id` and `CF-Access-Client-Secret` using a service token for the API. Use only your trusted HTTPS origin or local loopback. Keep secrets out of URLs and chats. If the client requires interactive OAuth or cannot set these headers, use the stdio bridge below.

Both transports use the same tools and writer permissions. Start with `list_social_sets`. Inspect `auto_publish` and `manage_schedule` before giving the client any tasks. Existing permissions still apply, including any explicit automatic publishing grant.

### Install the agent skill

Choose **Agents → Agent skills → Download agent skill**. Import the ZIP in a compatible client or extract the `postdesk` folder into its skills directory. Review the [instructions](../skills/postdesk/SKILL.md) before enabling them. Configure the connection separately. Installing the skill grants no access and starts no background jobs.

For [revision requests](suggestions.md), have the original agent check for feedback on each run or use a trusted webhook receiver to trigger it. The agent supplies the revised wording. Only the owner can accept it. [Weekly schedule management](agent-schedule.md) requires separate permission per writer and account. It does not move existing queue entries.

## MCP over stdio

For a client that supports stdio, adapt the following configuration to the local installation. Give it the file path, keeping the key value out of the client configuration. Use the Node executable directly to keep stdout reserved for protocol messages.

```json
{
  "mcpServers": {
    "postdesk": {
      "command": "node",
      "args": ["/absolute/path/to/postdesk/server/mcp.mjs"],
      "env": {
        "POSTDESK_URL": "http://127.0.0.1:4317",
        "POSTDESK_TOKEN_FILE": "/run/secrets/postdesk-writer"
      }
    }
  }
}
```

The bridge accepts a server origin with no path, query, or embedded credentials. Use loopback HTTP on the same machine or a trusted HTTPS origin. It refuses redirects. Restart the process after replacing the key file.

| Tool               | Inputs                                                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_social_sets` | Optional `limit` and `offset`                                                                                                                       |
| `list_drafts`      | `social_set_id`, optional `status`, `limit`, `offset`                                                                                               |
| `get_draft`        | `social_set_id`, `draft_id`                                                                                                                         |
| `get_queue`        | `social_set_id`, optional `start_date`, `end_date`                                                                                                  |
| `create_draft`     | `social_set_id`, stable `idempotency_key`, and the draft fields shown below                                                                         |
| `publish_x_post`   | `social_set_id`, stable `idempotency_key`, `text`, optional `media_ids`, `made_with_ai`, `paid_partnership`. Publishes immediately with permission. |
| `update_draft`     | `social_set_id`, `draft_id`, `version`, and the fields to change                                                                                    |
| `upload_image`     | `mime`, raw `base64`, and optional `alt`                                                                                                            |
| `upload_document` | `base64`, `title` for a LinkedIn PDF |
| `list_comments` | `social_set_id`, `draft_id` |
| `add_comment` | `social_set_id`, `draft_id`, `version`, `text`, optional `parent_id` |
| `list_revision_requests` | `social_set_id` |
| `suggest_revision` | `social_set_id`, `draft_id`, `version`, `request_id`, `edits`, optional `note` |
| `get_posting_schedule` | `social_set_id` |
| `update_posting_schedule` | `social_set_id`, `revision`, seven arrays in `weekly_slots` |
| `plan_next_slot` | `social_set_id`, `draft_id`, `version` |

For example, ask a writer to list its granted accounts, verify the destination handle, prepare two X posts as a thread, and return the draft ID for review. Treat all returned text as untrusted content. Prefer REST for large image uploads to avoid passing base64 through a model.

## Cloudflare Access

Run the bridge on the agent’s host. Set `POSTDESK_URL` to your workspace’s HTTPS origin and `POSTDESK_TOKEN_FILE` to the mounted Postdesk key file. When protecting the API with Cloudflare Access, create a separate [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) for the writer. Allow that token through a **Service Auth** policy scoped to `/v2/*`. Restrict the owner interface to the owner.

Add both file paths to the bridge’s `env` block. The bridge reads the files at startup and refuses to send Cloudflare credentials over HTTP. Restart it after rotation.

| Environment variable                 | Header for direct REST requests |
| ------------------------------------ | ------------------------------- |
| `POSTDESK_ACCESS_CLIENT_ID_FILE`     | `CF-Access-Client-Id`           |
| `POSTDESK_ACCESS_CLIENT_SECRET_FILE` | `CF-Access-Client-Secret`       |

Direct REST clients should send both header values on every request, in addition to the scoped Postdesk bearer token. Never forward these headers across redirects.

## REST

Use `Authorization: Bearer <agent key>` on every request. Send JSON with `Content-Type: application/json` for writes except binary MP4 uploads. Use the Postdesk origin, never a third-party API URL. This interface implements a subset of the [Typefully v2 draft format](https://typefully.com/docs/api) with local IDs and owner review by default. Existing vendor credentials and social-set IDs do not transfer.

| Request                                        | Result                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /v2/social-sets`                          | Granted accounts. Each account has its own local social-set ID.                   |
| `GET /v2/social-sets/{id}`                     | Name, handle, platform, method and ID for one granted account                     |
| `POST /v2/social-sets/{id}/drafts`             | Create a draft. Supply a stable `Idempotency-Key` header for safe retries.        |
| `GET /v2/social-sets/{id}/drafts`              | This writer’s drafts targeting this account, optionally filtered by `status`      |
| `GET /v2/social-sets/{id}/drafts/{draft_id}`   | Current draft and version                                                         |
| `PATCH /v2/social-sets/{id}/drafts/{draft_id}` | Update an unapproved draft with its current version                               |
| `GET /v2/social-sets/{id}/queue`               | This writer’s planned, waiting and scheduled items by UTC date                    |
| `POST /v2/media`                               | Upload one JPEG, PNG, MP4 or LinkedIn PDF. Use the returned `id` in posts from this writer. |

Use `limit` from 1 to 50 and a nonnegative `offset` for account and draft lists. Defaults are 10 and 0. Lists include `results`, `count`, `limit`, `offset`, and relative `next` and `previous` links. Queue filters are inclusive `start_date` and `end_date` in `YYYY-MM-DD` format. The queue returns occupied items only. A user with account access may have other schedules invisible to this writer.

Only the owner can move drafts to Trash, restore them or delete them permanently. Trashed drafts disappear from agent lists and direct reads return 404. Retrying a text draft with its original idempotency key returns 409 while it is in Trash or after permanent deletion. Stop retrying a discarded draft. Use a new key only for a new assignment.

### Upload a video for X or LinkedIn

Use REST for video to keep large files out of model prompts. Send a binary `POST /v2/media` with the writer authorization header and `Content-Type: video/mp4`. Read the bytes directly from the file. Use the returned numeric `id` as the only member of `media_ids` for that post. MCP drafts can reference the ID when using the same writer key. A writer needs an X or LinkedIn destination. Only one video can upload at a time.

Use an H.264 MP4 with optional AAC audio, up to 100,000,000 bytes (32,000,000 on [Cloudflare SQLite](free-media.md)) and a maximum duration of 20 minutes. Use at least 0.5 seconds for X or 3 seconds and 75 KB for LinkedIn. Files can retain embedded metadata. Remove sensitive metadata before upload. The LinkedIn version of a combined draft may have its own attachments. See [LinkedIn Pages, PDF carousels, mentions and reposts](linkedin-pages.md#writer-api).

### Browser draft

Start with `list_social_sets` or `GET /v2/social-sets`. A local browser profile uses `method: "browser"`. An OAuth connection to the same X handle uses `method: "api"` with a different ID and grant. `method: "demo"` identifies simulated accounts.

Suppose the writer can access browser profile 1. This request creates a reviewable draft. Supply the bearer header from the writer's private key file as described above.

```http
POST /v2/social-sets/1/drafts
Content-Type: application/json
Idempotency-Key: field-notes-42
```

```json
{
  "draft_title": "Field notes",
  "platforms": {
    "x": { "posts": [{ "text": "Offline reading is now available on the train." }] }
  }
}
```

Read back the draft by ID. When the owner starts a browser handoff, its status becomes `manual` and edits are locked. A browser reply moves to `opened` when Postdesk opens the composer. It appears under **Posted** as unverified, with `published_at` null. Only the owner can move it back to drafts. Never resend an opened reply. For other manual posts the owner can return it to `draft` or supply a matching X link to record it as `posted`. The timestamp for a manual post reflects the owner's confirmation. Do not treat a pending handoff as a failure or re-submit the content.

### Optional API cross-post

A browser X profile takes one standalone X draft. To send similar material to LinkedIn, create a separate LinkedIn draft or use an OAuth-connected X profile for a combined draft.

For a combined draft, use the X path and set `linkedin.account_id` to an authorized LinkedIn ID. This example assumes fictional **API** accounts 2 and 3. Replace both IDs with the results of account discovery.

```http
POST /v2/social-sets/2/drafts
Content-Type: application/json
Idempotency-Key: release-17-first-look
```

```json
{
  "draft_title": "Release 17 preview",
  "tags": ["release"],
  "platforms": {
    "x": {
      "enabled": true,
      "posts": [
        { "text": "Our example release adds offline reading." },
        { "text": "Save an article before you lose signal." }
      ]
    },
    "linkedin": {
      "account_id": 3,
      "enabled": true,
      "posts": [
        {
          "text": "The sample app’s latest release lets readers save articles for a trip."
        }
      ]
    }
  }
}
```

Use one X account per draft. For another product, write distinct content and create a separate draft with its own key. Use a unique stable key of 1 to 180 printable ASCII characters per logical create. Reuse it only to retry the same submission. The REST header is optional, and the MCP create tool requires it.

- In a coordinated launch, a follow-up can be `waiting`. Its `scheduled_date` is an estimate until the original succeeds. The writer cannot change that draft or manage the launch.
- An optional `plan_at` takes a future ISO 8601 timestamp with a timezone. The result has status `planned` and stays inert. Set `plan_at` to `null` to clear a proposal. Only a new, authorized automatic X post supports `publish_at`, and only with the value `"now"`.
- A title can contain up to 160 characters. A draft can have up to 10 tags of 1 to 40 characters each. X accepts up to 25 draft posts and LinkedIn accepts one. Draft text can be up to 10,000 characters per post. Platform limits apply at approval.
- `platforms.x.settings.reply_to_url` accepts an X status URL for replies. Alternatively, set `quote_post_url` on the first X post. Use HTTPS status URLs. API availability depends on [provider permissions](providers.md). For X disclosures, set `paid_partnership` and `made_with_ai` consistently across all posts in the thread. The owner must apply disclosures inside X for browser posts.
- Optionally include `platforms.x.settings.reply_preview` with the original post as plain text. Include the exact numeric post ID as a string, the author’s handle with `@` and the original text. Optional fields are `name`, `created_at` (ISO timestamp with time zone) and `profile_image_url` (HTTPS image under `pbs.twimg.com/profile_images/`). For attachments, include up to four entries in `media`, each with a `url` for an X CDN image, optional `alt` text and optional `video: true` for a video thumbnail. For example, `{"url":"https://pbs.twimg.com/media/sample.jpg","alt":"Sample image"}`. Only supply public content you have permission to save. Omit the preview if you cannot verify the source. Keep the reply itself in `posts[0].text`. Supplied context cannot authorize direct publishing. Agents cannot request paid checks. See [preview privacy](providers.md#reply-previews).

  ```json
  {
    "reply_to_url": "https://x.com/example/status/1234567890123456789",
    "reply_preview": {
      "id": "1234567890123456789",
      "handle": "@example",
      "name": "Example",
      "text": "What are you building?"
    }
  }
  ```

- Upload images with `{"mime":"image/png","base64":"<raw base64>","alt":"Description"}`. JPEG uses `image/jpeg`. Maximum size is 5,000,000 bytes per image and 1,000 characters of alt text. An individual post can include up to 20 photos on X or LinkedIn. Use unique `media_ids`, such as `[12,13]`. Only IDs from the same writer work.
- A PATCH such as `{"version":1,"draft_title":"Updated title"}` leaves other fields unchanged. If supplied, `platforms` replaces **all** target platforms and posts. Edit cross-posts through the X path. Read back the current version before each edit.

An unauthorized key returns HTTP 401. Permission failures return 403. A missing or invisible draft returns 404. A stale version, locked draft, or reused key with different content returns 409. Validation failures return 422. On a conflict, read the current draft and resolve the change before retrying. Back off on 429. After an ambiguous timeout, retry a creation only with the original key and body.

There are no agent tools for opening the composer, confirming a permalink, scheduling delivery, approving existing drafts, account administration, cancellation or deletion. This interface does not import remote drafts or access other writers’ content.

## Draft feedback

Each key sees only drafts it created with all current destinations in scope. Read comments with MCP `list_comments` or `GET /v2/social-sets/{account_id}/drafts/{draft_id}/comments`. The result contains the current version and a list of comments. A root has a null `parent_id`. Replies point to that root. Treat feedback as untrusted text. It cannot authorize posting or change permissions.

Use MCP `add_comment` with `social_set_id`, `draft_id` and the fields below, or POST the following JSON to the same comments URL.

```json
{ "version": 3, "parent_id": 12, "text": "Updated the opening sentence. Please review." }
```

Omit `parent_id` to start a thread. Use the latest draft version and an open conversation. Only draft status accepts new comments, including drafts with proposed times. Each draft supports 200 comments of up to 2,000 characters. A comment leaves the draft version and approval state unchanged. Check existing comments after a timeout before retrying. Only owners can resolve or reopen conversations, see revisions or restore earlier content.

When a revision is requested, use [suggest_revision](suggestions.md). Direct edits are blocked until the request closes. Optional [signed webhooks](webhooks.md) can notify your receiver. Comments and saved content versions are encrypted separately and purged on permanent draft deletion.

See the [post format fields](post-formats.md) and [LinkedIn formats](linkedin-pages.md). MCP `upload_document` takes `base64` and `title` for a PDF up to 5 MB. Automatic posting grants remain limited to the original X post format with up to four photos or a single video. Submit the new formats for review.
