# Website push: how a story gets to the website

This is the full path of one story, from the operator's click to the live page, with the file that does each step.
It is written for the team, the website developers and anyone checking the system later.

## The one-line version

The desk's **Copy & Mark Posted** writes a row. Ten minutes later the **push loop** reads the row, uploads the card
image to a public bucket, and sends the story to the website with the **API key**. The website answers with an
id. We record the answer. Nothing goes back from the website to us, and we never delete a story there. A story corrected
on the desk after sending is **sent again with the same `external_id`**, for the website to update.

## The steps

```
Operator (desk)                 Our database                  Push loop (this folder)               Website
───────────────                 ────────────                  ───────────────────────               ───────
1. Copy & Mark Posted ───────▶ published_posts row
   (PostEditor.tsx →            (manual, no link,
    POST /drafts/:id/            published_at = now)
    copy-posted)
                                                               2. every POLL_SECONDS (5 s):
                                                                  enqueueDue: story older than
                                                                  SEND_DELAY_SECONDS (615 s)?
                                                                  (and under 2 hours old)
                                 deliveries row ◀──────────────     → pending delivery
                                                               3. claim: lock ONE due row
                                                                  for 180 s (lease)
                                                               4. read the card (desk storage)
                                                               5. PUT cards/<id>.jpg ─────────▶ R2 bucket xpostweb
                                                                  → public link
                                                                  images.sociaai.in/cards/<id>.jpg
                                                               6. POST JSON + X-Api-Key ──────▶ api.firstindianews.com
                                                                                                  /breaking-news.php
                                                                                                  201 {id, url}
                                                               7. markSent ─▶ deliveries row
                                                                  (state sent, website id)

   Undo in the first 300 s ──▶ row deleted → never sent (steps 2–6 never see it)
```

### Step by step

| # | What happens | Where in code |
|---|---|---|
| 1 | The operator clicks Copy & Mark Posted. The desk writes a `published_posts` row with `manual = true`, `permalink = null`, and the time. | `frontend/src/components/Newsroom/BreakingDesk/PostEditor.tsx` (copyAndPost), `backend/packages/db/src/desk.ts` (copyPosted) |
| 2 | Every 5 s the loop asks: which Copy & Mark Posted rows are at least 615 s old and not yet in our table? Each gets a `pending` row. | `src/store.ts` (`enqueueDue`), `src/worker.ts` (`pushTick`) |
| 3 | A story someone is correcting on the desk is left until they finish (the 2-hour limit still applies). The loop takes one due row and locks it for 180 s, up to 10 times a pass. Two workers never take the same row. | `src/store.ts` (`claim`) |
| 4 | The card is read from the desk's storage; its real type and size are read and photo metadata removed. A card that is gone or unreadable: text only. A passing storage or R2 error: two retries, then text only. | `src/send.ts` (`prepareCard`), `src/image.ts` |
| 5 | The card is uploaded to R2 under `cards/<external_id>.jpg` (or `.png`). A retry overwrites the same file. | `src/r2.ts` (`makeR2Uploader`) |
| 6 | The story is sent as JSON with the `X-Api-Key` header. Redirects are refused, so the key cannot go to another host. | `src/client.ts` (`sendStory`) |
| 7 | The answer is saved: `sent` with the website id, or `pending` with a retry time, or `failed`. | `src/store.ts` (`markSent`, `markRetry`, `markFailed`) |

## The website request

```http
POST https://api.firstindianews.com/breaking-news.php
Content-Type: application/json; charset=utf-8
X-Api-Key: <the key, from the environment only>

{
  "external_id": "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41",
  "headline": "…first line, without the opening #Place: hashtags…",
  "body": "…the rest, without the tag line and without # signs (may be empty)…",
  "language": "hi",
  "location": "नागौर",
  "tags": ["Nagaur", "Rajasthan"],
  "posted_at": "2026-12-07T10:42:15+05:30",
  "posted_by": "Operator name",
  "source": "breaking-desk",
  "image": {
    "filename": "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41.jpg",
    "content_type": "image/jpeg",
    "width": 1080,
    "height": 1080,
    "url": "https://images.sociaai.in/cards/8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41.jpg"
  }
}
```

Dummy values only in this example. The real key is never written in a document or a file in this folder.

### The answers we handle

| Answer | Meaning | What we do |
|---|---|---|
| 201 `{id, url}` | Created | Save `sent` |
| 200 `{id, url}` | Already had this `external_id` | Save `sent` (the same story twice is harmless) |
| 3xx, 401, 403, 404 | Our key or the address is wrong | Hold; try every 10 min until it works or the story is too old |
| 408, 429, 5xx, timeout, network error | The website is down or slow | Retry: 5 s, 30 s, 2 min, 10 min, then `failed` |
| 200/201 without an id | An answer we cannot trust | Same retry schedule |
| 400, 413 and any other 4xx | The story is refused | Mark `failed`; never retry |

A redirect is never followed. `id` may be a string or a number.

## Corrections (updates)

When a sent story is corrected on the desk, it is sent again once the editor finishes. The request is the same as the
first, with the **same `external_id`** and `posted_at`, the new text, and a new image link.

**The website must treat a known `external_id` as an update** and answer 200 with the same `id`. If it only answers 200
and keeps the old story, we record the update as sent and the website stays out of date.

If the card cannot be read during an update, `image` is `null`: the website should keep the image it has.

## The data we keep

Schema `website_push` in the desk database:

- `deliveries`: one row per story. `state` is `pending`, `sent` or `failed`. It holds the website id and url, how many
  tries were made, the last error text (the website's own message, with our key blanked out; not the story), and when the story was sent.
- `state`: one row, `start_at`. The first start stamps the time; only stories posted after it are ever sent.
  This stops the first deploy from sending the old backlog. A story older than
  `MAX_STORY_AGE_SECONDS` is never sent, so a pause or an outage does not send one either.

The loop **reads** `published_posts`, `post_drafts`, `stories` and `users`. It **writes** only its own schema.
There is no foreign key to `published_posts`, so an Undo cannot break our record.

## Timing

| Setting | Default | Why |
|---|---|---|
| `SEND_DELAY_SECONDS` | 615 (10 min 15 s) | Raised from 315 on 16 Dec 2026 (owner). The Undo window is still 300 s; the story is held about 5 minutes longer after it, so a correction or a late catch can still be made. Never less than 310. |
| `MAX_STORY_AGE_SECONDS` | 7200 (2 h) | Older than this is not breaking news: closed as `failed` |
| `POLL_SECONDS` | 5 | How often the loop looks |
| `BATCH_SIZE` | 10 | Stories per pass, claimed and sent one at a time |
| `LEASE_SECONDS` | 180 | A crash mid-send lets the story be tried again after this |
| `WEBSITE_TIMEOUT_MS` | 15 000 | One answer must arrive in this time |

## What happens when things go wrong

- **The process stops in the middle of a send.** The lease runs out and the story is tried again. If the website
  had already saved it, its answer is 200 (same `external_id`), so nothing is duplicated.
- **The website is down for an hour.** Each story retries on the schedule, then is marked `failed`. The
  failed rows are listed in `website_push.deliveries` for a person to look at.
- **The card is missing.** The story goes out as text only. The record shows `image = missing` and the log says why.
- **The database is down.** The loop logs the error and waits longer each time (10 s doubling, up to 60 s). It never stops.
- **A bad setting at start.** The service refuses to start, names the setting, and does not print values.
- **Shutdown (deploy or Ctrl+C).** No new story is taken. The one in flight finishes. Then the process exits.
- **Image and website retries share one count.** After two website failures, one image error sends the story as text at once.
- **All times** (delay, age, lease, retry) are measured with the database's clock, not this server's.

## Who can change what

| Thing | Who |
|---|---|
| The story itself (text, headline, tags) | The desk operator, before Copy & Mark Posted |
| Whether a story is sent | The desk: Undo within 5 minutes. After that it is sent |
| The website's copy of a story | A desk correction updates it. Deleting is the website team's job |
| The key | The website team issues it; we keep it in the environment only |
