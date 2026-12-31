# Optional Google Analytics on postdesk.fyi

This patch targets the separate `postdesk-landing` Cloudflare Worker. The app and demo do not import this directory. Merging this PR does not change the live website.

## Apply and test locally

Start in this repository with Node.js 22.22.3, Git and Chrome. Set `LANDING` to a clean, disposable copy of the marketing Worker source containing its own `worker.mjs`, `build.mjs`, `src/` and `public/`. Use the December 27 build with the interactive demo link. Check the current source before applying to a newer version. Stop on any patch conflict.

```sh
set -e
npm ci
PATCH="$PWD/marketing/postdesk-landing.patch"
(
  cd "${LANDING:?Set LANDING to the marketing source copy}"
  grep -q '"name": "postdesk-landing"' wrangler.jsonc
  git apply --check "$PATCH"
  git apply "$PATCH"
  npm ci
  npm test
)
node marketing/check.mjs "$LANDING"
```

The browser test runs the real Worker in local Miniflare. It fetches the Google tag only after simulated opt-in. It intercepts all measurement requests, outbound navigation and votes. Set `CHROME_PATH` if Chrome is installed in a nonstandard location. Set `PREVIEW_DIR` to an existing directory to save screenshots at 320, 390 and 1440 pixels.

## Measurement boundaries

The public site starts with Google Analytics disabled. A visitor can opt in, decline or change their choice under **Analytics settings**. Global Privacy Control and Do Not Track override opt-in. Analytics cookies are host-only. Preferences and analytics cookies last up to 180 days. Google sees normal network and browser data, including an IP address during the request, and uses pseudonymous cookie identifiers. The page address comes from the static canonical link. Referrers and query strings are excluded, which limits campaign attribution.

Keep enhanced measurement and advertising features off. The stream receives standard page views and these custom events after opt-in.

| Event                     | Trigger                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `github_click`            | A click or middle click to the Postdesk repository or a page within it                                 |
| `deploy_cloudflare_click` | A click or middle click on the Cloudflare deployment link for this repository                          |
| `paid_hosting_vote`       | A newly inserted vote confirmed by the Worker. Retries, initial state, failures and undo are excluded. |

The existing first-party counters retain their own privacy rules and once-per-tab engagement limits. No database migration is needed. For local rollback, run `git apply -R "$PATCH"` in the patched source directory and rebuild. A production release requires separate approval and a verified previous Worker version for rollback.
