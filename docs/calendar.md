# Plan posts and manage posting times

Open **Plan**. Select one or more account names to narrow the calendar. The sidebar account selection limits which accounts appear. Use **Filter** to choose a status, network or tag. **Clear filters** resets the calendar filters.

- **Week** shows the hours of each day. **Month** shows a complete month. **Flex** fits two to six weeks to the window height. Narrow windows use a day-by-day list with the same date range.
- **Display** controls compact cards, network icons, tags, available posting times, Sunday or Monday as the first day, and the display timezone. Changing the timezone changes only how you see the schedule. Recurring times and the editor use the workspace timezone.
- Press **W**, **M** or **F** to switch views, **V** to cycle, **T** for today, the left and right arrows to navigate, and **Esc** to clear calendar filters. Shortcuts are inactive while you type or use a dialog.

## Plan a draft

Choose **+** on a future day, an open hour in Week, or a free posting time. Select the account. Write a new post and optionally add comma-separated tags, or pick an existing draft from that account. The existing draft keeps its content, destinations and attachments. Cross-posted drafts have a single shared time.

A dashed card means **Planned**. The post remains a draft and cannot publish automatically. For a draft that supports scheduling, **Schedule** in the editor also offers **Save as planned draft**. To approve delivery, open the editor and review the schedule, destinations and contents. X replies that require a browser handoff still require manual posting. **Unverified** means Postdesk recorded a handoff without confirming delivery.

## Coordinate a launch

In **Plan → Launch**, choose a saved original draft and a start time. Add one to seven drafts on other profiles. Each profile can appear once in the launch. A zero-minute delay means the follow-up is eligible as soon as the original finishes. Set a delay up to seven days (10,080 minutes) for each follow-up. Review the full content and accounts before choosing **Approve and schedule launch**. This is an owner-only publishing approval. Live API delivery can use credits.

- **Publish post** sends a separate approved post after every destination and thread post in the original succeeds.
- **Quote the original on X** links a single text post on another X account to the first X receipt. Automatic delivery requires the configured Enterprise quote entitlement. In simulation the draft ID stands in for the X ID.
- **Prepare a manual X quote** is available when automatic quotes are unavailable. As soon as the original succeeds, the quote returns to Drafts with a planned date and the original X ID. At the planned time open **Quote on X**, verify the account, and finish the quote manually. A manual selection never grants automatic delivery.

The queue shows linked drafts as `waiting` with estimated times. A writer can still see its own waiting drafts but cannot approve, edit or move them. Move the original and all estimates together using **Manage launch**. Cancel the launch to unlock drafts and restore their prior plans. Ordinary moves, swaps and undo do not change individual members while linked. An original that fails, misses the delivery window, has an uncertain outcome or lacks the required X receipt holds the follow-ups. Check the delivery record before canceling the launch. Cancellation never retracts a sent post.

Once the original finishes successfully, Postdesk recalculates delays from actual completion. Follow-ups then have independent schedules or manual plans. Cancel each remaining schedule separately if needed. Before reverting to software without this feature or migrating the workspace, cancel outstanding launches in Plan.

## Move, swap or cancel

Drag a planned or scheduled post onto a day or time, or select the card's clock button. Check the date and time, then save. For scheduled posts, **Confirm reschedule** keeps the existing approval and changes when delivery runs. Live delivery can use provider credits. Closing the dialog leaves the old time in place. The server rejects a stale version, a paused workspace reschedule, or a post already due, sending or partially delivered.

To exchange times, drag one card directly onto another. On mobile or with a keyboard, open the clock button and use **Swap times with**. Both posts need distinct future times. To swap between profiles, include both accounts in the calendar. Review both posts, their destinations and the new times before choosing **Confirm time swap**. Each post keeps its account, content and approval status. When you swap a planned draft with a scheduled post, the draft stays unapproved and the scheduled post publishes at the draft’s former time. If either post changed before confirmation, neither time moves.

**Unschedule** cancels delivery. A draft that already had a planned date retains that date. **Remove planned date** removes the draft from the calendar and keeps it in Drafts. To change content on a scheduled post, cancel its schedule and review the changes before approving again.

## Undo a calendar change

After creating, moving, swapping, unscheduling or removing a planned date from **Plan**, click **Undo** in the bar at the bottom of the calendar within 60 seconds. A swap reverses both times together. Undoing a new plan keeps the draft and removes its planned date. **Undo after Unschedule restores automatic delivery at the old time** if the schedule is still valid. Live delivery may use provider credits.

Undo applies only to the latest change in this Plan view. A new change, dismissal, leaving Plan or refreshing the page removes the button. An edit to either post prevents undo from overwriting that edit. Paused publishing blocks restoring a schedule. Undo cannot recall a sent post. Changes in the editor or the recurring posting times settings are separate from calendar undo.

## Recurring slots

1. Open **Posting times** and select the account.
2. Choose a time and one day, weekdays, weekends or every day. Click **Add**. The plus button on a row adds the chosen time to just that day. The copy button replaces all seven days with the times from that row.
3. Remove individual times with the small cross. Save at least one time per week and up to twelve per day. An empty day has no recurring times.
4. Select just that account in Plan to see free slots. Sparkles mark suggestions from [stored analytics](analytics.md) when there is enough history. Suggestions can appear outside recurring times. Opening Plan, Posting times or Schedule never requests a paid refresh.

**Next free slot** uses the first destination's recurring times and skips planned or scheduled posts within one minute on any selected destination. It searches up to 90 calendar days. Manual choices can overlap. The calendar warns before saving an occupied minute. Times that fall in a daylight-saving gap or repeat are skipped. Choose a different time if the local clock is ambiguous.

## Compatibility

Owner requests to `/api/slots` accept either the original daily `slots` string array or `weeklySlots`, an array of seven arrays of 24-hour `HH:mm` strings, Monday first. Omit the other field. Existing daily lists still apply every day. Identical days are stored as a single daily list. No existing approvals move when a posting pattern changes.

Deploy the owner client and server together. Before reverting to a version that only supports daily slots, record weekly patterns and save one daily list per account using the copy button. The old scheduler cannot interpret different days in a weekly list.

Run `node --test test/calendar.test.mjs` for the scheduler and owner permissions. Run `npm run build` followed by `node test/calendar-ui.mjs` for local Chromium checks with synthetic posts and simulated recommendations.
