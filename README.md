# Postdesk

[Website](https://postdesk.fyi/) · [Watch the one-minute tour](https://postdesk.fyi/#tour) · [Run locally](#run-locally) · [Deploy to Cloudflare](#deploy-to-cloudflare) · [Connect an agent](#give-an-agent-a-writing-assignment) · [Contribute](CONTRIBUTING.md)

Postdesk is a self-hosted workspace for publishing to multiple X accounts, LinkedIn profiles and company Pages. Write a thread, adapt it for LinkedIn and schedule both versions on one calendar. Give each AI agent access to just the accounts it writes for.

![Postdesk editor showing a fictional product launch, two destinations and an X thread preview](docs/workspace.png)

**Try it without social accounts.** Follow the [local setup](#run-locally) and start with `npm run demo`. The screenshots use fictional profiles and drafts. The demo simulates publishing.

**Create your first draft.** The [setup wizard](docs/setup.md) walks you through adding an account, choosing whether to invite an agent and starting a private draft. You can skip the wizard and return later.

**Host it privately.** Each installation belongs to one owner. Writers need approval to publish by default. Keep your workspace behind [access controls](SECURITY.md) and use your own provider credentials. X API delivery starts paused. X may charge for reads and posts. You can also [finish posts manually](#publish-manually-in-the-browser) without developer credentials.

## Deploy to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/seaninman/postdesk)

The button sets up a **new text-only workspace** with Workers, static assets and a SQLite-backed Durable Object. Your agents can draft while your computer is off. Review is the default for posts and schedules. Start with the [Cloudflare setup guide](docs/cloudflare.md) for the two required secrets and private access. For [small media uploads on Workers Free](docs/free-media.md), enable private SQLite attachments. Automatic profile picture processing and larger videos use the [optional paid deployment](docs/cloudflare.md#enable-media).

To verify a fresh build without cloud credentials, run the [local Cloudflare installation check](docs/install-test.md).

Already using Postdesk locally? Read the [migration guide](docs/migration.md) before opening a cloud workspace with a new encryption key.

## Run locally

Use Node.js 22.19 or newer and npm. For MP4 support install FFmpeg with `ffprobe` on the server PATH. Run these commands on a trusted computer.

```sh
git clone https://github.com/seaninman/postdesk.git
cd postdesk
npm ci
npm run build
npm start
```

Open [127.0.0.1:4317](http://127.0.0.1:4317) and enter an owner password of at least 20 characters twice. Choose **Create workspace**. The workspace starts empty. Its SQLite database and files persist between restarts. You can stop the server with Ctrl+C and start it again with `npm start`.

For a separate sandbox with fictional accounts, run `npm run demo` instead of `npm start`. Demo mode simulates delivery, has no owner authentication and is intended only for local testing. See [setup and recovery](docs/operations.md) for configuration and storage.

## Publish through the X API

X API is the default for new X profiles. Authorize each handle once, then publish as that account even when your browser is signed in to a different one.

1. Create one confidential OAuth 2.0 Web App with read and write access in the [X Developer Console](https://console.x.com/). Register the callback shown in **Workspace settings → X API setup**. The default is `http://127.0.0.1:4317/oauth/x/callback`.
2. Save the OAuth client ID and client secret in that settings screen. Postdesk encrypts the pair locally. Review [X pricing](https://docs.x.com/x-api/getting-started/pricing) and set spending limits before authorization. Account lookups can incur charges.
3. Select **Accounts → Add account → X API → Continue to provider**. Check the handle on X and authorize it. Repeat for each product using the same app.
4. Select **Workspace settings → API delivery → Enable API delivery** when ready. This applies to all connected providers. A server override may lock this control.
5. Select the API profile and choose **New draft**. Attach up to 20 JPEG or PNG images, or one MP4 per X post. Use **Review & publish** or **Schedule**. Verify the author, content, audience and media before approving delivery.

![X account setup with API publishing selected and browser publishing available](docs/accounts.png)

**Upgrading a browser profile?** Use the **Connect** link in its draft to check the handle during authorization. The API profile has a separate ID. Use **Choose destinations** to move an existing draft to the matching API profile. Review agent permissions separately. Browser drafts and grants do not migrate automatically.

## Review a reply

Open an agent's reply draft, or choose **Reply, quote or add disclosures → Reply** and paste the original X link. Postdesk shows the original above your reply when available. Click the author to view the source on X. Use **Edit link** to change the original without rewriting your reply.

If the operator has [enabled paid checks](docs/providers.md#reply-previews), select **Check reply** and confirm the X credit use. A checked post can show profile photos and media. Use **Review & publish** for an eligible mention or quote, or schedule at least five minutes before the 24-hour check expires. X can still decline delivery.

For a single X destination without confirmed API eligibility, choose **Reply on X**, review, then choose **Reply on X** in the dialog. Check both the active account and the original on X before sending. Opening the X composer automatically moves the reply to **Posted** as **Unverified**. No link is required. If you cancel, select the reply under **Posted** and choose **Move back to drafts**. See [preview privacy and reply limits](docs/providers.md#reply-previews).

## Publish manually in the browser

1. Choose **Accounts → Add account → Browser**. Enter the display name and X handle for a product you manage. Select **Add X account**. Repeat for each product. Browser profiles are local labels. Adding one does not sign you in to X.
2. Choose **New draft** and select the intended profile. Write the post or open an agent's draft. Review the text, links, attachments and destination.
3. Choose **Review & publish**, then **Publish to X**. **Check the active handle on X before posting.** Postdesk cannot switch X accounts for you. If the handle differs, switch to the intended account and recheck the draft.
4. Finish any thread, attachments, image descriptions or disclosures in X. For a quote, choose **Open original on X**, select **Quote** and paste the text. Click **Post** there.
5. For original posts and quotes, return to Postdesk, paste the link into **Published post URL** and select **Confirm posted**. Until then, the draft stays under **Drafts** as **Awaiting confirmation**. If you decided against posting, select **Return to draft** to edit it again.

![Reviewing the intended X handle and the steps to finish a post in the browser](docs/handoff.png)

X's [Web Intent](https://docs.x.com/x-for-websites/post-button/guides/web-intent) passes prefilled text in a URL. X receives that text when you open the composer, even if you later decide against posting. The link may appear in browser history. See [security boundaries](SECURITY.md).

## Choose a publishing path

| Goal                                                 | How it works                                                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Publish to one X account in the browser              | Use a local X profile. You make the final click and record the published link.                                                                                                             |
| Prepare drafts through an AI agent                   | Grant a writer specific account IDs. Use REST, hosted MCP or a local stdio bridge. No provider API credentials are needed for browser drafts.                                              |
| Schedule X posts or publish directly through the API | Authorize the X profile through OAuth, review provider charges and explicitly enable API delivery.                                                                                         |
| Publish to LinkedIn or cross-post                    | Use [LinkedIn setup](docs/providers.md#linkedin) to connect a personal profile. A combined draft also requires an API-connected X profile. You can edit each network's copy independently. |

**API delivery starts paused.** You can still use the browser workflow. The API worker runs only while Postdesk is running and requires owner approval unless you explicitly enable automatic X publishing for a writer. Provider access and charges vary. See [X and LinkedIn setup](docs/providers.md).

## Delete or recover a draft

Open a draft, choose **Draft actions (•••) → Move to Trash**, and confirm. To delete an archived draft, open **Filter drafts → Archive** first. Use **Archive** to keep a draft indefinitely.

Open **Trash** beside workspace settings in the sidebar. Select a draft and choose **Restore draft** to return it to Drafts within 30 days, or **Delete permanently** and confirm to remove it immediately. Each draft shows its automatic deletion date. Trash only affects unpublished drafts.

## Give an agent a writing assignment

![Agents and integrations with setup guides for Grokbot, Claude Code, Cursor, MCP, REST and webhooks](docs/agents.png)

Open **Agents**, create a writer, and grant only the accounts it needs. Local installs save a private key file. Cloudflare shows the key once. Give each agent only its own key. The [integration guide](docs/agents.md) includes MCP configuration, REST requests and retry behavior.

Open **Agents** to [choose a connection](docs/agents.md#pick-a-connection). Copy the endpoint from **Hosted MCP**. For the optional instructions, choose **Agent skills → Download agent skill**. The [skill](skills/postdesk/SKILL.md) contains instructions only. Provide credentials separately through your client's secret settings.

- [Request a revision](docs/suggestions.md) from the original writer in **Comments**. Compare the proposed text and choose whether to apply it.
- Give a writer [posting time access](docs/agent-schedule.md) per account to maintain recurring slots and propose the next available time.
- Optionally configure [signed webhooks](docs/webhooks.md) for drafts, comments, revision requests and publishing events. Webhooks and schedule management start off.

A writer can create drafts, upload media, revise its own editable work, propose dates and inspect its own queue. A proposed time never triggers delivery. Only the owner can start a browser handoff or schedule delivery.

For unattended original X posts, open **Agents → Publishing → Set up** for the intended writer and API profile. Set a rolling 24-hour limit and confirm. The writer must [request immediate publication](docs/agents.md#automatic-x-publishing) explicitly. Existing drafts stay unchanged. Anyone with the authorized key can publish publicly and spend your X credits.

## Review and plan

- Open **Comments** below the draft title to give a writer feedback. The originating agent can read and reply only while the draft is in scope. The owner resolves conversations. See [writer feedback](docs/agents.md#draft-feedback).
- Select the timestamp or **Activity** to compare and restore one of the last 20 content edits saved after upgrading. Restoring creates a new draft version, keeps the current planned time and never approves publication.
- Choose **Workspace settings → General → Appearance** for System, Light or Dark. Appearance stays in your browser.
- Use [polls, reply audiences, thread finishers and X Articles](docs/post-formats.md) or [LinkedIn company Pages, mentions, PDF carousels, video and reposts](docs/linkedin-pages.md). The owner reviews these formats before publishing.
- Use [Plan](docs/calendar.md) to group a launch and schedule follow-ups. A linked quote becomes a manual draft when X requires the browser. Cancel outstanding launches before rolling back to a version without launch support.

![Week view with scheduled posts across three fictional X accounts and one LinkedIn profile](docs/calendar.png)

## Scope

Postdesk serves one trusted owner and scoped writers. It supports text, X threads and up to 20 JPEG or PNG images (5 MB each) or one video per entry. Put photos and video in separate thread posts on X. Postdesk accepts H.264 MP4 files with optional AAC audio, 0.5 seconds to 20 minutes long, up to 32 MB on Cloudflare SQLite or 100 MB locally and with the paid processor. Previews approximate the destination feed.

**[Plan](docs/calendar.md)** offers Week, Month and Flex views, per-account weekday slots and drag-and-drop scheduling. Moving a planned draft keeps it unapproved. Moving a scheduled post requires owner confirmation. Drag a card onto another to swap their times, or use the clock button. Undo the latest calendar change within 60 seconds.

**[Analyze](docs/analytics.md)** opens by default in a configured workspace. Compare engagement, rank posts and review suggested times. X reports support a daily budget and CSV export. [LinkedIn member analytics](docs/analytics.md#linkedin-member-analytics) requires a separate approved Community Management app. Both refresh schedules start off. Opening a report uses saved data.

Multi-tenant hosting is outside the current scope. The project is independent of X, LinkedIn and Typefully.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and [SECURITY.md](SECURITY.md) for responsible disclosure. Postdesk is available under the [MIT License](LICENSE).
