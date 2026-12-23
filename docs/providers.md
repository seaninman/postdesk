# X and LinkedIn

## Browser publishing on X

The optional browser workflow needs only a local profile and a browser. Select **Accounts → Add account → Browser**, enter the X name and handle, then select **Add X account**. You can use the same handle in a separate OAuth connection later. The two profiles have independent IDs and agent grants.

For an ordinary post, select a single X destination and use **Review & publish → Publish to X**. The [X Web Intent](https://docs.x.com/x-for-websites/web-intents/overview) opens a composer in your browser or X app. Postdesk makes no X API call to deliver this draft. **Check the active handle in X.** The local account is your intended destination and cannot control the browser session.

- **Text and links.** Review the [prefilled content](https://docs.x.com/x-for-websites/post-button/guides/web-intent) in X. If needed, copy it manually. Opening a prefilled link shares the text with X. Browser history may retain it.
- **Threads and attachments.** Only the first entry can be prefilled. Use **Copy text** for the remaining entries and add them in order in the X composer. Download each file, attach it to the right post and for images use **Copy alt text** for its description.
- **Replies and quotes.** Check the reply target in X. A quote uses **Open original on X** instead of the prefilled composer. Select **Quote** on X and paste the reviewed text. Apply required disclosures in X.
- **Confirmation for originals and quotes.** Click **Post** on X and verify the result. Paste the public link in the form `https://x.com/handle/status/12345` into Postdesk. For a thread use the first post's link. **Confirm posted** records your confirmation once. The server checks the URL format and handle locally. It does not verify publication, content or thread completeness with X.

If the browser blocked the window, allow pop-ups for the Postdesk origin. If you closed the review dialog, find the pending item under **Drafts → Confirm X post**. Check the profile before retrying to avoid a duplicate. Choose **Open X again** to finish posting or **Return to draft** to resume editing.

## Reply previews

The editor, preview and review dialog show the original above the reply. In live mode, opening a saved reply without supplied context requests its public post ID through [X oEmbed](https://docs.x.com/x-for-websites/oembed-api). Postdesk sends no draft text, browser session or OAuth credentials with that request. It extracts plain text and author details and caches successful previews in workspace memory for up to 15 minutes. The date comes from the post ID when available. Private, deleted or restricted posts may be unavailable. Click the author to open the full conversation. Scroll within the card to see long originals. **Edit link** changes the reply target and clears mismatched context.

An [agent-supplied preview](agents.md) is stored with the draft and labeled unverified. The browser loads profile photos and attachment thumbnails directly from X’s image CDN. Select **Check on X** to request a public preview. Neither source changes the reply target. The original text is excluded from the composer.

Set `X_REPLY_CHECKS=true` to let an owner select **Check reply** for an X API profile. Leave `X_REPLIES_ENABLED` unset for self-service apps. Only after separate confirmation does Postdesk use the selected account’s OAuth grant for a [post lookup](https://docs.x.com/x-api/posts/get-post-by-id) with author, attachment and referenced post expansions. [X bills per resource](https://docs.x.com/x-api/getting-started/pricing). The original and author are estimated at $0.015 combined, plus any other billed resources. No automatic paid lookups or retries occur. Public results are encrypted in the workspace cache for up to 24 hours per account and post. The check does not edit the draft or send its text to X.

If X returns a mention of the selected account ID or a quoted post authored by that ID, **Review & publish** enables an immediate owner-approved reply. Scheduling is unavailable for these checks. Incomplete evidence, protected originals, a different destination or an expired check cannot authorize direct delivery. X makes the final decision. The owner can still choose **Reply on X** in draft actions.

With a single X destination, browser profiles and API profiles without confirmed reply access use **Reply on X**. Review, then select **Reply on X** again. Verify the active account and reply target. If the composer loses the target, copy your text and reply from the original post instead. Opening X moves the reply to **Posted** as **Unverified**. You still send the reply on X. Postdesk opens your next available draft and excludes unverified replies from delivery counts. If you cancel in X, select the reply under **Posted** and choose **Move back to drafts**. A blocked popup leaves the reply in Drafts. If saving the move fails, check X before reopening the composer. If API replies are enabled, the browser option is in the draft actions menu.

## Browser profile removal

Choose **Accounts → Remove** next to a browser profile. If editable drafts remain, confirm **Move drafts and remove** to move them to the same X handle’s API profile. This keeps them as drafts. If there is no matching profile, change the destinations first. Resolve any pending browser handoffs, restore archived drafts and revoke any active grants for this browser profile before removing it. Published history stays attached to the old local ID. Adding the browser handle again restores the profile without moving drafts back or restoring revoked access.

## API publishing

The server uses the official X and LinkedIn APIs for unattended schedules, direct API delivery and LinkedIn member posts. No credentials or permissions transfer from another scheduler. Provider tests use simulated responses only.

Keep API delivery paused while configuring OAuth. This setting pauses API delivery, including scheduled jobs. Account lookups during authorization can still cost money. See [operations](operations.md) for the activation and recovery procedure.

After configuring credentials, choose **X API** or **LinkedIn** in **Add account** and complete the provider's authorization. Verify the returned identity and local ID before assigning it to any agent. An API profile uses its own OAuth grant by default. For a single X destination, **Draft actions → Finish in browser** opens the manual alternative. LinkedIn and combined X plus LinkedIn drafts require API delivery.

## Credentials and authorization

For X, use **Workspace settings → X API setup** or set the two environment variables below. The server encrypts saved credentials. When replacing a secret for an existing account, keep the same client ID. Keep these variables on the server. Never include them in client bundles, agent settings, shared screenshots or source control. Use a separate connection for every profile. Authorize the intended account in its browser session and check the returned identity before granting an agent access.

| Variable                                       | Purpose                                                                                                                                                                          |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `X_CLIENT_ID`, `X_CLIENT_SECRET`               | OAuth 2.0 credentials for a confidential X app. Use the OAuth client credentials instead of an app-only bearer token.                                                            |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Credentials for a LinkedIn application with Sign In with LinkedIn using OpenID Connect and Share on LinkedIn.                                                                    |
| `LINKEDIN_NATIVE_PKCE`                         | Optional. Set to `true` only when LinkedIn has enabled native PKCE for the app. In this mode the client secret is omitted.                                                       |
| `LINKEDIN_VERSION`                             | Defaults to `202611`. Check the [LinkedIn migration schedule](https://learn.microsoft.com/en-us/linkedin/marketing/integrations/migrations) before the November 16, 2027 sunset. |
| `X_REPLY_CHECKS`                               | Optional owner-confirmed paid preview and eligibility checks. Off by default.                                                                                                    |
| `X_REPLIES_ENABLED`                            | Bypasses Postdesk’s per-post check. Leave off unless X confirms broader access for your app. Cannot override X restrictions.                                                     |
| `X_QUOTE_ENABLED`                              | Leave off unless Enterprise quote access has been confirmed.                                                                                                                     |

Register the exact callback used by the running server in each provider's app settings. For the default loopback server, the paths are `http://127.0.0.1:4317/oauth/x/callback` and `http://127.0.0.1:4317/oauth/linkedin/callback`. To use HTTPS, configure `PUBLIC_ORIGIN` as the trusted HTTPS origin without a trailing slash and use that same origin for both callbacks. The Node server still listens on loopback and requires a separately configured TLS proxy that preserves the original host. Keep the browser on that origin throughout the connection flow. Do not expose the local application through a public tunnel.

### X

If X shows **Something went wrong** before asking for consent, check the saved credential type and callback first. In the [X Developer Console](https://console.x.com/), select the app, configure **User authentication settings** for a Web App and register the exact callback shown by Postdesk. Under **Keys and Tokens** find the **OAuth 2.0 Client ID and Client Secret**. The API Key and API Key Secret belong to a different flow. Replace both fields together in **Workspace settings → X API setup**, then start a fresh connection. Postdesk warns when a value resembles an API Key. This format check cannot verify credentials with X.

Use the [X Developer Console](https://docs.x.com/fundamentals/developer-portal) to configure an OAuth 2.0 confidential client with read and write access. Postdesk uses [authorization code with PKCE](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token) and requests `tweet.read tweet.write users.read media offline.access`. X now lists [media as the upload scope](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code). The application obtains the account ID and handle from [the authenticated user endpoint](https://docs.x.com/x-api/users/get-my-user).

Postdesk requests `profile_image_url` during the existing OAuth identity lookup. It downloads the image from X’s image host without forwarding the account token, then keeps a small copy in the workspace database. Displaying the profile or opening Analyze uses no additional X API reads. Use **Add account** to reauthorize an existing API profile if its picture changes. Reauthorization includes a potentially billable user lookup. Browser profiles use initials.

Every X profile gets a separate grant under the same developer app. Switch to the right profile on X before each authorization. Connecting a previously linked identity renews that grant. Reauthorize when access is revoked or refresh fails.

### LinkedIn

Enable [Sign In with LinkedIn using OpenID Connect](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2) and [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin). The adapter requests `openid profile w_member_social`. It retrieves the member's subject ID from the userinfo endpoint and publishes to that person's public feed. Organization pages and private audiences are outside this version's scope.

The [standard flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow) documents an HTTPS callback. If LinkedIn declines a loopback callback, use an approved HTTPS configuration or obtain [native PKCE enablement](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow-native) from LinkedIn. Native PKCE uses a literal loopback IP and the system browser. A local configuration flag alone cannot grant the entitlement.

Plan for reauthorization around 60 days, or earlier after revocation. LinkedIn limits [programmatic refresh](https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens) to approved partners. The standard adapter refreshes only when LinkedIn supplies a refresh token.

## API publishing boundaries

- **X accounts.** Give each product its own distinct editorial purpose and select one X target per draft. X prohibits duplicate or substantially similar automated posts across accounts. An exact-text check cannot determine whether two posts are substantively different. Review the [automation rules](https://help.x.com/en/rules-and-policies/x-automation) before enabling any workflow.
- **Replies and threads.** A thread sends each continuation as a reply to the preceding confirmed post. The first-post reply gate does not disable thread continuations. X documents [self-serve reply restrictions](https://docs.x.com/x-api/posts/manage-tweets/introduction) based on a prior mention or quote. Verify self-thread behavior with the selected account before relying on it. This workflow requires human approval. Consult [X automation rules](https://help.x.com/en/rules-and-policies/x-automation) and [X developer guidelines](https://docs.x.com/developer-guidelines) before considering automated replies.
- **Quotes and disclosures.** [X's create endpoint](https://docs.x.com/x-api/posts/create-post) reserves quote posts for Enterprise customers. For agent requests, use `made_with_ai` for AI-generated media and `paid_partnership` for paid promotion where applicable. These flags apply to all posts in the X target. Users review any required disclosures in the final content.
- **Video.** For X choose **Add video** and attach one H.264 MP4 with optional AAC audio per post. Postdesk limits uploads to 100 MB and 0.5 seconds to 20 minutes. Keep images on a separate post. The server uses [chunked video upload](https://docs.x.com/x-api/media/quickstart/media-upload-chunked) and waits for processing before posting. If processing fails or times out, check the draft status before retrying. The original file can contain private metadata.
- **Images.** Postdesk accepts up to four JPEG or PNG images per post, up to 5,000,000 bytes each, with descriptions up to 1,000 characters. X uses [media upload](https://docs.x.com/x-api/media/upload-media) and [metadata](https://docs.x.com/x-api/media/create-media-metadata). LinkedIn uses [Images](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api) and [MultiImage](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api). Write-only LinkedIn grants cannot poll image status. Image processing can delay or prevent a post even after a successful upload.
- **LinkedIn text.** The [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) replaces the older UGC endpoint shown in some self-service examples. Postdesk escapes [reserved markup](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format) to preserve literal text. It does not build tagged mentions or article previews. Verify the app's access to the versioned Posts and Images endpoints before depending on them.
- **Delivery.** Publication across platforms, images and thread entries is sequential. A later failure can leave earlier parts visible. Keep the saved receipts and inspect each destination after a timeout, missing receipt or server error. Never assume an ambiguous write failed. Avoid resubmitting the draft until you have checked what was published.

## API budget and limits

Open **Usage** with the gauge immediately left of Trash in the sidebar footer. Choose **Set balance**, copy the current paid and free X credit amounts in USD from the [X Developer Console](https://console.x.com/), then save. Repeat after top-ups, credit expiry or activity in other apps. Updating the balance preserves the chart and resets the deduction from your entered total. The paid and free split is the last entry. The estimated remaining total covers all X API profiles in this workspace.

**Alerts** defaults to $25, $10 and $5 remaining. Adjust the three levels in descending order. The gauge shows a warning dot, and the owner sees a dismissible alert in the app. No automatic recharge, posting block or billing API request occurs. Only an owner can read usage or change alerts. The [X usage API](https://docs.x.com/x-api/usage/get-usage) reports Post usage. Check the Developer Console for the actual credit balance.

The 7-day and 30-day views group activity by workspace calendar day, account or operation. Tracking starts with this version. The time estimate uses up to seven tracked calendar days, including today. Confirmed posts and replies use the standard create rate or the URL rate if the text contains a link. Estimates include profile reads, post reads ($0.005 per resource), expanded posts and users on reply checks, and media descriptions. Repeat reads of a resource within a UTC day count as activity with no additional estimated cost. Uploads are counted separately without an assigned price. Public previews, browser handoffs, simulations and agent draft creation do not incur estimated X charges.

Estimates can differ from X due to special pricing, deduplication, uncertain delivery, additional charges or usage outside this installation. Postdesk stores daily aggregates and hashes of read resource IDs for deduplication. It removes older hashes on the next day's reads. The usage ledger contains no post text, access tokens or API response bodies. Usage history and settings are local to each workspace and are excluded from the one-time cloud import.

At review on December 23, 2026, [X's pay-per-use pricing](https://docs.x.com/x-api/getting-started/pricing) listed $0.015 per ordinary create, $0.20 per create containing a URL, $0.005 per media metadata request and $0.010 per standard user read. X does not list a separate upload price for MP4 files in this table. Check actual billing in the console. Each thread entry is a separate request. Check the console for current charges, set a provider spending limit and review auto-recharge before granting access. These rates do not establish a monthly total or cover every possible request.

Check the [X rate table](https://docs.x.com/x-api/fundamentals/rate-limits) for per-user and per-app limits. LinkedIn's [rate-limit guidance](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits) directs developers to the app's analytics for actual endpoint quotas. Confirm LinkedIn terms and any fees for the specific app. Postdesk makes no assumption that provider access is free.

## Acceptance and rollback

Run `node --test test/providers.test.mjs` to verify request formation and failure handling without contacting social networks. Before using API delivery, verify authorization separately for each destination. Review and approve a single proposed post, its audience, media and expected cost before each initial live test. Confirm author, exact text, attachments and link on the destination itself. Test threads separately because individual entries can succeed or fail independently.

To stop delivery, stop the live worker first. Resolve pending items before restarting it. Revoke the app grant in each affected network's connected-app settings and revoke the affected agent key. Handle already published posts directly in the provider account with the owner's approval. Removing access cannot undo publication or API charges.
