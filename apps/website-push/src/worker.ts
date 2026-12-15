// One pass of the send loop (pushTick). The timer that calls it lives in loop.ts; this file only does the work:
//   1. enqueue: every Copy & Mark Posted story whose send time has come gets a pending delivery
//   2. expire:  a story too old to be news is closed, not sent
//   3. send:    up to BATCH_SIZE times: claim ONE story, upload its card, POST it, record the answer
// One claim at a time means a lease only has to cover one send, and a shutdown stops after the story in flight.
// Everything is passed in (store, sender), so the tests run the same code against a fake store.

import type { DeliveryStore, ClaimedStory } from "./store.js";
import { retryOrGiveUp, sendOnce, type Outcome, type SendDeps } from "./send.js";
import { safeText } from "./client.js";

export interface PushWorkerDeps {
  store: DeliveryStore;
  send: SendDeps;
  sendDelaySeconds: number;
  maxAgeSeconds: number;
  batchSize: number;
  leaseSeconds: number;
  log: PushLog;
  /** True once the service is stopping: no further story is taken */
  stopping?: () => boolean;
  /** Waits between tries to write the record down (tests pass zeros) */
  recordWaitsMs?: number[];
}

/** The part of a logger we use. Never pass it a key, a card, or a whole story body. */
export interface PushLog {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export interface TickSummary {
  enqueued: number;
  expired: number;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

const RECORD_WAITS_MS = [500, 2_000, 5_000];

async function write(deps: PushWorkerDeps, story: ClaimedStory, outcome: Outcome): Promise<void> {
  if (outcome.kind === "sent") {
    await deps.store.markSent(story.postId, { websiteId: outcome.websiteId, websiteUrl: outcome.websiteUrl, image: outcome.image });
  } else if (outcome.kind === "retry") {
    await deps.store.markRetry(story.postId, outcome.attempts, outcome.waitMs, outcome.error);
  } else {
    await deps.store.markFailed(story.postId, outcome.attempts, outcome.error);
  }
}

/** Records one outcome, trying again if the database hiccups: an unrecorded send would be sent a second time */
async function record(deps: PushWorkerDeps, story: ClaimedStory, outcome: Outcome, summary: TickSummary): Promise<void> {
  const waits = deps.recordWaitsMs ?? RECORD_WAITS_MS;
  for (let i = 0; ; i++) {
    try {
      await write(deps, story, outcome);
      break;
    } catch (err) {
      const wait = waits[i];
      if (wait === undefined) {
        const websiteId = outcome.kind === "sent" ? outcome.websiteId : null;
        deps.log.error({ draftId: story.draftId, outcome: outcome.kind, websiteId }, "could not record the outcome; the story is tried again after its lease");
        throw err;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  if (outcome.kind === "sent") {
    summary.sent += 1;
    deps.log.info({ draftId: story.draftId, websiteId: outcome.websiteId, image: outcome.image }, "story sent");
    if (outcome.imageError) deps.log.warn({ draftId: story.draftId, error: outcome.imageError }, "story sent without its image");
  } else if (outcome.kind === "retry") {
    summary.retried += 1;
    deps.log.warn({ draftId: story.draftId, attempts: outcome.attempts, error: outcome.error }, "story send will be retried");
  } else {
    summary.failed += 1;
    deps.log.error({ draftId: story.draftId, attempts: outcome.attempts, error: outcome.error }, "story send failed; not retried");
  }
}

/** Runs one pass. Returns the counts; `claimed > 0` tells the loop there may be more work straight away. */
export async function pushTick(deps: PushWorkerDeps): Promise<TickSummary> {
  const summary: TickSummary = { enqueued: 0, expired: 0, claimed: 0, sent: 0, retried: 0, failed: 0 };
  summary.enqueued = await deps.store.enqueueDue(deps.sendDelaySeconds, deps.maxAgeSeconds);
  const updates = await deps.store.enqueueCorrections();
  if (updates) deps.log.info({ count: updates }, "corrected stories queued to be sent again");
  summary.enqueued += updates;
  summary.expired = await deps.store.expireOld(deps.maxAgeSeconds);
  if (summary.expired) deps.log.warn({ count: summary.expired }, "stories too old or no longer posted were closed");

  while (summary.claimed < deps.batchSize && !deps.stopping?.()) {
    const story = await deps.store.claim(deps.leaseSeconds, deps.maxAgeSeconds);
    if (!story) break;
    summary.claimed += 1;
    let outcome: Outcome;
    try {
      outcome = await sendOnce(deps.send, story);
    } catch (err) {
      // Not a website answer: a bug or bad data on our side. Retried on the same schedule, then closed.
      const message = safeText(err instanceof Error ? err.message : String(err), deps.send.website.apiKey);
      outcome = retryOrGiveUp(story.attempts + 1, `unexpected: ${message}`);
    }
    await record(deps, story, outcome, summary);
  }
  return summary;
}
