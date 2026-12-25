# Check a clean Cloudflare installation locally

Use a fresh copy of the source with Node.js 22.19 or later, npm and Git. On macOS or Linux, run these commands from the project root to check the current commit in a new directory. Uncommitted edits and ignored files stay out of the archive.

```sh
set -e
check_dir="$(mktemp -d)"
git archive HEAD | tar -xf - -C "$check_dir"
(
  cd "$check_dir"
  npm ci
  npm run build
  node scripts/check-install.mjs
)
```

To check an unpacked release archive instead, run the final three commands in its root. The npm install needs registry access. The smoke test uses the pinned local Wrangler CLI, a temporary home directory and freshly generated test credentials. It serves the default `wrangler.jsonc` on a random loopback port. The Worker sees a simulated HTTPS origin ending in `.workers.dev`. No Cloudflare sign-in, provider credentials or social posts are required.

A passing run prints four verification messages and exits successfully.

1. HTML, JavaScript, CSS, the application icon and the downloadable agent skill match the build.
2. A first visitor cannot claim the workspace. Anonymous owner and writer requests fail. The configured owner can sign in to an empty workspace with delivery paused and uploads off.
3. A writer can create a draft for its assigned browser profile. Requests for the other profile and owner settings fail.
4. Restarting Wrangler preserves the owner session and unapproved draft in local SQLite. Signing out invalidates the session.

The script removes its temporary credentials and local Worker state on completion. The clean source and dependencies remain in `$check_dir` for inspection.

This is a local runtime check. The [Cloudflare deployment guide](cloudflare.md) covers the separate dashboard flow, secret prompts, account permissions, HTTPS and Access policies. Verify those in a new deployment before connecting real accounts.
