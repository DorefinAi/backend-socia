# @socia/website-push

Sends each story the breaking desk posts with **Copy & Mark Posted** to the website firstindianews.com, 10 min 15 s
after posting (so an Undo is always possible first). The card image goes to a public bucket, and the website copies it.

- **How the flow works, step by step:** [FLOW.md](./FLOW.md)
- **How it is protected, and what to do after a leak or an attack:** [SECURITY.md](./SECURITY.md)

Nothing in this folder is wired into the API or the worker yet. It runs as its own process, and it is **off by default**.

## Files

| File | What it does |
|---|---|
| `src/index.ts` | Start: reads the settings, checks them, starts the loop, stops cleanly on SIGTERM |
| `src/config.ts` | Reads and checks every setting (refuses dummy keys, non-https and unknown hosts) |
| `src/loop.ts` | The timer: runs a pass, waits when idle, backs off on errors, stops cleanly |
| `src/worker.ts` | One pass: enqueue due stories, claim them, send, record the answer |
| `src/store.ts` | The delivery record in Postgres (schema `website_push`); the SQL is here |
| `src/send.ts` | Builds one story (with its card), sends it once, decides the next step from the answer |
| `src/client.ts` | The HTTP call to the website: key header, no redirects, timeout, capped and redacted answer |
| `src/mapping.ts` | Turns the posted text into the website's JSON (headline, body, tags, time in IST) |
| `src/image.ts` | Reads a card's real type and size and removes photo metadata (GPS, camera, text) |
| `src/r2.ts` | Uploads a card to R2 and makes its public link |
| `test/` | Tests. All use dummy keys; none call the live website. `store.test.ts` needs a test database |

## Setup (on the server or your PC)

1. Copy the example file and fill it in. Never commit it.

   ```powershell
   Copy-Item .env.example .env
   ```

2. Leave `WEBSITE_PUSH_ENABLED=false` until the website team confirms the endpoint is ready.
3. Fill in `WEBSITE_PUSH_ORG_ID`, `DATABASE_URL`, the R2 token values, and either `STORAGE_DIR` (development) or the `S3_*` values (production).
4. Put the real `WEBSITE_API_KEY` in `.env` on the server only. It must be 20+ characters and must not start with
   `dummy`, `test-`, `changeme`, `change_me`, `your-` or `xxxx`, or the start refuses.

## Run

```powershell
pnpm --filter @socia/website-push start
```

The start log shows the settings **without** any secret: the website host, whether a key is "set", the bucket and the
timing. To turn sending off at once, set `WEBSITE_PUSH_ENABLED=false` and restart.

## Test

```powershell
pnpm --filter @socia/website-push test
pnpm --filter @socia/website-push typecheck
```

`store.test.ts` runs the real SQL only when `TEST_DATABASE_URL` names a database ending in `_test`; **it wipes that
database**. Without it, those tests are skipped.

The tests use dummy values such as `dummy-key-for-tests-only-0000`. A dummy key is refused by the start check, so a
test value can never be sent to the live site by accident.

## Dummy values (for examples and tests only)

| Setting | Dummy shape |
|---|---|
| `WEBSITE_API_KEY` | `dummy-key-replace-me-0000` (refused at start) |
| `DATABASE_URL` | `postgres://dummy_user:dummy_pass@localhost:5432/dummy_db` |
| `R2_ACCESS_KEY_ID` | `dummy-access-key-id` |
| `R2_SECRET_ACCESS_KEY` | `dummy-secret-access-key` |

## Before it goes live

1. Rotate the website key and the Cloudflare keys (they were shared in a chat).
2. Ask the website team to **update** the story when a known `external_id` arrives again (desk corrections).
   Tell them: images can be PNG or JPEG and any size from 300 to 4096 px, and `body` can be empty.
3. Send one story you approve, and check it on the website and in `website_push.deliveries`.
4. Ask the website team to remove any test story that was sent.

## Sending a failed story again

Only after fixing the cause. The story must still be younger than `MAX_STORY_AGE_SECONDS`.

```sql
UPDATE website_push.deliveries SET state = 'pending', attempts = 0, next_attempt_at = now()
 WHERE state = 'failed' AND draft_id = '<the story id from the log>';
```
