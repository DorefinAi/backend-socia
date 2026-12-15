# Website push: security

This document says what we protect, from whom, how each risk is handled, and what to do if something goes wrong.
It is written so that it still holds if someone reads our code, our documents or our traffic.

## Principle: the code is safe to read

The source code, this folder and the documents contain **no secret**. If the code leaked, an attacker would learn how
the system works, but could not post to the website, read our database or change our images. Every secret comes
from the environment of the running service:

| Secret | Where it lives | Where it must never appear |
|---|---|---|
| `WEBSITE_API_KEY` | The running service's environment only | Code, git, documents, chat, logs, URLs, the front end |
| `R2_SECRET_ACCESS_KEY`, `R2_ACCESS_KEY_ID` | Same | Same |
| `S3_SECRET_ACCESS_KEY`, `S3_ACCESS_KEY_ID` | Same | Same |
| `DATABASE_URL` | Same | Same |

`.env` is git-ignored. `.env.example` holds blanks and dummy shapes only. The website key name does not appear in the
front end, the API or the worker (checked): only this folder reads it.

## What we protect

1. **The website key.** Anyone with it can post stories as us on the live site.
2. **The desk's data.** Stories, drafts, operator names and the database.
3. **The integrity of the website's stories.** Nobody but us should create or change them through this path.
4. **Availability.** The desk must keep working even if the website or R2 is down.

## Who might attack, and how we respond

| Threat | What an attacker could do | Controls in place | What to do if it happens |
|---|---|---|---|
| **Reverse engineering of the code or the build** | Learn the endpoint and the flow | No secret in code or build. The key is read only from the environment. The endpoint is public anyway. | Nothing to recover: rotate the key if it was ever in a build |
| **Someone obtains the website key** (from a leaked `.env`, a screenshot, a log, a stolen server) | Post fake or harmful stories to the live site | Key only in environment; never logged; blanked out of website and storage error text (only this key: other secrets are not searched for); a key with a space or line break, a dummy or a placeholder is refused at start | **Rotate now** (see the rotation steps below). Ask the website team to revoke the old key |
| **Man in the middle** | Read or change the request | https only, certificate checked (default `fetch`); the address must be exactly `https://api.firstindianews.com/breaking-news.php` | Investigate the network; rotate the key if it may have been seen |
| **Redirect to another host** (`307` to an attacker's server carrying `X-Api-Key`) | Steal the key | `redirect: "error"`: a redirect is refused, never followed | None needed; a redirect shows as a failure in the record |
| **SSRF / a setting pointing us elsewhere** (a changed `WEBSITE_API_URL`) | Send the key to an attacker's address | `WEBSITE_API_URL` must be https, that host, the default port and that path; start refuses anything else | Check the environment of the service |
| **A huge or hostile response** | Use memory or hang the loop | At most 64 KB of an answer is read; timeouts on the website (15 s), card read and R2 upload (30 s) and the database | None needed |
| **Injection in the story text** (a headline that carries markup or script) | Show harmful content on the site | We send text as JSON strings, not as HTML or SQL. The website must escape on output | Ask the website team to confirm output escaping |
| **SQL injection** | Read or change the database | All queries are parameterised (`$1`, `$2`). No query is built from story text | Review any change to `store.ts` for string building |
| **Malicious card image** | Serve a harmful file | Operators can upload their own JPEG or PNG. The type is read from the bytes, EXIF/GPS, XMP, comments, thumbnails, PNG text and trailing data are removed (the colour profile is kept, and it can name a device), and it is served with that type | The website should check the type on download |
| **Public image links are guessable** | Find other cards | Keys are the story's UUID: not guessable. The cards are published anyway, so the content is not secret | Accept: a card is the public story image |
| **Replay or duplicate posting** | The same story twice on the site | `external_id` is the story's UUID; the website answers 200 for a repeat. Our record prevents a second send | None needed |
| **A flood of requests from us** (a bug) | Get us blocked or cost money | One story at a time; each story sent once in normal running (after a crash it can be sent again, and the website's `external_id` check stops a copy); retries on a fixed schedule with a last try; while the key is refused, one try per story every 10 minutes until it is too old | Stop the service (`WEBSITE_PUSH_ENABLED=false`) |
| **Operator misuse of Copy & Mark Posted** | Post something the operator should not | Undo for 5 min; the desk's permissions; the audit log | Use Undo within 5 minutes, or contact the website team to remove it |
| **Logs leak secrets** | A key or a body in the log | Logs hold the story id and a short error message with our key blanked out. The startup log says "set" or "missing" for the key. Database addresses are removed from crash and database messages | Rotate if a log was shared |
| **A compromised dependency** | Code runs inside our service | Versions pinned in `package.json` and `pnpm-lock.yaml`; review new packages before adding them | Remove the package, rotate secrets if exposed |
| **Abuse of the R2 token** | Overwrite or delete other images | The token should allow Object Read & Write on the `xpostweb` bucket only (see below) | Revoke the token and create a new one |
| **Database role too strong** | Change the desk's tables | Recommended role (below): read on the few desk columns used, write only in `website_push` | Revoke and rotate the password |

## Controls in the code

- **Start checks** (`src/config.ts`): the service refuses to start with a missing value, a dummy or placeholder key,
  a key shorter than 20 characters, a non-https or unknown website address, or an undo-window delay under 300 s.
- **Off by default**: `WEBSITE_PUSH_ENABLED` must be exactly `true` (lower case). Setting it to `false` stops all sending at once.
- **Allow list**: one host, port and path. No wildcard, no subdomain.
- **One organisation**: only the X posts of `WEBSITE_PUSH_ORG_ID` are read.
- **No redirects** and **capped responses** (`src/client.ts`).
- **One story per lock**: a lease in the database stops two workers taking the same story.
- **Retry policy by answer**: a refused story (400, 413) is never retried; a refused key (401, 403, 404) is tried only every 10 minutes.
- **Logging**: `src/worker.ts` logs `draftId`, the website id and the error text. It never logs the key, the card
  bytes or the full body (an error message written by the website is shown, cut to 200 characters). `describeConfig` shows only "set" or "missing" for the key.
- **Error output**: `src/index.ts` removes anything that looks like a database address from a message and cuts it to
  300 characters.
- **Tests**: every test uses a dummy key (`dummy-key-for-tests-only-0000`). The config tests confirm a dummy key is refused.

## Keys: rules and rotation

**Rules**

- Keys are issued by the website team. We never make up a key, never share one in chat, email or a document.
- The key is set only in the service's environment: the host's secret settings (such as Render), or on your own PC or
  server the git-ignored `.env` in this folder. If it is in `.env`, rotation means replacing it there.
- Keep one key per environment. Do not use the live key on a development PC.
- Dummy keys are only for tests and examples. They are refused at start, so one cannot reach the live site by mistake.

**Rotation (do this on any suspicion, and every 90 days)**

1. Ask the website team to issue a new key and to **revoke the old one** (in that order, or accept a short gap).
2. Set `WEBSITE_API_KEY` to the new key where it is kept (the host's secret settings, or `.env`).
3. Restart the service. The start check confirms the key is not a dummy.
4. Check the log for `story sent`. A `401` means the key is wrong; set it again.
5. Record the date of the rotation in the team's ops notes (not in this folder).

**Cloudflare R2 token rotation**

1. In the Cloudflare dashboard, create a new API token: Object Read & Write, on the `xpostweb` bucket only.
2. Set `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment; restart.
3. Test with one story (approval first), then delete the old token.

## Least-privilege database role (recommended)

The service creates its tables only when they are missing, so the database owner creates them first and the service's
role needs no right to create anything. Grant single columns: `users` also holds password hashes and sign-in secrets,
which this role must not read. Names are examples; replace them.

First run the `SCHEMA_SQL` statements from `src/store.ts` as the owner, then:

```sql
CREATE ROLE website_push_svc LOGIN PASSWORD 'dummy-password-change-me';
GRANT CONNECT ON DATABASE socia TO website_push_svc;
GRANT USAGE ON SCHEMA public TO website_push_svc;
GRANT SELECT (id, org_id, draft_id, platform, text, card_key, manual, permalink, published_at, published_by, recalled_at)
  ON published_posts TO website_push_svc;
GRANT SELECT (id, story_id, claimed_by, claim_expires_at) ON post_drafts TO website_push_svc;
GRANT SELECT (id, town, district) ON stories TO website_push_svc;
GRANT SELECT (id, name) ON users TO website_push_svc;
GRANT USAGE ON SCHEMA website_push TO website_push_svc;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA website_push TO website_push_svc;
```

These grants have not been tried on a real role yet (the development user may not create roles).

## Cloudflare R2 bucket

- The bucket `xpostweb` is public for **reading objects only**. Listing is not public; keep it that way.
- Lifecycle rule "30-day cleanup rule" on prefix `cards/`: stories' cards are deleted after 30 days. The website keeps its
  own copy by then.
- The R2 token has Object Read & Write on this bucket only.

## Taking an image down

A card is uploaded before the website accepts the story, and nothing here deletes it. To remove one: delete
`cards/<story id>.jpg` (or `.png`) in the `xpostweb` bucket, then purge that link from the Cloudflare cache (it is
cached for up to 30 days). The website has its own copy; ask its team to remove that too.

## Logs and what we keep

- The story text and the operator's name stay in the desk's own `published_posts`. Our `website_push.deliveries` rows
  hold ids, state, times, the website's id and url, and the last error. The operator's name is sent to the website.
- The deliveries table keeps `last_error` (up to 500 characters). It never holds a key.
- Clear old delivery rows according to the desk's retention policy (not automated yet; see open items).

## Incident response

**Suspected key leak**

1. Set `WEBSITE_PUSH_ENABLED=false` and restart. Sending stops at once; the record stays safe.
2. Ask the website team to revoke the key and issue a new one.
3. Rotate (above). Re-enable.
4. Check `website_push.deliveries` for stories sent between the leak and the revoke. Ask the website team to review them.

**Suspicious stories on the site**

1. Disable the service (as above).
2. Compare the website's stories with `website_push.deliveries` by `external_id` (the story's UUID).
3. Ask the website team to remove any story that has no matching row.

**Service down or looping**

1. Check the log for `push pass failed` (database) or `story send failed` (website).
2. A 401 or 403 means the key, a 404 the address. A 400 means the story text (look at `last_error`). A 5xx means the website.

## Open items (not done yet)

- **The key shared in chat must be rotated.** The website key and the Cloudflare keys were pasted into a chat
  earlier. The user will rotate them later, as agreed. Until then, treat them as exposed.
- Ask the website team for: an IP allow list for our server, rate limits per key, and a signed request (for example an
  HMAC over the body) so a leaked key alone is not enough. None of these is required to start.
- Retention for `website_push.deliveries` is not automated.
- A dashboard for `failed` rows is not built; check them with a query for now.
- Corrections are sent again with the same `external_id`; the website team must confirm it updates the story.
- A change to the tables later needs a script run by the database owner: the service only creates missing tables.
