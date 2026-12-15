// The real SQL against a real Postgres, fed by the desk's own Copy & Mark Posted. Skipped unless
// TEST_DATABASE_URL is set. THE DATABASE IS WIPED, so its name must end in "_test".
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyPosted, endCorrection, startCorrection, undoCopyPosted } from "../../../packages/db/src/desk";
import { freshDb, seed, TEST_URL } from "../../../packages/db/test/helpers";
import { PgDeliveryStore } from "../src/store.js";

const usable = !!TEST_URL && new URL(TEST_URL).pathname.endsWith("_test");
const HOUR = 3600;

describe.skipIf(!usable)("the delivery record in Postgres", () => {
  let handle: Awaited<ReturnType<typeof freshDb>>;
  let desk: Awaited<ReturnType<typeof seed>>;
  let pool: pg.Pool;
  let store: PgDeliveryStore;

  beforeAll(async () => {
    handle = await freshDb();
    desk = await seed(handle);
    pool = new pg.Pool({ connectionString: TEST_URL, max: 3 });
    await pool.query("DROP SCHEMA IF EXISTS website_push CASCADE");
    store = new PgDeliveryStore(pool, desk.org.id);
    await store.ensureSchema();
    await store.ensureSchema(); // a second start changes nothing
    // The service "started" an hour ago, so the test posts can be aged
    await pool.query("UPDATE website_push.state SET value = now() - interval '1 day' WHERE key = 'start_at'");
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await handle?.close();
  });

  /** Posts a story the way the desk does, then makes it `seconds` old */
  async function post(seconds: number) {
    const draft = await desk.draft();
    const posted = await copyPosted(handle.db, desk.priya, draft.id, draft.version);
    await pool.query("UPDATE published_posts SET published_at = now() - make_interval(secs => $2) WHERE id = $1", [posted.postId, seconds]);
    return { draftId: draft.id, postId: posted.postId };
  }

  const row = async (postId: string) => (await pool.query("SELECT * FROM website_push.deliveries WHERE published_post_id = $1", [postId])).rows[0];

  it("takes only posts past the delay and not too old, and only this organisation's", async () => {
    const due = await post(600);
    await post(60);
    await post(3 * HOUR);
    expect(await new PgDeliveryStore(pool, "00000000-0000-4000-8000-000000000000").enqueueDue(315, 2 * HOUR)).toBe(0);
    expect(await store.enqueueDue(315, 2 * HOUR)).toBe(1);
    expect(await store.enqueueDue(315, 2 * HOUR)).toBe(0);

    const claimed = await store.claim(180, 2 * HOUR);
    expect(claimed).toMatchObject({ postId: due.postId, draftId: due.draftId, postedBy: "Priya", attempts: 0 });
    expect(claimed!.postText).toContain("जयपुर");
    expect(await store.claim(180, 2 * HOUR)).toBeNull(); // leased

    await store.markRetry(due.postId, 1, 0, "later");
    expect((await store.claim(180, 2 * HOUR))!.attempts).toBe(1);
    await store.markSent(due.postId, { websiteId: "web-1", websiteUrl: null, image: "none" });
    await store.markFailed(due.postId, 9, "late answer");
    await store.markRetry(due.postId, 9, 0, "late answer");
    expect(await row(due.postId)).toMatchObject({ state: "sent", website_id: "web-1", attempts: 2, last_error: null });
  });

  it("hands out one story per claim, to one worker only", async () => {
    await post(600);
    await post(700);
    expect(await store.enqueueDue(315, 2 * HOUR)).toBe(2);
    const [a, b, c] = await Promise.all([store.claim(180, 2 * HOUR), store.claim(180, 2 * HOUR), store.claim(180, 2 * HOUR)]);
    const ids = [a, b, c].filter(Boolean).map((s) => s!.postId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) await store.markFailed(id, 1, "done with this test");
  });

  it("closes a pending story that grew too old, keeping the last error", async () => {
    const old = await post(600);
    await store.enqueueDue(315, 2 * HOUR);
    await store.markRetry(old.postId, 0, 0, "unauthorized");
    expect(await store.expireOld(500)).toBe(1);
    expect(await row(old.postId)).toMatchObject({ state: "failed", last_error: "too old to send (unauthorized)" });
  });

  it("queues a sent story again only after a new correction, even one made while it was in flight", async () => {
    await pool.query("UPDATE website_push.deliveries SET state = 'failed' WHERE state = 'pending'");
    const story = await post(600);
    await store.enqueueDue(315, 2 * HOUR);
    await store.claim(180, 2 * HOUR);
    const correct = () => pool.query("UPDATE published_posts SET corrected_at = clock_timestamp() WHERE id = $1", [story.postId]);
    await correct(); // while the first send is on its way
    await store.markSent(story.postId, { websiteId: "web-2", websiteUrl: null, image: "none" });
    expect(await store.enqueueCorrections()).toBe(1);
    // Old by its posting time, but an update's age runs from the correction
    expect(await store.expireOld(300)).toBe(0);
    expect((await store.claim(180, 300))!.correctedAt).toBeInstanceOf(Date);
    await store.markSent(story.postId, { websiteId: "web-2", websiteUrl: null, image: "none" });
    expect(await store.enqueueCorrections()).toBe(0);
    await correct();
    expect(await store.enqueueCorrections()).toBe(1);
  });

  it("never hands out a story that was undone", async () => {
    // Close whatever earlier tests left behind, so only this story is in play
    await store.enqueueDue(0, 2 * HOUR);
    await pool.query("UPDATE website_push.deliveries SET state = 'failed' WHERE state = 'pending'");
    const draft = await desk.draft();
    const posted = await copyPosted(handle.db, desk.priya, draft.id, draft.version);
    expect(await store.enqueueDue(0, 2 * HOUR)).toBe(1);
    await undoCopyPosted(handle.db, desk.priya, draft.id, false);
    expect(await store.claim(180, 2 * HOUR)).toBeNull();
    expect(await store.enqueueDue(0, 2 * HOUR)).toBe(0);
    expect(await row(posted.postId)).toMatchObject({ state: "pending" });
    expect(await store.expireOld(2 * HOUR)).toBe(1);
    expect(await row(posted.postId)).toMatchObject({ state: "failed", last_error: "no longer posted" });
  });

  it("waits while the story is being corrected on the desk, and checks the age at claim time", async () => {
    const draft = await desk.draft();
    await copyPosted(handle.db, desk.priya, draft.id, draft.version);
    expect(await store.enqueueDue(0, 2 * HOUR)).toBe(1);
    const rights = { canEdit: true, canCorrectOthers: false };
    await startCorrection(handle.db, desk.priya, draft.id, rights);
    expect(await store.claim(180, 2 * HOUR)).toBeNull();
    await endCorrection(handle.db, desk.priya, draft.id, rights);
    expect(await store.claim(180, 0)).toBeNull(); // already older than the limit
    expect(await store.claim(180, 2 * HOUR)).toMatchObject({ draftId: draft.id });
  });
});
