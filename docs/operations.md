# Run one private workspace

## Local setup

Follow the [quick start](../README.md#run-locally). The default `npm start` creates a real, empty workspace. It does not require provider credentials. The server binds to `127.0.0.1` on port `4317` by default. Use the exact origin the server prints.

1. On the host computer, open the local address directly. For a new installation, enter a random owner password of at least 20 characters in both fields and select **Create workspace**. Save the password in a password manager. The local setup stores a salted scrypt hash. The first person or process to complete setup becomes the owner, so use a trusted host.
2. For the default X API workflow, follow [Enable API delivery](#enable-api-delivery). For manual publishing under **Accounts → Add account → Browser**, enter a display name and an X handle, then select **Add X account**. Add separate profiles for the other brands you manage. The browser profile records your intended author and uses no X OAuth grant.
3. Give each [agent](agents.md) only the profile IDs it needs. Check that each writer can submit a draft and cannot access another product's profile.
4. For manual posts use **Review & publish → Publish to X** to move a draft to the X composer. Verify the active handle, content and attachments on X before clicking **Post**. Browser replies move to Posted when X opens. For originals and quotes, return to Postdesk and paste the published link to record it. See [browser publishing details](providers.md#browser-publishing-on-x) for threads, images and replies.

Owner sessions expire after 12 hours or a server restart. You can sign out in workspace settings. Stop the server with Ctrl+C. Agents need the server running to submit new drafts.

## Configuration

No environment file is required for local browser publishing. To override defaults, copy `docs/local.env.example` to `.env`, restrict it to the service account and restart after changes. Keep secrets and workspace files outside version control and cloud-synced folders.

| Variable              | Default           | Purpose                                                                                                                                                           |
| --------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTDESK_MODE`       | `live`            | Use a real workspace with owner sign-in. `npm run demo` forces `demo` for simulated posts in a separate workspace.                                                |
| `POSTDESK_PAUSED`     | Unset             | When unset, use the saved workspace setting (paused on first run). Set `true` to force a pause or `false` to force API delivery on. Both lock the in-app control. |
| `DATA_DIR`            | `.data`           | Persistent local storage. Live and demo workspaces occupy separate subdirectories.                                                                                |
| `PORT`                | `4317`            | Loopback HTTP port.                                                                                                                                               |
| `WORKSPACE_TIMEZONE`  | `America/Chicago` | IANA time zone used for the calendar and posting slots.                                                                                                           |
| `OWNER_PASSWORD_FILE` | Unset             | Path to a private file containing the owner password. Required for a configured public origin and workspaces already using file-based sign-in.                    |
| `PUBLIC_ORIGIN`       | Unset             | Canonical HTTPS origin of a trusted private proxy, without a path or trailing slash.                                                                              |
| `ENCRYPTION_KEY_FILE` | Unset             | Optional path to the live workspace's 32-byte binary encryption key.                                                                                              |

The demo needs no owner login. Keep it local and fictional. Changing modes never moves profiles, keys or drafts between workspaces. If you previously used `POSTDESK_MODE=demo`, remove that override to use browser publishing in a new, empty live workspace.

## File-based sign-in and private HTTPS

Use `OWNER_PASSWORD_FILE` when deploying behind a trusted proxy. Generate a random password of at least 20 characters and mount it as a file readable only by the service account. Set the variable to the file's absolute path. Never place the password in a command, URL or model prompt.

**Switching to file-based authentication replaces the initial local password record.** Keep the file setting and a secure backup of its contents. Removing the setting does not reopen enrollment. If the password is lost, the host administrator can supply a new protected password file and restart with API delivery paused.

For HTTPS, set `PUBLIC_ORIGIN`, preserve the original Host header, restrict access to trusted users and avoid logging callback URLs, request bodies, cookies or authorization headers. The server still listens on loopback. First-time password creation through a proxy is disabled. Do not expose the demo through a proxy.

## Enable API delivery

1. In **Workspace settings → X API setup**, register the exact callback and save the OAuth 2.0 credentials for a confidential Web App. No restart is required. The client secret is encrypted with the workspace key. [Provider setup](providers.md) covers credentials and charges.
2. Connect one profile at a time under **Accounts → Add account**. Verify each handle and ID. Reauthorizing a remote identity renews its API grant. Browser profiles remain separate.
3. Check provider spending limits. **Workspace settings → API delivery** controls all connected providers and persists across restarts. Owner approval is required unless a specific key is [authorized to publish original X posts immediately](agents.md#automatic-x-publishing). Pause here to prevent the worker from picking up new deliveries. An in-flight draft can still finish. Cancel pending schedules before re-enabling in the UI.
4. For server-managed environments, environment credentials take precedence as a pair. Setting either X credential disables in-app editing. Explicit `POSTDESK_PAUSED` values override saved settings. Removing an override restores the previous setting, so check for pending jobs before restarting.
5. For video, install FFmpeg and ensure `ffprobe -version` runs as the server user. Allow 100 MB request bodies on a private proxy. Keep free space for temporary uploads, SQLite storage and backups.
6. For a first live test, approve one post to one destination. Verify the actual author, text, attachments and post URL on the network. Check that another scheduler will not also send the same content before moving additional schedules.

## Delivery and recovery

| State                            | Meaning and next action                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft or planned                 | Editable. A plan date is a suggestion. Owner approval is required.                                                                                          |
| Awaiting confirmation (`manual`) | A browser handoff is frozen under **Drafts**. Check X before using **Confirm posted** or **Return to draft**.                                               |
| Unverified (`opened`)            | X opened for a reply. Check X if unsure. If you canceled, choose **Posted → Move back to drafts**. This has no delivery receipt.                            |
| Scheduled                        | Frozen until dispatch. Cancel before the worker claims it to return to editing. Review and approve again after changes.                                     |
| Sending                          | A single worker has claimed the job. It records each confirmed provider ID before attempting the next part.                                                 |
| Posted                           | The owner supplied a browser permalink, all API deliveries returned receipts, or the demo simulated delivery. Check the destination for the actual content. |
| Failed                           | Check the explanation and receipts. A retry requires approval and skips confirmed parts. A partial send cannot be edited.                                   |
| Uncertain                        | The app cannot establish whether a write landed. Check all destinations and thread entries manually. Automatic retry is blocked. Preserve the record.       |
| Archived                         | A draft hidden from the active list. Use the filter menu to restore it.                                                                                     |

The API worker checks every five seconds and runs sequentially. The host must remain awake. The browser can close after approval. Browser handoffs never enter this worker. Live jobs missed by more than 15 minutes require review. Only one process should use a data directory. An exclusive local SQLite lock prevents a second normal startup. Restarting quarantines interrupted deliveries. A provider can accept a request before a process crashes. There is no distributed transaction across providers.

To stop pending sends, stop the live process, set `POSTDESK_PAUSED=true` and restart. Inspect the queue and cancel pending schedules. Stop or revoke affected agent keys under **Agents**. Revoke provider access at the network when retiring a connection. A stop cannot recall a request in progress, undo public posts or refund charges. The pause blocks scheduling and sending through provider APIs. It still allows manual browser publishing, OAuth and provider account lookups. Provider lookups can incur charges.

## Trash and retention

The restore window ends 30 days after a draft enters Trash. Postdesk checks for expired drafts at startup and once a minute while running, including when API publishing is paused. If the server is offline at expiry, cleanup runs when it next starts. Archive has no expiration.

Permanent deletion removes the draft, its activity history and attached media that no other saved draft or post references. Postdesk retains a digest of the agent retry key when present to prevent accidental recreation. Existing backups are unaffected. No requests are sent to social networks.

## Backups

Stop the service or use a consistent SQLite backup. Protect the entire directory for the active mode, including the database, WAL files if present and private agent key files. The provider encryption key is a random 32-byte binary file created at first startup. It defaults to `encryption.key` inside the mode's data directory. To keep the live key separate, set `ENCRYPTION_KEY_FILE` to a new path in a private existing directory before first launch, or supply an existing random 32-byte file.

Store the encryption key separately in a secure backup. Also back up the owner secret, provider credentials and configuration under restricted access. Loss of the key prevents the configured database from reopening. Test recovery on an isolated host with delivery paused and outbound network access blocked. Inspect draft counts, profile identities and outstanding receipts before resuming any delivery. A restored snapshot can contain old queued jobs and revoked keys. Reconcile with the networks and rotate keys before resuming.
