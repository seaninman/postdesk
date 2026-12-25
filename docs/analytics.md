# Analyze

Postdesk opens Analyze on normal loads. First-time setup and account authorization have their own return screens. Opening reports and switching tabs never starts a provider refresh.

## X analytics

**Analytics starts off with a $0 daily budget.** Opening Analyze, changing a report filter and viewing suggested posting times only read the workspace database. Agents cannot see the reports, schedule lookups or start a refresh. These controls apply to live X API profiles. Browser-only profiles, LinkedIn and the simulator do not import X metrics.

## Getting started

1. Open **Workspace settings → X analytics** or **Analyze → X performance → Settings**. If a refresh is blocked, choose **Adjust daily limit** in the refresh dialog. Choose how many recent posts to request per profile (5 to 100, default 10). Set the workspace's daily analytics budget.
2. For a one-time check, leave automatic refresh off, save the budget and confirm a manual refresh on the intended profile. Check the last successful import time before interpreting the report.
3. For ongoing collection, select the profiles and frequency, then confirm. Daily reads begin at 06:00 the next day in the workspace timezone. Existing daily schedules stay on that setting. Faster schedules start at the next matching hour, possibly today. Every 12 hours runs at 06:00 and 18:00. Every 6, 3, 2 or 1 hours starts its daily cycle at midnight. Missed runs after downtime result in one snapshot per overdue profile.
4. To stop future collection, clear the selected profiles and set the daily budget to $0. Existing snapshots expire automatically. Wait for any in-progress lookup to finish before changing settings.

A manual refresh on a scheduled profile replaces its outstanding run and schedules the next one for the next matching hour (tomorrow at 06:00 for daily reads). A failed or interrupted refresh pauses collection for that profile and preserves its last good data. Check the X connection, try a manual refresh and re-enable automatic refresh if wanted. A scheduled lookup that would exceed the budget skips to the next day.

## Budget and billing

Each refresh uses the selected profile's OAuth authorization. It requests the [follower count](https://docs.x.com/x-api/users/get-user-by-id) and then [one timeline page](https://docs.x.com/x-api/users/get-posts). There are no automatic paid retries, additional pages or expansions. The reservation uses [standard X read prices](https://docs.x.com/x-api/getting-started/pricing), $0.010 per profile plus $0.005 per requested post.

| Posts requested per profile | Reserved per refresh | Three profiles once daily |
| --------------------------: | -------------------: | ------------------------: |
|                           5 |               $0.035 |                    $0.105 |
|                          10 |               $0.060 |                    $0.180 |
|                          25 |               $0.135 |                    $0.405 |
|                         100 |               $0.510 |                    $1.530 |

- **Frequency** multiplies the per-refresh reservation by the number of profiles and scheduled runs per day. For example, three profiles with 10 posts each every six hours need $0.720 daily. Postdesk rejects settings above the chosen budget and never increases the limit automatically.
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
- `POST /api/analytics` with `action: "settings"` takes `dailyLimit` in thousandths of a US dollar, `limit` in posts and `accountIds` for automatic collection. Optional `intervalHours` accepts 1, 2, 3, 6, 12 or 24 and defaults to the existing interval. An empty list disables automatic collection.
- `POST /api/analytics` with `action: "refresh"` takes one `accountId`. Check that profile's `error` and `lastAt` in the returned summary.

Both writes require the current owner session, same-origin request, the owner header, `confirm: true` and the current `summary.revision`. A stale revision returns HTTP 409. Review the new budget state before confirming again.

## LinkedIn member analytics

Member analytics uses a separate read-only grant. The regular [LinkedIn connection](providers.md#linkedin) continues to handle posting. Agents have no access to the settings or reports.

1. Review the [eligibility and verification requirements](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review). LinkedIn requires a registered legal organization, commercial use case, verified business email, privacy policy and verification by a company Page super admin.
2. In the [developer portal](https://www.linkedin.com/developers/apps), create an app without other products. Request **Community Management API** Development tier. Follow the [tier requirements](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview) before production use. Standard tier review requires a demonstration.
3. Open **Analyze → LinkedIn** for a connected member. Copy the **exact** callback URL into the analytics app's authorized redirects under Auth. Its path is `/oauth/linkedin-analytics/callback`.
4. Use the analytics app's client ID and secret in the owner form. Confirm the correct member on LinkedIn. The read grant requests `r_member_postAnalytics` and `r_member_profileAnalytics`. It does not request sign-in or publication. You match the publishing profile to the member on the consent screen. Postdesk cannot independently verify that the two apps refer to the same member.
5. After authorization, select **Refresh from LinkedIn** to import. Daily refresh is optional. It runs at 6 AM in the workspace time zone beginning the next day. A manual refresh advances a scheduled run to tomorrow. Postdesk allows two attempts per member in 24 hours, each with up to 36 reads and no retries. Provider limits also apply. X budgets and authorizations are independent.

The report covers 7, 30 or 90 complete UTC days. [Aggregate post metrics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics) include posts published outside Postdesk. Engagement rate divides reactions, comments and reposts by impressions. Reach and profile views from posts are period totals. [Follower metrics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/follower-statistics) show the current count at refresh and daily new followers. Missing measurements stay blank and counts may differ from the LinkedIn website.

Individual rankings use lifetime metrics for up to six recent LinkedIn posts with Postdesk publication receipts in the selected window. Suggested times use the same weekday and hour threshold as X. Plan uses the 30-day sample. LinkedIn reports stay in the owner interface without CSV export.

Postdesk encrypts the app credentials for the pending authorization, consumes them on callback and stores the analytics token and report separately from publishing. Cached reports expire after 24 hours. Reconnecting clears the previous report and turns daily refresh off. Use **Disconnect analytics** to remove the grant and report from the active workspace. You can also revoke authorization on LinkedIn. See LinkedIn's [storage requirements](https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements) before hosting an integration.
