# Agent posting times

Weekly posting times guide future scheduling suggestions for a profile. A time proposed by a writer remains a draft until the owner approves it. Automatic X publishing has its own separate permission.

## Grant access

1. Open **Agents → Publishing → Posting times** in a live workspace.
2. Select **Allow times** beside an account the writer already has access to. Verify the account, time zone and writer, then confirm.
3. Have the writer read `GET /v2/social-sets` or call `list_social_sets`. Only accounts with this permission show `manage_schedule: true`.

The grant lets anyone with that writer key read and replace the shared weekly schedule for that account. It also lets the writer propose the next available time on its own draft. Other writers' posts, private drafts and their reserved times are never listed by these endpoints. You can still propose a specific `plan_at` with ordinary draft access.

Select **Remove** under **Posting times** and confirm to stop future changes. Removing the account from the writer or revoking its key clears the permission. Reconnecting a removed destination requires a new grant. Existing posting times, draft proposals and approved deliveries stay in place. To restore an earlier schedule, enter its saved values in the posting times editor or submit its seven arrays again with a fresh revision.

## Read the schedule

Use the [writer's normal authentication](agents.md). Examples below use fictional account and draft IDs.

- MCP `get_posting_schedule` with `social_set_id: 42`
- REST `GET /v2/social-sets/42/queue/schedule`

The result contains `social_set_id`, `timezone`, `weekly_slots` and an opaque `revision`. Times are local to the workspace in 24-hour `HH:mm`. Arrays start on Monday and end on Sunday.

## Replace weekly times

Read the schedule first. Save its current arrays if a rollback may be needed. Submit all seven days with the exact revision from the read.

- MCP `update_posting_schedule` with `social_set_id` and the fields below
- REST `PUT /v2/social-sets/42/queue/schedule` with a JSON body

```json
{
  "revision": "<revision from GET>",
  "weekly_slots": [
    ["09:30", "14:00"],
    ["09:30"],
    ["11:15"],
    ["09:30"],
    ["11:15"],
    [],
    []
  ]
}
```

Use at most 12 entries per day and at least one time across the week. Postdesk sorts and deduplicates each day. The server returns the saved schedule and its revision. This never moves a plan or a queued post. After a timeout or HTTP 409, read the current schedule and reconcile changes before submitting again.

## Propose a free slot

- MCP `plan_next_slot` with `social_set_id: 42`, `draft_id: 101` and `version: 3`
- REST `POST /v2/social-sets/42/drafts/101/next-slot` with `{"version":3}`

Use an unplanned draft created by the same writer. For a cross-post, use the first destination and grant posting time access to every destination. The [calendar](calendar.md) chooses the first available slot on the first account in the next 90 calendar days, skipping reservations across all destinations. The response includes the new version, `status: "planned"` and a UTC `plan_at`. No social provider is contacted.

After a timeout, read the draft before retrying. HTTP 409 can mean a stale version, a pending revision request, an existing time proposal, an approved draft or no available time. To replace a proposal intentionally, clear `plan_at` with a versioned draft update first. HTTP 403 indicates missing access. HTTP 404 hides drafts outside the writer's scope.
