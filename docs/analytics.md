# X analytics

**Analytics starts off with a $0 daily budget.** Opening Analyze, changing a report filter and viewing suggested posting times only read the workspace database. Agents cannot see the reports, schedule lookups or start a refresh. These controls apply to live X API profiles. Browser-only profiles, LinkedIn and the simulator do not import X metrics.

## Getting started

1. In Analyze, choose how many recent posts to request per profile (5 to 100, default 10). Set the workspace's daily analytics budget.
2. For a one-time check, leave daily refresh off, save the budget and confirm a manual refresh on the intended profile. Check the last successful import time before interpreting the report.
3. For ongoing collection, select the profiles to refresh daily and confirm. Each starts at 06:00 the next day in the workspace time zone. If the server is offline, the next available run imports one snapshot per overdue profile. It does not replay missed days.
4. To stop future collection, clear the daily selections and set the daily budget to $0. Existing snapshots expire automatically. Wait for any in-progress lookup to finish before changing settings.

A manual refresh on a scheduled profile replaces its outstanding run and schedules the next one for tomorrow. A failed or interrupted refresh pauses collection for that profile and preserves its last good data. Check the X connection, try a manual refresh and re-enable the daily selection if wanted. A scheduled lookup that would exceed the budget skips to the next day.

## Budget and billing

Each refresh uses the selected profile's OAuth authorization. It requests the [follower count](https://docs.x.com/x-api/users/get-user-by-id) and then [one timeline page](https://docs.x.com/x-api/users/get-posts). There are no automatic paid retries, additional pages or expansions. The reservation uses [standard X read prices](https://docs.x.com/x-api/getting-started/pricing), $0.010 per profile plus $0.005 per requested post.

| Posts requested per profile | Reserved per refresh | Three profiles once daily |
| --------------------------: | -------------------: | ------------------------: |
|                           5 |               $0.035 |                    $0.105 |
|                          10 |               $0.060 |                    $0.180 |
|                          25 |               $0.135 |                    $0.405 |
|                         100 |               $0.510 |                    $1.530 |

- **Reserved** includes the full allowance for every attempt, even after an error or a short page. Manual and scheduled imports share this limit. Changing settings does not clear reservations. The budget resets at workspace midnight.
- **Used** estimates the standard price for returned resources. It is included in the reservation. X may discount eligible app-owner reads or deduplicate reads. The separate workspace usage meter accounts for duplicate resources by UTC day. Estimates can differ from billing, especially when a request fails after leaving Postdesk.
- **Scope** covers analytics requests from this workspace. Publishing, profile lookups, reply checks, other clients and provider price changes are outside this guard. Use the X Developer Console to check charges and manage provider-side spending limits. Postdesk never purchases credits.

## Reading the report

Select 7, 30 or 90 calendar days including today. The account timeline covers original posts and replies, including posts created on X or through another app, when X returns them. Reposts are excluded. Refreshing does not change drafts, delivery status or browser confirmations.

X restricts [non-public metrics](https://docs.x.com/x-api/fundamentals/metrics) to recent posts. Each request starts 29 days before the lookup to stay inside that window. A busy timeline can fill the requested page and leave older posts out. Longer reports build up as you collect data. A 90-day report cannot reconstruct the previous 90 days on first use.

- **Post performance** groups posts by their publication date in the workspace time zone. Each post contributes its latest observed lifetime counters once. Earlier dates can change after a refresh. A post that falls outside the fetched page keeps its last observed totals. Impressions count views and can include repeated views by the same person.
- **Engagements** add likes, reposts, replies, profile clicks and link clicks when available, following [Typefully's definitions](https://support.typefully.com/en/articles/8718148-analytics-page-metrics). Quotes and bookmarks are separate. The rate is 100 times total engagements divided by total impressions. If X omits click data, the engagement count uses the available components and is marked partial. Missing metrics and rates with no denominator are unknown.
- **Followers** use the last successful sample each day. Growth compares the first and last available sample in the range. Daily changes compare consecutive observed samples. All-account reports require a sample for each connected X API profile on a given day. Missing days stay blank.
- **Profile visits** count profile clicks from the sampled posts. **Conversion** estimates net follower change divided by those clicks, as a percentage. It needs at least two sampled days and a positive click count. Follows can come from other sources, unfollows affect the numerator and the click history can cover more time than the follower samples. The result can be negative or exceed 100%.
- **Top posts** include the 100 highest impression counts in the report. All observed posts contribute to totals. **Suggested times** rank up to seven weekday and hour combinations per profile by aggregate engagement rate. An hour needs at least two distinct posts with positive impressions and some engagement across the group. These are historical patterns, not forecasts.

Postdesk stores post IDs, dates, numeric metrics, daily follower counts and up to 500 characters of each post as an encrypted preview. The local server timer or cloud alarm expires observations outside the 90-day window even after daily refresh is disabled. An offline server resumes cleanup when it starts. Deleted or edited posts may remain in historical data until expiry.

## Owner endpoints

- `GET /api/analytics?days=30&accountId=1` returns a cached report. Omit `accountId` for all connected X API profiles.
- `POST /api/analytics` with `action: "settings"` takes `dailyLimit` in thousandths of a US dollar, `limit` in posts and `accountIds` for daily collection. An empty list disables daily collection.
- `POST /api/analytics` with `action: "refresh"` takes one `accountId`. Check that profile's `error` and `lastAt` in the returned summary.

Both writes require the current owner session, same-origin request, the owner header, `confirm: true` and the current `summary.revision`. A stale revision returns HTTP 409. Review the new budget state before confirming again.
