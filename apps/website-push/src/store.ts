// The delivery record: one row per Copy & Mark Posted story, in its own Postgres schema (website_push).
//
// What it does and does not touch:
//   - READS published_posts, post_drafts, stories and users (the desk's tables), never writes to them.
//   - Waits while someone is correcting the story on the desk (a live hold on its draft).
//   - WRITES only website_push.state and website_push.deliveries.
//   - No foreign key to published_posts: an Undo deletes that row, and the record here must survive the delete.
// Every time (send delay, age, lease, retry) is measured with the database's clock, the one that stamped
// published_at, so a wrong clock on this server cannot send a story inside its Undo window.
//
// A correction made on the desk after sending puts the delivery back to pending, and the story is sent again
// with the same external_id. `revision` is the correction (published_posts.corrected_at) last taken for sending.
//
// States of a delivery:
//   pending  waiting for the send time, or for a retry (next_attempt_at says when)
//   sent     the website answered 201 or 200; website_id and website_url are stored
//   failed   refused, out of retries, or too old to be news. Never sent again by the loop.

import type pg from "pg";
import type { ImageState, PendingStory } from "./send.js";

/** Run once, by the database owner or on the first start (SECURITY.md: the service's role needs no DDL) */
export const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS website_push;

CREATE TABLE IF NOT EXISTS website_push.state (
  key   text PRIMARY KEY,
  value timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS website_push.deliveries (
  published_post_id uuid PRIMARY KEY,
  draft_id          uuid NOT NULL,
  state             text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed')),
  attempts          integer NOT NULL DEFAULT 0,
  next_attempt_at   timestamptz NOT NULL,
  last_error        text,
  website_id        text,
  website_url       text,
  image             text CHECK (image IN ('linked', 'none', 'missing')),
  sent_at           timestamptz,
  revision          timestamptz,
  update_since      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS deliveries_due_idx ON website_push.deliveries (next_attempt_at) WHERE state = 'pending';
`;

/** The first start stamps "now": only posts made from then on are ever sent */
const START_SQL = `INSERT INTO website_push.state (key, value) VALUES ('start_at', now()) ON CONFLICT (key) DO NOTHING`;

/** A story the loop has claimed for one send attempt */
export interface ClaimedStory extends PendingStory {
  postId: string;
}

export interface Recorded {
  websiteId: string;
  websiteUrl: string | null;
  image: ImageState;
}

/** Everything the loop needs from storage. The Postgres class below implements it; tests use an in-memory one. */
export interface DeliveryStore {
  /** A pending delivery for each Copy & Mark Posted story that is past the delay and not too old. Returns how many. */
  enqueueDue(delaySeconds: number, maxAgeSeconds: number): Promise<number>;
  /** Puts a sent story back to pending when it was corrected since it was last taken. Returns how many. */
  enqueueCorrections(): Promise<number>;
  /** Closes pending deliveries whose story is too old or no longer posted, so a pause never sends a backlog */
  expireOld(maxAgeSeconds: number): Promise<number>;
  /** Locks one due delivery for the lease and returns its story, or null when nothing is due */
  claim(leaseSeconds: number, maxAgeSeconds: number): Promise<ClaimedStory | null>;
  markSent(postId: string, result: Recorded): Promise<void>;
  markRetry(postId: string, attempts: number, waitMs: number, error: string): Promise<void>;
  markFailed(postId: string, attempts: number, error: string): Promise<void>;
}

export class PgDeliveryStore implements DeliveryStore {
  /** Only this organisation's X posts are ever read */
  constructor(private readonly pool: pg.Pool, private readonly orgId: string) {}

  /** Creates the tables only when they are not there, so a role without DDL rights can run the service */
  async ensureSchema(): Promise<void> {
    const found = await this.pool.query<{ ok: boolean }>(`SELECT to_regclass('website_push.deliveries') IS NOT NULL AS ok`);
    if (!found.rows[0]?.ok) await this.pool.query(SCHEMA_SQL);
    await this.pool.query(START_SQL);
  }

  async enqueueDue(delaySeconds: number, maxAgeSeconds: number): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO website_push.deliveries (published_post_id, draft_id, next_attempt_at)
       SELECT p.id, p.draft_id, now()
         FROM published_posts p
        WHERE p.org_id = $1
          AND p.platform = 'x'
          AND p.manual
          AND p.permalink IS NULL
          AND p.recalled_at IS NULL
          AND p.published_at >= (SELECT value FROM website_push.state WHERE key = 'start_at')
          AND p.published_at >= now() - make_interval(secs => $3)
          AND p.published_at <= now() - make_interval(secs => $2)
       ON CONFLICT (published_post_id) DO NOTHING`,
      [this.orgId, delaySeconds, maxAgeSeconds],
    );
    return res.rowCount ?? 0;
  }

  async enqueueCorrections(): Promise<number> {
    // Only stories the website has (sent_at). A failed update is tried again only after a further correction.
    const res = await this.pool.query(
      `UPDATE website_push.deliveries d
          SET state = 'pending', attempts = 0, next_attempt_at = now(), update_since = now(),
              revision = p.corrected_at, last_error = NULL
         FROM published_posts p
        WHERE p.id = d.published_post_id
          AND p.org_id = $1
          AND p.recalled_at IS NULL
          AND p.published_at >= now() - interval '2 days'
          AND d.sent_at IS NOT NULL
          AND d.state <> 'pending'
          AND p.corrected_at IS DISTINCT FROM d.revision`,
      [this.orgId],
    );
    return res.rowCount ?? 0;
  }

  // The age limit runs from posting for a first send, and from the correction for an update
  async expireOld(maxAgeSeconds: number): Promise<number> {
    const res = await this.pool.query(
      `UPDATE website_push.deliveries d
          SET state = 'failed',
              last_error = left(
                CASE WHEN EXISTS (SELECT 1 FROM published_posts p WHERE p.id = d.published_post_id)
                     THEN 'too old to send' ELSE 'no longer posted' END
                || COALESCE(' (' || d.last_error || ')', ''), 500)
        WHERE d.state = 'pending'
          AND d.next_attempt_at <= now()
          AND NOT EXISTS (
                SELECT 1 FROM published_posts p
                 WHERE p.id = d.published_post_id
                   AND COALESCE(d.update_since, p.published_at) >= now() - make_interval(secs => $1))`,
      [maxAgeSeconds],
    );
    return res.rowCount ?? 0;
  }

  async claim(leaseSeconds: number, maxAgeSeconds: number): Promise<ClaimedStory | null> {
    // Lock one due row and push its next attempt out by the lease in one statement. SKIP LOCKED means two
    // workers never take the same row. A row whose lease runs out (a crash mid-send) is taken again.
    const claimed = await this.pool.query<{ published_post_id: string }>(
      `WITH due AS MATERIALIZED (
         SELECT x.published_post_id, p.corrected_at
           FROM website_push.deliveries x
           JOIN published_posts p ON p.id = x.published_post_id
           LEFT JOIN post_drafts dr ON dr.id = p.draft_id
          WHERE x.state = 'pending'
            AND x.next_attempt_at <= now()
            AND p.org_id = $1
            AND p.recalled_at IS NULL
            AND COALESCE(x.update_since, p.published_at) >= now() - make_interval(secs => $3)
            -- someone is correcting it: wait, and send the corrected text
            AND (dr.claimed_by IS NULL OR dr.claim_expires_at IS NULL OR dr.claim_expires_at <= now())
          ORDER BY x.next_attempt_at
          LIMIT 1
          FOR UPDATE OF x SKIP LOCKED)
       UPDATE website_push.deliveries d
          SET next_attempt_at = now() + make_interval(secs => $2), revision = due.corrected_at
         FROM due
        WHERE d.published_post_id = due.published_post_id
       RETURNING d.published_post_id`,
      [this.orgId, leaseSeconds, maxAgeSeconds],
    );
    const postId = claimed.rows[0]?.published_post_id;
    if (!postId) return null;

    const res = await this.pool.query<{
      draft_id: string;
      text: string;
      card_key: string | null;
      published_at: Date;
      posted_by: string | null;
      location: string | null;
      attempts: number;
      corrected_at: Date | null;
      story_body: string | null;
    }>(
      `SELECT p.draft_id, p.text, p.card_key, p.published_at, u.name AS posted_by,
              COALESCE(s.town, s.district) AS location, d.attempts, p.corrected_at, s.body AS story_body
         FROM website_push.deliveries d
         JOIN published_posts p ON p.id = d.published_post_id
         LEFT JOIN users u ON u.id = p.published_by
         LEFT JOIN post_drafts dr ON dr.id = p.draft_id
         LEFT JOIN stories s ON s.id = dr.story_id
        WHERE d.published_post_id = $1 AND p.recalled_at IS NULL`,
      [postId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      postId,
      draftId: r.draft_id,
      postText: r.text,
      storyBody: r.story_body,
      postedAt: r.published_at,
      location: r.location,
      postedBy: r.posted_by,
      cardKey: r.card_key,
      attempts: r.attempts,
      correctedAt: r.corrected_at,
    };
  }

  async markSent(postId: string, result: Recorded): Promise<void> {
    await this.pool.query(
      `UPDATE website_push.deliveries
          SET state = 'sent', website_id = $2, website_url = $3, image = $4, sent_at = now(),
              attempts = attempts + 1, last_error = NULL
        WHERE published_post_id = $1`,
      [postId, result.websiteId, result.websiteUrl, result.image],
    );
  }

  // The two below change a pending row only: a late answer can never overwrite "sent"
  async markRetry(postId: string, attempts: number, waitMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE website_push.deliveries
          SET attempts = $2, next_attempt_at = now() + make_interval(secs => $3), last_error = $4
        WHERE published_post_id = $1 AND state = 'pending'`,
      [postId, attempts, waitMs / 1000, error.slice(0, 500)],
    );
  }

  async markFailed(postId: string, attempts: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE website_push.deliveries
          SET state = 'failed', attempts = $2, last_error = $3
        WHERE published_post_id = $1 AND state = 'pending'`,
      [postId, attempts, error.slice(0, 500)],
    );
  }
}
