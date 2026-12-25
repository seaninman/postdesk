# Postdesk webhooks

Use a webhook to wake an agent when someone requests a revision, or notify a private system about publication failures. Postdesk can send events for **every profile in one workspace** to one trusted receiver. The receiver gets identifiers and timing metadata. Draft text, author names, handles, media, comments, OAuth tokens and writer keys stay out of the payload.

Delivery is off by default and unavailable in demo mode. Enabling a webhook never authorizes posting. X and LinkedIn API delivery can remain paused while webhooks run.

## Setup

1. Operate a receiver on a trusted, publicly routable HTTPS domain. Verify the signature before accepting an event. Use separate credentials for any requests back to Postdesk.
2. Set the following private environment values on the server. On Cloudflare, set them as Worker secrets. Keep both values out of source control, browser code, build logs and agent chats.
   - `POSTDESK_WEBHOOK_URL` holds the complete HTTPS endpoint on port 443. Postdesk accepts a DNS hostname, rejects IP literals, URL credentials and fragments, and never follows redirects.
   - `POSTDESK_WEBHOOK_SECRET` holds a dedicated random signing key. Generate 32 random bytes, encode as base64url and use the resulting string as UTF-8 on both sides. Postdesk accepts 32 to 256 printable ASCII characters without spaces.
3. Restart the local server or activate the updated Worker. Open **Agents → Webhooks** as the workspace owner, verify the hostname, select the event groups and confirm. No existing drafts are replayed.
4. Choose **Refresh status** to see pending, delivered, failed and dropped counts, plus the most recent attempt. Each change to event groups clears the queue and counters. **Turn off** does the same and stops new deliveries. In-flight requests can still arrive. Changing or removing either server setting resets the subscription on the next initialization. Confirm again after rotation.

The destination is a trusted operator setting. Neither the owner API nor a writer can supply a URL or substitute a path. Use a domain whose DNS and receiver you trust. Hostname checks cannot determine how DNS will resolve inside your network. Restrict outbound traffic to the receiver at the network layer where possible. If another service hosts the receiver, check its data handling and fees before enabling delivery.

## Events

| Event group | Types |
| --- | --- |
| New drafts | `draft.created` |
| Comments and revisions | `comment.created`, `comment.resolved`, `comment.reopened`, `revision.requested`, `revision.proposed` |
| Publishing | `publication.succeeded`, `publication.confirmed`, `publication.failed`, `publication.uncertain`, `publication.missed` |

A successful delivery refers to completion of the whole publishing job. `publication.confirmed` means the owner manually confirmed a browser post. Opening a composer or moving an unverified browser reply to Posted never emits a success event. A failed or uncertain job may have partially delivered, so check destination receipts before acting. A missed job exceeded its delivery window.

Each request is a JSON POST. A typical revision request uses these fields.

```json
{
  "id": "39f807d7-f741-457a-85b1-a62706edbcc5",
  "type": "revision.requested",
  "created_at": "2026-06-01T12:00:00.000Z",
  "draft_id": 45,
  "version": 3,
  "account_ids": [1, 2],
  "comment_id": 12
}
```

`comment_id` appears on comment and revision events. For a revision, it identifies the comment that prompted it. An agent should fetch the current draft and discussion using its existing account-scoped credentials, check for a newer version, and respond with a proposal. See [draft feedback](agents.md#draft-feedback). Ignore inaccessible or obsolete work. Avoid triggering loops by processing `revision.requested` specifically if that is the only event you need.

## Verify a delivery

Read the original body bytes before JSON parsing. The `X-Postdesk-Timestamp` header contains Unix seconds. The `X-Postdesk-Signature` header contains `sha256=` followed by the lowercase hex HMAC-SHA256 digest over the timestamp, a period and the original body. Use the signing string directly, without base64 decoding.

Example verifier for a Node.js receiver using a Fetch API request.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

export async function verifiedEvent(request, secret) {
  const stamp = request.headers.get('X-Postdesk-Timestamp')
  const signature = request.headers.get('X-Postdesk-Signature')
  if (!/^\d{10}$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 300) return null
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return null
  const body = Buffer.from(await request.arrayBuffer())
  const expected = createHmac('sha256', secret).update(stamp + '.').update(body).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))) return null
  return JSON.parse(body.toString('utf8'))
}
```

Limit incoming request sizes at your receiver. Reject invalid signatures. Deduplicate by event ID in durable storage, acknowledge accepted events promptly with a 2xx response and process them asynchronously. Keep the event ID through retries. A retry can have a fresh timestamp and signature.

## Delivery behavior

The SQLite queue survives restarts. A worker sends up to four events concurrently per batch. Delivery order can vary. Each request times out after five seconds. Network failures, HTTP 408, 425, 429 and server errors trigger up to three retries after approximately one, five and thirty minutes. Other non-2xx responses are terminal. An interrupted process can retry a claimed event after a minute.

The queue holds 256 pending deliveries. New events beyond that count are dropped. Permanent deletion of a draft also removes its pending events. Notifications are best effort, so reconcile important workflows against the Postdesk API. A receiver failure does not retry a social post.
