# Small media uploads on Workers Free

For a single-owner Cloudflare workspace with trusted writers, Postdesk can keep attachments in the existing SQLite-backed Durable Object. This mode requires no R2 bucket, container, Docker build or additional credentials. Cloudflare [usage quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [storage limits](https://developers.cloudflare.com/durable-objects/platform/limits/) still apply. Other services in the same account share some quotas. Publishing through a social API can incur provider charges.

## Enable and verify

1. Start with the [standard Worker configuration](cloudflare.md). For an existing workspace, preserve the Worker name, class, migration history, origin, routes, secrets, access controls, and other deployment variables.
2. In the private deployment configuration, add `"POSTDESK_SQLITE_MEDIA": "true"` inside `vars`. Keep it there for future deployments. Deploy the tested Worker and client together. If both the private R2 bucket and media processor bindings are present, they take precedence for new uploads.
3. Sign in as the owner. Use a disposable draft to attach a small JPEG or PNG, then preview a separate MP4 on an X account. Reload, seek the video, and check the stored image's orientation. An anonymous request for the attachment must never return media bytes. No live post or X lookup is required to check storage.
4. To stop new uploads in SQLite mode, remove the flag or set it to `"false"` and deploy the same version. Existing media remains readable for review and delivery. Pause publishing separately if needed. A version from before SQLite media support cannot read those attachments.

Run `node --test test/sqlite-media.test.mjs` locally. FFmpeg with libx264 is needed for the MP4 test. Tests use workerd, private temporary storage and a simulated X service. They cannot measure production CPU or account quotas.

## Limits and tradeoffs

- Upload still JPEG or PNG files up to 5 MB and 24 megapixels. The server validates image structure, removes JPEG application markers and comments, and strips optional PNG chunks except transparency. This removes common EXIF and GPS metadata as well as orientation and color profiles. Rotate and export images before uploading.
- Attach one [LinkedIn PDF](linkedin-pages.md) up to 5 MB. Documents use private downloads and retain file metadata.
- Upload a single self-contained, non-fragmented H.264 MP4 up to 32 MB and 0.5 seconds to 20 minutes long, with optional AAC audio. LinkedIn requires at least 3 seconds and 75 KB. The server checks container structure, stream descriptors, duration, local data references and sample offsets. It clears common MP4 metadata boxes while preserving offsets. Metadata embedded in streams or unusual boxes may remain. Export a clean copy before uploading sensitive material.
- These checks do not decode every image or video frame. Inspect the preview before approval. A social provider may reject files or enforce lower limits. Use the [processor deployment](cloudflare.md#enable-media) for Sharp image processing, automatic profile pictures, ffprobe stream checks or videos up to 100 MB.
- The workspace caps SQLite attachments at 512 MB total and refuses uploads if current database size plus the file exceeds 900 MB. Postdesk saves files in 512 KiB rows in one transaction. Videos use one bounded upload buffer and stream back for preview and segmented delivery. Concurrent workloads and platform limits can still interrupt requests.
- Attached files count toward storage while any draft or posted record references them. Permanently purging a trashed draft releases attachments no other record uses. Uploads abandoned before attachment can also consume space. Removing a file from the editor alone does not reclaim storage.
- Owners can download through authenticated `/api/media/:id` requests. Writers upload through `/v2/media` and can reference only their own uploads. Video writers need an X grant. Ordinary upload, approval and delivery permissions still apply. See the [agent API](agents.md).
