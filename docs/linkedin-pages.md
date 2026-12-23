# LinkedIn Pages and post formats

Personal profiles still use [member setup](providers.md#linkedin). The editor supports PDF documents, MP4 video, company mentions and reposts on both member and Page destinations, subject to LinkedIn’s access checks. Connecting a Page is optional.

## Connect a company Page

1. Open **Accounts → Add account → LinkedIn → Connect a company Page** in a live workspace. Keep the member app and any read-only member analytics grant in place.
2. In the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps), use an app with approved Community Management access. Confirm that it offers `rw_organization_admin` and `w_organization_social`. A pending application or access to Share on LinkedIn alone does not provide these scopes. See [LinkedIn permissions](https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access).
3. Under **Auth**, register the exact URL Postdesk displays, for example `https://your-host.example/oauth/linkedin-page/callback`. Keep your owner session open on that same origin.
4. Enter the numeric Page ID from the Page administrator URL, then the app client ID and secret. Keep these credentials in your password manager. Confirm the destination and authorize using the LinkedIn account that administers the Page.
5. Check the returned **Page** label, name and local account ID in **Accounts**. Select the new destination in Write. Connecting gives existing writers no new permissions. To allow a writer to draft for the Page, explicitly choose it under **Agents → Publishing → LinkedIn drafts**. LinkedIn delivery always requires owner approval.

The [admin scope](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role) includes management powers. Postdesk only reads the member's approved roles and looks up the requested Page. It accepts an administrator or content administrator, subject to the [organization lookup](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api) and publishing permissions LinkedIn grants. Use a Page administrator if lookup fails. No role, Page setting or app product is changed.

The OAuth state is bound to one owner session and expires after ten minutes. Postdesk keeps the app pair encrypted during sign-in. It removes the pending entry on callback and saves an encrypted access token tied to the selected Page. Choose **Reconnect** next to that Page and enter the app credentials again when the grant expires. Page connections have no automatic token renewal. The member analytics connection cannot report on Pages.

If you need to stop posting, cancel affected schedules and remove writer access. Revoking the app in LinkedIn can affect other grants that use the same app. Published posts remain on LinkedIn.

## Compose and review

- **PDF carousel**. Select **Add PDF carousel**. Supply one unencrypted PDF up to 5 MB, with a title up to 200 characters. Use a multipage PDF for a swipeable [document post](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api). Postdesk provides a private download for review. The file is uploaded as supplied, including any metadata. File checks do not guarantee that a PDF is safe. Inspect files from writers in a trusted viewer before approval.
- **MP4**. Select **Add video**. Choose an H.264 MP4 with optional AAC audio, at least 75 KB and 3 seconds long. Postdesk limits video to 20 minutes and 32 MB on the SQLite cloud setup or 100 MB locally or with the media processor. The server sends [video parts](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api) in order, finalizes the upload and waits for processing. If LinkedIn rejects the format or takes too long, the post is held. Check its status before retrying.
- **Company mentions**. Select **Company mentions** and choose a connected Page or enter a Page’s exact name and numeric ID. Postdesk adds `@Company Name` to the text if missing. Review the destination link. Each matching occurrence becomes a [LinkedIn mention](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format) when published. Unlinking leaves literal text. Manual entries are user-supplied. LinkedIn determines whether they resolve.
- **Repost**. Select **Repost on LinkedIn** and paste the original `urn:li:share:123` or `urn:li:ugcPost:123`, or a LinkedIn `/feed/update/` link containing one. Enter optional commentary in the editor. LinkedIn activity IDs and short links cannot safely be converted to a [repost parent](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api#create-a-reshare). Use the share or ugcPost identifier returned by the publisher. Reposts cannot include a poll or additional attachments.

Images, a document, a video, a poll and a repost are separate choices per LinkedIn post. When cross-posting, choose each network's attachments independently.

## Writer API

For a document, send JSON to `POST /v2/media` with `mime` set to `application/pdf`, `base64` containing raw base64 and `alt` containing the document title. The writer needs a LinkedIn destination. Use the returned ID as the sole entry in the post’s `media_ids`. For an MP4 send the binary file directly with `Content-Type: video/mp4`.

This example uses fictional IDs. Use the destination's Postdesk ID in the draft endpoint and the company's LinkedIn ID in the mention.

```json
{
  "platforms": {
    "linkedin": {
      "posts": [{ "text": "Thanks @Example Company" }],
      "mentions": [{ "name": "Example Company", "organization_id": "42" }],
      "repost_urn": "urn:li:share:123"
    }
  }
}
```

Run `node --test test/linkedin-posts.test.mjs` and `npm run test:cloud` to exercise simulated requests. After a build, `node test/linkedin-ui.mjs` verifies the local forms in Chromium. These tests do not establish live LinkedIn app approval, scopes or publication.
