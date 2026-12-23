# Polls, replies, thread finishers and X Articles

In **Write**, select a connected API account and open **Post options** under the destination tabs. Each network has its own settings. Select **Apply options**, then review the preview and the approval screen before scheduling or publishing. To remove a poll or leave Article mode, select **Post** in the format menu. To remove a finisher, clear its checkbox.

**Agents can propose these formats as drafts.** They require owner approval. Browser handoff and agent auto-publish reject them. Previews use the saved draft. They do not contact X or LinkedIn.

## Polls and reply audience

Use two to four distinct choices. Remove attachments from the poll post. Replies, quotes and reposts cannot carry polls in Postdesk.

| Destination | Question                               | Option length       | Voting period       |
| ----------- | -------------------------------------- | ------------------- | ------------------- |
| X           | First post text                        | Up to 25 characters | 5 to 10,080 minutes |
| LinkedIn    | Separate question up to 140 characters | Up to 30 characters | 1, 3, 7 or 14 days  |

On LinkedIn, use the editor body for optional commentary. Poll authors and Page administrators can see individual votes. See the [LinkedIn Poll API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/poll-post-api).

On X, **Who can reply** applies to the first post. Omit `reply_settings` for the default audience or choose `following`, `mentionedUsers`, `subscribers` or `verified`. This controls incoming replies. X's rules for replying to someone else's post still apply. See [Create Post](https://docs.x.com/x-api/posts/create-post).

## Thread finisher

Add a second X post, then check **Add a thread finisher**. Enter the closing message. Postdesk reserves space for the first post's link and appends a reply to the final post only after receiving the earlier posts' IDs. This adds one billable reply containing a link. Use 2 to 24 posts before the finisher. The review shows a placeholder until the first post is published. If the final reply is rejected, an approved retry reuses the earlier receipts.

For [draft API](agents.md) requests, set the options on each platform. Replace the example LinkedIn account ID with one granted to the writer. Send this cross-post to the X account's draft endpoint.

```json
{
  "platforms": {
    "x": {
      "posts": [
        { "text": "Where should we launch next?" },
        { "text": "Tell us what makes your choice useful." }
      ],
      "poll": { "options": ["Desktop", "Mobile"], "duration_minutes": 1440 },
      "reply_settings": "following",
      "finisher": "Share the poll with another traveler."
    },
    "linkedin": {
      "account_id": 4,
      "posts": [{ "text": "Help prioritize our next release." }],
      "poll": {
        "question": "Where should we launch next?",
        "options": ["Desktop", "Mobile"],
        "duration_minutes": 4320
      }
    }
  }
}
```

## X Articles

Choose **X Article**, enter a title and write the body in the editor. Postdesk limits titles to 100 characters and bodies to 100,000 UTF-16 code units. Attach an optional JPEG or PNG cover. Use one original post without a quote, poll, reply, audience restriction, thread or disclosure. If a disclosure is required, choose a post format that supports it.

- Start a line with `# ` or `## ` for a heading, `> ` for a quotation, `- ` for a bullet or `1. ` for an ordered item.
- Put a complete link such as `https://x.com/example/status/123` on its own line without query parameters to embed a post. The preview links to that post without fetching it.
- Other text is literal. **Export Markdown** downloads the title and source body locally, excluding cover media.

```json
{
  "platforms": {
    "x": {
      "article": { "title": "Designing for offline travel" },
      "posts": [{ "text": "# The first test\nWe took the train through a tunnel." }]
    }
  }
}
```

X requires [an eligible account](https://help.x.com/en/using-x/articles) and API access. At delivery, Postdesk [creates an X Article draft](https://docs.x.com/x-api/articles/create-draft-article) and [publishes it](https://docs.x.com/x-api/articles/publish-article). A failed publication can leave an unpublished draft on X. A new approval after a rejected publication creates a fresh draft. If the final response is uncertain, check X before taking any further action. Postdesk records successful draft and publication responses as unpriced activity. Check the [X Developer Console](https://console.x.com/) for actual fees.
