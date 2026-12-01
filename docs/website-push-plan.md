# Website push: build plan

**Goal:** when the desk presses **Copy & Mark Posted**, the story's text **and its card image** go to the news website on its own, **5 minutes later**, once the undo window has closed. We only **send**. Removing or changing a story on the website afterwards is the website's job, not ours.

**Status (30 Nov 2026):** waiting for the website developer's endpoint, API key and staging URL. Everything below can start the same day they arrive.

---

## 1. How it works

```
Desk: Copy & Mark Posted
   │  (existing, unchanged)
   ▼
published_posts row (text, who, when)
   │
   ▼  website-push worker (NEW, own process) checks every few seconds
   │
   ├─ row older than 5 min + 15 s, not sent yet ... POST /api/breaking-news → website id + URL saved
   └─ undone inside the 5 min ..................... nothing sent, ever
```

- **Send only (owner, 30 Nov 2026):** one call per story, create. No update, no delete. Anything that has to be fixed or removed after it has gone out is done on the website by its own team.
- **Why wait 5 min + 15 s:** undo is allowed for exactly `COPY_UNDO_SECONDS` (5 min) and then refused (`too_late`). The extra 15 s covers an undo whose click landed just inside the window and is still finishing. After that the story can no longer be undone, so the website only ever gets stories that stay posted.
- **Corrections inside the 5 min** come along for free: the worker reads the text at send time, so the website gets the corrected version.
- **Corrections after sending** are not sent. The website keeps the text as first sent.
- **The image goes inside the same JSON** (owner asked, 30 Nov 2026), as base64. Our card images sit on our server's own disk (`STORAGE_DIR`), not on a public URL, so the website can't fetch them by link. The worker reads the JPEG and puts its bytes in the request. One request per story, text and image together.
- **The live desk code does not change.** The new worker only *reads* `published_posts` and keeps its own records in its own table. The button, the api and the X worker stay as they are.
- **Nothing gets lost.** If the website is down, the worker keeps retrying with growing waits. A restart picks up where it stopped.
- **The API key stays on the server.** It lives in the new package's `.env`, never in the browser.
- **No CORS setup is needed on the website.** CORS is a browser rule; this call goes server to server, so the browser never talks to the website. The card the desk downloads to the operator's Downloads folder is only the operator's copy: the worker reads the same card from our storage (`published_posts.card_key`), not from anyone's PC. The website team may allow-list our server's IP instead, as an extra lock next to the API key.

### Facts from the current code that the design relies on

| What | Where | What it means for us |
|---|---|---|
| Copy & Mark Posted inserts a `published_posts` row (`manual = true`, `permalink = null`) | `packages/db/src/desk.ts` `copyPosted` | That row is our "send it" signal |
| Undo **hard-deletes** that row, and only up to 5 min after posting (`COPY_UNDO_SECONDS`, then `too_late`) | `desk.ts` `undoCopyPosted`, `packages/core/src/time.ts` | We send only after 5 min + 15 s, so an undone story is never sent. Our table must still **not** have a foreign key to `published_posts`, or an undo would fail |
| Post text = body + hashtags + mentions | `desk.ts` `postText` → `assemblePostText` | Strip the hashtag/mention line before sending, the website wants clean text |
| Story has `district` and `town` | `packages/db/src/schema.ts` `stories` | Can fill `location` |
| The card that went out is recorded on the post: `published_posts.card_key` (the desk's edited card if there is one, else the rendered card) | `desk.ts` `postedCardKey`, `copyPosted` | That key is the image we send. It can be null (no card made, or older rows), so `image` is optional |
| Cards are 1080×1080 JPEG | `apps/worker/src/card/template.ts`, `renderer.ts` | A few hundred KB; base64 adds about a third |
| Files are read with `storage.get(key)` (local disk today, S3 later; same call) | `packages/providers/src/storage.ts` | The worker reads the image the same way, whatever the storage |

---

## 2. What we need from the website developer (checklist)

- [ ] Staging base URL and production base URL
- [ ] Test API key and live API key (header `X-Api-Key`)
- [ ] `POST /api/breaking-news` (create) → returns `{ id, external_id, url, status }`
- [ ] Same `external_id` sent twice = return the existing story, **never a duplicate** (we retry when the network drops)
- [ ] Accept the image as base64 inside the JSON (`image.data_base64`, JPEG, 1080×1080), and a request body of **at least 2 MB**
- [ ] A story with `image: null` must still be accepted (text only)
- [ ] Does a story go live at once or wait for their editor?
- [ ] Which section/category does it land in, and do they want `category` from us?
- [ ] Rate limit (requests per minute), and a timeout we should respect
- [ ] Error format (JSON with status codes: 400 bad data, 401 bad key, 5xx their side)

No update or delete endpoint is needed from them.

If their endpoint differs from this (other path, field names, a bearer token instead of `X-Api-Key`), only the mapping and client files in step 4 change.

---

## 3. JSON we send

```json
{
  "external_id": "<published_posts.draft_id>",
  "headline": "नागौर जिले की जायल कांग्रेस में चुनावी हार के बाद इस्तीफों का दौर !",
  "body": "तीन पीढ़ियों से कांग्रेस से जुड़े परिवार की नाराजगी आई सामने, ...",
  "language": "hi",
  "location": "नागौर",
  "tags": ["Nagaur", "Congress"],
  "posted_at": "2026-11-30T10:42:15+05:30",
  "posted_by": "Desk operator name",
  "source": "breaking-desk",
  "image": {
    "filename": "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41.jpg",
    "content_type": "image/jpeg",
    "width": 1080,
    "height": 1080,
    "data_base64": "/9j/4AAQSkZJRgABAQAAAQABAAD..."
  }
}
```

`image` is `null` when the story has no card. `data_base64` is the whole JPEG file, base64-encoded, without a `data:image/jpeg;base64,` prefix.

**If they prefer it another way**, both are small changes on our side (client file only):
- *multipart/form-data:* a `data` field with the same JSON (without `image`) and an `image` file field.
- *a link instead of bytes:* only if we first put the cards on public storage (S3/R2 with a public or signed URL). Not possible today, since cards are on our server's disk.

| Field | Comes from | Notes |
|---|---|---|
| `external_id` | `published_posts.draft_id` | Our unique id, so a retry never makes a second story |
| `headline` | first line of the posted text | |
| `body` | the rest of the posted text, tag line removed | `\n` between paragraphs, plain text |
| `location` | `stories.town`, else `stories.district` | optional |
| `tags` | draft hashtags without `#` | optional |
| `posted_at` | `published_posts.published_at` (IST, ISO 8601) | |
| `posted_by` | `users.name` of `published_by` | optional |
| `image` | the file at `published_posts.card_key`, read with `storage.get` | null when no card |

---

## 4. Build steps

Everything new lives in **one folder**, `apps/website-push` (`@socia/website-push`), the same way X Videos was built. Outside the folder: only `package.json`/`pnpm-lock.yaml` and a start entry (`render.yaml` / start script).

| # | Step | Est. |
|---|---|---|
| 1 | **Package skeleton:** `package.json`, `tsconfig`, `.env.example` (`WEBSITE_PUSH=true`, `WEBSITE_API_URL`, `WEBSITE_API_KEY`, `POLL_SECONDS=5`, `SEND_DELAY_SECONDS=315` (5 min undo + 15 s), `ORG_ID`, plus the same `STORAGE_DIR` / `S3_*` settings the api uses, to read the cards), README | 30 min |
| 2 | **Own table** in its own Postgres schema `website_push`, own migrations folder: `deliveries(published_post_id PK, draft_id, website_id, website_url, state, attempts, next_attempt_at, last_error, sent_at)`. **No FK** to `published_posts` | 30 min |
| 3 | **Mapping:** `toWebsitePayload(post, story, user, image)` (split headline / body, strip tag line, location, tags, image block). Pure function, unit-tested on real Hindi stories | 1 h |
| 3b | **Image:** read `card_key` with `storage.get`, check it is a JPEG/PNG, base64 it. A missing file → send text only with `image: null` and log it, never hold the story back | 45 min |
| 4 | **Client:** one `create` call with timeout and `X-Api-Key`; retry only on network errors / 429 / 5xx, never on 400/401 | 30 min |
| 5 | **Worker loop** (copy the worker's `loop.ts`, don't change it): each tick, Copy & Posted rows with `published_at` older than `SEND_DELAY_SECONDS` and no delivery → create. Backoff `5s → 30s → 2m → 10m`, then mark `failed` and log | 1.5 h |
| 6 | **Start only from go-live time:** on first run, record a "start" timestamp; old posts are never sent unless we backfill on purpose | 15 min |
| 7 | **Tests:** mapping unit tests; loop tests against `socia_test` with a fake website server and a fake clock (not sent before 5 min 15 s, sent right after, undo inside the window → never sent, correction inside the window → corrected text sent, retry after 500, no retry after 400, duplicate tick sends once, card present → image sent and decodes to the same bytes, no card / missing file → `image: null`) | 2 h |
| 8 | **Staging run:** point at their staging URL + test key, post 3 real stories from the desk, undo one inside the 5 min; check after ~6 min that 2 arrived with their card images and the undone one never did | 45 min with them |
| 9 | **Go live:** live key in `.env`, start the process, watch the first 10 posts | 30 min |

**Size:** about 520 lines of code plus about 350 lines of tests. **About 7 hours** once the endpoint arrives, plus the staging check with the other developer.

Optional, later: a small status line on the desk ("on website ✓ / failed") via a read-only route in the same package. Not needed for go-live; the `deliveries` table and logs show it.

---

## 5. Decisions

**Decided (owner, 30 Nov 2026):**
- Wait out the 5-minute undo window before sending.
- Send only. No update or delete from our side; fixes after sending are done on the website.
- Send the card image too, as base64 inside the same JSON.

Still open (doesn't block the build):

1. **Only Copy & Mark Posted stories, or also stories posted through the X API / "mark posted with link"?** The plan covers Copy & Mark Posted only. The others are a one-line filter change.
2. **Card only, or also the story's original photo?** The plan sends the card (the red text image the desk posts). The original FTP photo could go as a second image if the website wants a real photo as the article picture.

---

## 6. Before starting (repo rules)

- Check `git branch --show-current` in `backend`. This is live-desk work, so it lands on `main` (or a worktree off `main`), not on `xvideos`.
- Don't restart the live api/worker for this. The new worker is its own process and can be started on its own.
- Before committing: `code-review-auditor` + `typescript-reviewer` (and `database-reviewer` for the migration).
