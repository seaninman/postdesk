# Move a private local workspace to Cloudflare

Use this optional one-time transfer from a current, trusted live Postdesk backup into a **new, empty** deployment. The script sends workspace data to the chosen HTTPS origin. Use a private R2 bucket dedicated to that deployment. Migration writes storage and may incur Cloudflare charges. It does not contact X or LinkedIn.

The import preserves profile and draft IDs, encrypted OAuth grants, the encrypted X and LinkedIn app configurations if saved in Postdesk, profile photos, attachments, activity, published receipts and Trash timestamps. Expired Trash may be cleaned up when regular service resumes. Previous writer IDs are reserved and revoked. Owner passwords, sessions, agent credentials and retry keys stay behind. Reconcile any agent retries before issuing replacement keys.

## Prepare the source

1. Stop draft submissions, reconcile outstanding deliveries with the providers, then cancel or finish schedules. Pause delivery and stop the local process. Never run both publishers against the same accounts during cutover.
2. Make a consistent SQLite backup in a protected directory outside the repository and active workspace. Keep the original workspace, encryption key and configuration secure for rollback. The script rejects a source beside `instance.sqlite`, a nonempty WAL, failed integrity checks or active schedules.
3. Keep the original 32-byte binary encryption key. The target must use the same key, encoded as standard base64 in the `WORKSPACE_KEY` Worker secret. Set this **before the first request**. Never print it, paste it into chat or commit it. Configure the new owner password and any provider credentials that were supplied by environment variables via private Worker secrets. Match the local workspace time zone.

## Enable import temporarily

Set `POSTDESK_PAUSED` to the string `true` in the target Worker. Generate a unique random 32-byte migration token in your password manager. Save its base64 text in the Worker secret `MIGRATION_TOKEN` and in a restricted local file outside the project. This secret authorizes writes to the new workspace. Keep the import window short.

If Cloudflare Access protects the origin, allow a temporary service identity only on `/_migration` and `/_migration/media`. Supply its credentials via `POSTDESK_ACCESS_CLIENT_ID_FILE` and `POSTDESK_ACCESS_CLIENT_SECRET_FILE`. Use file paths for these variables. Ensure request bodies and sensitive headers are excluded from diagnostics.

From the project root, set the exact HTTPS origin and private file paths, then run the script.

```sh
POSTDESK_URL=https://app.example.org \
POSTDESK_BACKUP=/private/backup/workspace.sqlite \
MIGRATION_TOKEN_FILE=/private/secrets/migration.secret \
node scripts/cloud-migrate.mjs
```

Before sending any drafts or uploads, the client checks that the destination knows the migration token and the matching live database fingerprint. Requests are signed and expire after five minutes. Redirects are refused. The JSON manifest may be up to 8 MB, including cached profile photos. Attachments stream separately to R2. The importer checks their SHA-256 checksums before committing all database rows together. It reports aggregate counts only.

## Verify and finish

1. Remove `MIGRATION_TOKEN` from the Worker, retire the temporary Access credential and protect or dispose of its local files according to your secrets policy. Keep the server paused.
2. Sign in to the cloud workspace and check account handles, drafts, attachments, posted receipts and the empty queue. Register the exact HTTPS callbacks displayed in settings with each provider. Confirm provider configuration before any reauthorization. Account lookups can incur charges.
3. Reissue scoped writer keys. Submit one test draft and verify its intended account. Remove the `POSTDESK_PAUSED` override when ready. Saved delivery stays paused until the owner explicitly enables it. Keep the old publisher stopped.

If interrupted, retry from the same backup only while the destination remains empty. Previously uploaded objects reuse the same content-based keys. HTTP 409 means the target has existing data or the import already completed. Check its state before retrying. Uncommitted objects under the private R2 `migration/` prefix can remain after a failed transfer. Successful imports continue to reference those objects.

For rollback, pause the cloud publisher and stop submissions there. Reconcile new drafts, queued work, provider receipts and any rotated OAuth grants before restoring local access. Restart the original workspace with delivery forced off until the queue and authorizations are verified. Restoring a backup cannot recall posts or automatically merge changes.
