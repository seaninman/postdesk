# Postdesk

Postdesk is a self-hosted editor for people managing several X accounts and a personal LinkedIn profile. Write a draft yourself or give each product's AI agent access to its own accounts. Review every post in one workspace.

**Browser publishing is the default for X.** Postdesk opens the X composer with your text. You check the active account and click **Post** on X. This path needs no X developer app and makes no billable X API request, even for posts with links. Scheduling and LinkedIn use optional provider integrations.

![Postdesk editor showing a sample draft, account destinations and feed preview](docs/workspace.png)

## Run locally

Use Node.js 22.16 or newer and npm. Run these commands on a trusted computer.

```sh
git clone https://github.com/seaninman/postdesk.git
cd postdesk
npm ci
npm run build
npm start
```

Open [127.0.0.1:4317](http://127.0.0.1:4317) and enter an owner password of at least 20 characters twice. Choose **Create workspace**. The workspace starts empty. Its SQLite database and files persist between restarts. You can stop the server with Ctrl+C and start it again with `npm start`.

For a separate sandbox with fictional accounts, run `npm run demo` instead of `npm start`. Demo mode simulates delivery, has no owner authentication and is intended only for local testing. See [setup and recovery](docs/operations.md) for configuration and storage.

## Publish your first X draft

1. Choose **Accounts → Add account**. Enter the display name and X handle for a product you manage. Select **Add X account**. Repeat for each product. Browser profiles are local labels. Adding one does not sign you in to X.
2. Choose **New draft** and select the intended profile. Write the post or open an agent's draft. Review the text, links, attachments and destination.
3. Choose **Review & publish**, then **Publish to X**. **Check the active handle on X before posting.** Postdesk cannot switch X accounts for you. If the handle differs, switch to the intended account and recheck the draft.
4. Finish any thread, attachments, image descriptions or disclosures in X. For a quote, choose **Open original on X**, select **Quote** and paste the text. Click **Post** there.
5. Return to Postdesk, paste the link into **Published post URL** and select **Confirm posted**. Until then, the draft stays under **Drafts** as **Awaiting confirmation**. If you decided against posting, select **Return to draft** to edit it again.

![Reviewing the intended X handle and the steps to finish a post in the browser](docs/handoff.png)

X's [Web Intent](https://docs.x.com/x-for-websites/post-button/guides/web-intent) passes prefilled text in a URL. X receives that text when you open the composer, even if you later decide against posting. The link may appear in browser history. See [security boundaries](SECURITY.md).

## Choose a publishing path

| Goal                                                 | How it works                                                                                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Publish to one X account in the browser              | Use a local X profile. You make the final click and record the published link.                                                                  |
| Prepare drafts through an AI agent                   | Grant a writer specific account IDs. Use REST or any compatible stdio MCP client. No provider API credentials are needed for browser drafts.    |
| Schedule X posts or publish directly through the API | Authorize the X profile through OAuth, review provider charges and explicitly enable API delivery.                                              |
| Publish to LinkedIn or cross-post                    | Connect a personal LinkedIn profile. A combined draft also requires an API-connected X profile. You can edit each network's copy independently. |

![Add account dialog showing the default browser option and optional X API connection](docs/accounts.png)

**API delivery starts paused.** You can still use the browser workflow. The API worker runs only while Postdesk is running and requires owner approval for each scheduled or immediate delivery. Provider access and charges vary. See [X and LinkedIn setup](docs/providers.md).

## Give an agent a writing assignment

Open **Agents**, create a writer, and grant only the accounts it needs. The server saves its key in a private file. Give the agent access to that file alone. The [integration guide](docs/agents.md) includes MCP configuration, REST requests and retry behavior.

A writer can create drafts, upload images, revise its own editable work, propose dates and inspect its own queue. A proposed time never triggers delivery. Only the owner can start the browser handoff or approve an API send.

## Scope

Postdesk serves one trusted owner and scoped writers. It supports text, X threads and up to four JPEG or PNG images per entry. **Plan** shows the weekly calendar. **Analyze** summarizes local delivery records. It does not fetch engagement metrics. Previews approximate the destination feed.

Video, LinkedIn organization pages and multi-tenant hosting are outside the current scope. The project is independent of X, LinkedIn and Typefully.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and [SECURITY.md](SECURITY.md) for responsible disclosure. Postdesk is available under the [MIT License](LICENSE).
