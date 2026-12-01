// X Videos queries: the clips the watcher finds, the work queue of each clip, the desk's Refresh requests, and the
// reads the API needs.
// The queue works like the publish outbox (queue.ts): claims use FOR UPDATE SKIP LOCKED, a lease that runs out puts
// the job back, and a step fails the clip after XV_MAX_ATTEMPTS tries (handled errors and crashes alike). Every
// finish / fail / defer names the lease it holds, so a worker that outlived its lease cannot undo a newer claim.

import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, sql } from "drizzle-orm";
import type { Db, Executor } from "@socia/db";
import {
  xvClips,
  xvDrafts,
  xvEvidence,
  xvJobs,
  xvPosts,
  xvScanRequests,
  xvScreens,
  type XvClipRow,
  type XvClipStatus,
  type XvDecision,
  type XvDeskDraft,
  type XvDraftRow,
  type XvEvidence,
  type XvPostRow,
  type XvHeadlineResult,
  type XvJobRow,
  type XvScreenRead,
  type XvScreenRow,
  type XvStep,
} from "./schema";

export const XV_MAX_ATTEMPTS = 3;
/**
 * Steps a clip can do without: when one fails for good the clip is still ready on the desk (`new`), only without what
 * that step adds (the headline: the editor writes one). Any other step failing fails the clip. An optional step must be
 * a clip's last (nothing is queued after it when it fails).
 */
export const XV_OPTIONAL_STEPS: readonly XvStep[] = ["headline", "rename"];
const optional = (step: XvStep) => XV_OPTIONAL_STEPS.includes(step);
/** The optional steps as an SQL list of bound values; ('') when there are none, so `in` stays valid */
const OPTIONAL_SQL = sql`(${sql.join((XV_OPTIONAL_STEPS.length ? XV_OPTIONAL_STEPS : [""]).map((x) => sql`${x}`), sql`, `)})`;
/** Rows per INSERT / IN list: well under Postgres's 65,535 parameters */
const CHUNK = 500;
/** A clip seen again with nothing changed is only touched this often (last_seen_at), not on every scan */
const SEEN_REFRESH = "10 minutes";
/**
 * Seconds before a failed step is tried again: 1 min, then 15 min, so a share, model or service fault of a few minutes
 * does not use up all the tries (a clip that failed for good gets no headline)
 */
const retryDelay = (attempts: number) => (attempts <= 1 ? 60 : 900);

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

/** A settled video file as the watcher found it */
export interface XvSeenFile {
  folder: string[];
  fileName: string;
  size: number;
  mtime: Date;
  fingerprint: string;
  picked: boolean;
  done: boolean;
  title: string;
  /** The day folder's date, "2026-11-27" */
  day: string;
  /** The title the name holds, or null (rules xvHeading) */
  heading: string | null;
}

/** Which of two copies of one video says more about it: marked done first, then picked for X */
export const xvCopyRank = (f: { picked: boolean; done: boolean }): number => (f.done ? 2 : 0) + (f.picked ? 1 : 0);

/**
 * Two files of one day with one fingerprint (a copy in a second folder) are one clip: the one marked done wins, so a
 * copy without the mark never makes a posted video look unposted; then the picked one; else the one listed first.
 */
export function xvOneCopyEach(files: readonly XvSeenFile[]): XvSeenFile[] {
  const byFp = new Map<string, XvSeenFile>();
  for (const f of files) {
    const key = `${f.day}/${f.fingerprint}`;
    const had = byFp.get(key);
    if (!had || xvCopyRank(f) > xvCopyRank(had)) byFp.set(key, f);
  }
  return [...byFp.values()];
}

/**
 * Records the settled files of one scan. A fingerprint the day already has is updated in place (the desk renamed it:
 * x → x…done, or moved it to another folder of the day) and comes back from `gone`; a new one is inserted. Every clip
 * with no probe job gets one and turns `reading`. Copies of one video count once (xvOneCopyEach), so a day's copies must
 * come in one call. Returns how many clips were new and how many were queued.
 */
export async function xvRecordScan(db: Db, orgId: string, files: readonly XvSeenFile[]): Promise<{ inserted: number; queued: number }> {
  const unique = xvOneCopyEach(files);
  if (!unique.length) return { inserted: 0, queued: 0 };
  return db.transaction(async (tx) => {
    let inserted = 0;
    const toQueue: string[] = [];
    for (const part of chunks(unique)) {
      const rows = await tx
        .insert(xvClips)
        .values(part.map((f) => ({ orgId, ...f, folder: [...f.folder], settledAt: sql`now()` })))
        .onConflictDoUpdate({
          target: [xvClips.orgId, xvClips.day, xvClips.fingerprint],
          set: {
            folder: sql`excluded.folder`,
            fileName: sql`excluded.file_name`,
            picked: sql`excluded.picked`,
            done: sql`excluded.done`,
            title: sql`excluded.title`,
            heading: sql`excluded.heading`,
            lastSeenAt: sql`now()`,
            goneAt: null,
            // Back from gone: `seen` for a moment, then the state its jobs say (restoreStatus)
            status: sql`case when ${xvClips.status} = 'gone' then 'seen' else ${xvClips.status} end`,
            updatedAt: sql`now()`,
          },
          // Only rows that changed, came back, or were last touched a while ago: a scan does not rewrite every clip
          setWhere: sql`${xvClips.fileName} is distinct from excluded.file_name
            or ${xvClips.folder} is distinct from excluded.folder
            or ${xvClips.status} = 'gone'
            or ${xvClips.lastSeenAt} < now() - interval '${sql.raw(SEEN_REFRESH)}'`,
        })
        .returning({ id: xvClips.id, status: xvClips.status, inserted: sql<boolean>`xmax = 0` });
      inserted += rows.filter((r) => r.inserted).length;
      toQueue.push(...rows.filter((r) => r.status === "seen").map((r) => r.id));
    }
    const queued = await queueStep(tx, toQueue, "probe");
    await restoreStatus(tx, toQueue);
    return { inserted, queued };
  });
}

/** Adds `step` for the clips that do not have it yet, and marks them reading. Returns how many were queued. */
async function queueStep(tx: Executor, clipIds: readonly string[], step: XvStep): Promise<number> {
  let queued = 0;
  for (const part of chunks(clipIds)) {
    const added = await tx
      .insert(xvJobs)
      .values(part.map((clipId) => ({ clipId, step })))
      .onConflictDoNothing({ target: [xvJobs.clipId, xvJobs.step] })
      .returning({ clipId: xvJobs.clipId });
    if (added.length) {
      await tx
        .update(xvClips)
        .set({ status: "reading", progress: sql`coalesce(${xvClips.progress}, 0)`, updatedAt: sql`now()` })
        .where(and(inArray(xvClips.id, added.map((a) => a.clipId)), sql`${xvClips.status} <> 'gone'`));
    }
    queued += added.length;
  }
  return queued;
}

/**
 * A clip still `seen` that already has jobs (it came back from `gone`) takes the state its jobs say: failed,
 * ready (`new`, every required step done, whatever an optional one is doing) or `reading`
 */
async function restoreStatus(tx: Executor, clipIds: readonly string[]): Promise<void> {
  for (const part of chunks(clipIds)) {
    await tx.execute(sql`
      update xvideos.clip c set status = j.state, updated_at = now()
      from (
        select clip_id,
          case when bool_or(status = 'failed' and step not in ${OPTIONAL_SQL}) then 'failed'
               when bool_and(status = 'done' or step in ${OPTIONAL_SQL}) then 'new'
               else 'reading' end as state
        from xvideos.clip_job where clip_id in ${part} group by clip_id
      ) j
      where c.id = j.clip_id and c.status = 'seen'`);
  }
}

/**
 * Marks `gone` the clips of a fully scanned day folder that the scan did not see. Only call it after the whole day
 * folder was listed: a scan cut short by the share must not take clips off the desk.
 */
export async function xvMarkGone(db: Db, orgId: string, dayFolder: readonly string[], seen: readonly string[]): Promise<number> {
  if (!dayFolder.length) throw new Error("xvMarkGone needs the day folder");
  const prefix = dayFolder.length;
  const rows = await db
    .update(xvClips)
    .set({ status: "gone", goneAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(xvClips.orgId, orgId),
        // Folder parts never hold a slash (a Windows name cannot), so the joined prefix compares exactly
        sql`array_to_string(${xvClips.folder}[1:${sql.raw(String(prefix))}], '/') = ${dayFolder.join("/")}`,
        sql`${xvClips.status} <> 'gone'`,
        seen.length ? notInArray(xvClips.fingerprint, [...new Set(seen)]) : sql`true`,
      ),
    )
    .returning({ id: xvClips.id });
  return rows.length;
}

/**
 * Marks `gone` the clips of a month folder whose whole day folder has left the share (all of them when `dayNames` is
 * empty: the month folder itself is gone). Only call it after the month folder was listed in full.
 */
export async function xvMarkGoneDays(db: Db, orgId: string, monthFolder: readonly string[], dayNames: readonly string[]): Promise<number> {
  if (monthFolder.length !== 2) throw new Error("xvMarkGoneDays needs the year and month folder");
  const rows = await db
    .update(xvClips)
    .set({ status: "gone", goneAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(xvClips.orgId, orgId),
        sql`array_to_string(${xvClips.folder}[1:2], '/') = ${monthFolder.join("/")}`,
        sql`${xvClips.status} <> 'gone'`,
        dayNames.length ? sql`not (${xvClips.folder}[3] = any(${sql.param([...dayNames])}::text[]))` : sql`true`,
      ),
    )
    .returning({ id: xvClips.id });
  return rows.length;
}

/**
 * The month folders (["2026", "November 2026"], as on the share) that still have clips on the desk: the watcher keeps
 * checking them until every clip in them is gone, also after the month has ended
 */
export async function xvLiveMonths(db: Db, orgId: string): Promise<[string, string][]> {
  const rows = await db.execute<{ y: string; m: string }>(sql`
    select distinct folder[1] as y, folder[2] as m from xvideos.clip
    where org_id = ${orgId} and status <> 'gone' and folder[1] is not null and folder[2] is not null`);
  return rows.rows.map((r) => [r.y, r.m]);
}

/** The desk's Refresh: walk this day folder now. A second press before the watcher took it only moves its time. */
export async function xvRequestScan(db: Db, orgId: string, day: string): Promise<void> {
  await db
    .insert(xvScanRequests)
    .values({ orgId, day })
    .onConflictDoUpdate({ target: [xvScanRequests.orgId, xvScanRequests.day], set: { requestedAt: sql`now()` } });
}

/** Takes (and removes) the Refresh requests waiting, oldest first */
export async function xvTakeScanRequests(db: Db, orgId: string): Promise<string[]> {
  const rows = await db.delete(xvScanRequests).where(eq(xvScanRequests.orgId, orgId)).returning({ day: xvScanRequests.day, at: xvScanRequests.requestedAt });
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime()).map((r) => r.day);
}

/** A claimed job: finish / fail / defer it with this object, which carries the lease it holds */
export type XvClaimedJob = XvJobRow & { leaseUntil: Date; clip: XvClipRow };

/** The job row this worker still holds: running, with the lease it was given */
const holds = (job: Pick<XvClaimedJob, "id" | "leaseUntil">) =>
  and(eq(xvJobs.id, job.id), eq(xvJobs.status, "running"), eq(xvJobs.leaseUntil, job.leaseUntil));

/**
 * Claims the oldest due job of `step` for `leaseSeconds`, or null: first a pending one that is due, else one whose
 * worker died (running, lease run out). A died-on job that has used all its attempts fails its clip instead of being
 * run again (a clip that crashes the worker). Jobs of clips that left the share wait for them to come back.
 */
export async function xvClaimJob(db: Db, step: XvStep, leaseSeconds: number): Promise<XvClaimedJob | null> {
  return db.transaction(async (tx) => {
    const notGone = sql`not exists (select 1 from xvideos.clip c where c.id = ${xvJobs.clipId} and c.status = 'gone')`;
    const pick = (where: ReturnType<typeof and>) =>
      tx.select({ id: xvJobs.id, attempts: xvJobs.attempts, clipId: xvJobs.clipId }).from(xvJobs).where(where).orderBy(xvJobs.nextAttemptAt).limit(1).for("update", { skipLocked: true });

    let due = await pick(and(eq(xvJobs.step, step), eq(xvJobs.status, "pending"), sql`${xvJobs.nextAttemptAt} <= now()`, notGone));
    if (!due.length) {
      due = await pick(and(eq(xvJobs.step, step), eq(xvJobs.status, "running"), lt(xvJobs.leaseUntil, sql`now()`), notGone));
      const dead = due[0];
      if (dead && dead.attempts >= XV_MAX_ATTEMPTS) {
        const reason = `${step}: stopped ${dead.attempts} times without finishing (the worker crashed or was stopped on this clip)`;
        await tx.update(xvJobs).set({ status: "failed", leaseUntil: null, error: reason, updatedAt: sql`now()` }).where(eq(xvJobs.id, dead.id));
        await tx
          .update(xvClips)
          .set({ status: optional(step) ? "new" : "failed", progress: null, error: reason, updatedAt: sql`now()` })
          .where(and(eq(xvClips.id, dead.clipId), sql`${xvClips.status} <> 'gone'`));
        return null;
      }
    }
    if (!due.length) return null;
    const [job] = await tx
      .update(xvJobs)
      // Lease time to the millisecond, so it compares exactly when the worker hands it back (timestamptz keeps µs)
      .set({ status: "running", attempts: sql`${xvJobs.attempts} + 1`, leaseUntil: sql`date_trunc('milliseconds', now() + make_interval(secs => ${leaseSeconds}))`, updatedAt: sql`now()` })
      .where(eq(xvJobs.id, due[0]!.id))
      .returning();
    const [clip] = await tx.select().from(xvClips).where(eq(xvClips.id, job!.clipId));
    return { ...job!, leaseUntil: job!.leaseUntil!, clip: clip! };
  });
}

/**
 * Done with this step; queues `next` when given, else the clip is ready (`new`). `save` writes the step's result in the
 * same transaction, only while the lease is still held, so a run that outlived its lease never overwrites a newer one.
 * False when the lease was lost (nothing saved).
 */
export async function xvFinishJob(
  db: Db,
  job: Pick<XvClaimedJob, "id" | "clipId" | "leaseUntil">,
  next: XvStep | null,
  save?: (tx: Executor) => Promise<void>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const done = await tx.update(xvJobs).set({ status: "done", leaseUntil: null, error: null, updatedAt: sql`now()` }).where(holds(job)).returning({ id: xvJobs.id });
    if (!done.length) return false;
    if (save) await save(tx);
    if (next) await queueStep(tx, [job.clipId], next);
    else {
      await tx
        .update(xvClips)
        .set({ status: "new", progress: null, error: null, updatedAt: sql`now()` })
        .where(and(eq(xvClips.id, job.clipId), sql`${xvClips.status} <> 'gone'`));
    }
    return true;
  });
}

/**
 * The step failed: retried later, or after XV_MAX_ATTEMPTS the clip is `failed` with the reason (an optional step: the
 * clip is ready without it, the reason kept). "lost": the lease was gone.
 */
export async function xvFailJob(db: Db, job: Pick<XvClaimedJob, "id" | "clipId" | "attempts" | "leaseUntil" | "step">, error: string): Promise<"retry" | "failed" | "lost"> {
  const message = error.slice(0, 500);
  const final = job.attempts >= XV_MAX_ATTEMPTS;
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(xvJobs)
      .set({
        status: final ? "failed" : "pending",
        leaseUntil: null,
        error: message,
        nextAttemptAt: sql`now() + make_interval(secs => ${retryDelay(job.attempts)})`,
        updatedAt: sql`now()`,
      })
      .where(holds(job))
      .returning({ id: xvJobs.id });
    if (!rows.length) return "lost";
    // An optional step never keeps a clip waiting: it is ready from the first failed try, so it can be posted while the
    // later tries run (a clip still "reading" cannot)
    if (final || optional(job.step)) {
      await tx
        .update(xvClips)
        .set({ status: optional(job.step) ? "new" : "failed", progress: null, error: message, updatedAt: sql`now()` })
        .where(and(eq(xvClips.id, job.clipId), sql`${xvClips.status} <> 'gone'`));
    }
    return final ? "failed" : "retry";
  });
}

/**
 * Gives the job back for a later try: without counting it (the media service is down or busy), or, with `countTry`,
 * counting it so a wait that never ends runs out of tries (a file missing from the share)
 */
export async function xvDeferJob(db: Db, job: Pick<XvClaimedJob, "id" | "clipId" | "step" | "leaseUntil">, seconds: number, reason: string, opts: { countTry?: boolean } = {}): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(xvJobs)
      .set({
        status: "pending",
        attempts: opts.countTry ? sql`${xvJobs.attempts}` : sql`greatest(${xvJobs.attempts} - 1, 0)`,
        leaseUntil: null,
        error: reason.slice(0, 500),
        nextAttemptAt: sql`now() + make_interval(secs => ${seconds})`,
        updatedAt: sql`now()`,
      })
      .where(holds(job))
      .returning({ id: xvJobs.id });
    // As after a failed try: an optional step never keeps a clip waiting, however long the service stays down
    if (rows.length && optional(job.step)) {
      await tx
        .update(xvClips)
        .set({ status: "new", progress: null, updatedAt: sql`now()` })
        .where(and(eq(xvClips.id, job.clipId), sql`${xvClips.status} <> 'gone'`));
    }
  });
}

export interface XvProbe {
  durationS: number;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  hasAudio: boolean;
  posterKey: string | null;
}

export async function xvSaveProbe(db: Db, clipId: string, probe: XvProbe): Promise<void> {
  await db.update(xvClips).set({ ...probe, progress: 10, updatedAt: sql`now()` }).where(eq(xvClips.id, clipId));
}

export async function xvSetProgress(db: Db, clipId: string, progress: number): Promise<void> {
  await db.update(xvClips).set({ progress: Math.max(0, Math.min(100, Math.round(progress))), updatedAt: sql`now()` }).where(eq(xvClips.id, clipId));
}

export async function xvSaveEvidence(db: Db, clipId: string, evidence: XvEvidence): Promise<void> {
  await db
    .insert(xvEvidence)
    .values({ clipId, mediaVersion: evidence.mediaVersion, evidence })
    .onConflictDoUpdate({ target: xvEvidence.clipId, set: { mediaVersion: evidence.mediaVersion, evidence, createdAt: sql`now()` } });
}

// ─── step 4: the screen read and the model's headline ───────────────────────

export async function xvGetScreen(db: Db, clipId: string): Promise<XvScreenRow | null> {
  const [row] = await db.select().from(xvScreens).where(eq(xvScreens.clipId, clipId));
  return row ?? null;
}

/** Keeps what the media service read (a headline already written stays until the model writes the next one) */
export async function xvSaveScreenRead(db: Db, clipId: string, screenVersion: string, read: XvScreenRead): Promise<void> {
  await db
    .insert(xvScreens)
    .values({ clipId, screenVersion, read })
    .onConflictDoUpdate({ target: xvScreens.clipId, set: { screenVersion, read, updatedAt: sql`now()` } });
}

/**
 * The model's headline and how it was made; a null headline: nothing was read to write one from (an older one goes).
 * Run it as xvFinishJob's `save`, so it lands only while the job's lease holds. Throws when the clip has no screen read.
 */
export async function xvSaveHeadline(ex: Executor, clipId: string, headline: string | null, result: XvHeadlineResult): Promise<void> {
  const rows = await ex.update(xvScreens).set({ headline, result, updatedAt: sql`now()` }).where(eq(xvScreens.clipId, clipId)).returning({ id: xvScreens.clipId });
  if (!rows.length) throw new Error(`no screen read stored for clip ${clipId}`);
}

/** One clip of a day with a screen read, and where its headline job stands */
export interface XvDayScreen {
  clipId: string;
  read: XvScreenRead;
  result: XvHeadlineResult | null;
  jobStatus: string | null;
}

/** The screen reads of one day folder's clips that are still on the share and still have no heading in their name */
export async function xvDayScreens(db: Db, orgId: string, day: string): Promise<XvDayScreen[]> {
  return db
    .select({ clipId: xvScreens.clipId, read: xvScreens.read, result: xvScreens.result, jobStatus: xvJobs.status })
    .from(xvScreens)
    .innerJoin(xvClips, eq(xvClips.id, xvScreens.clipId))
    .leftJoin(xvJobs, and(eq(xvJobs.clipId, xvScreens.clipId), eq(xvJobs.step, "headline")))
    .where(and(eq(xvClips.orgId, orgId), eq(xvClips.day, day), ne(xvClips.status, "gone"), sql`${xvClips.heading} is null`))
    .orderBy(xvClips.mtime);
}

/**
 * Runs a finished step again for these clips (the day's programme filler changed what their headline is made from):
 * the job goes back to pending with its tries reset. The clip stays as it is (ready, its old headline shown until the
 * new one lands): only job rows are written, so this never waits on clip locks the watcher's scan holds. Returns how many.
 */
export async function xvRedoStep(db: Db, clipIds: readonly string[], step: XvStep): Promise<number> {
  if (!clipIds.length) return 0;
  const rows = await db
    .update(xvJobs)
    .set({ status: "pending", attempts: 0, error: null, leaseUntil: null, nextAttemptAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(inArray(xvJobs.clipId, [...clipIds]), eq(xvJobs.step, step), eq(xvJobs.status, "done")))
    .returning({ clipId: xvJobs.clipId });
  return rows.length;
}

/**
 * Queues the headline for ready clips from `sinceDay` on whose name holds no heading and that never had one: clips
 * read before step 4 existed, a file renamed so its heading went, the headline turned on later. Newer days first, at
 * most CHUNK per call. The clips stay `new` (on the desk without a suggestion until theirs lands): only job rows are
 * written, so this never waits on clip locks the watcher's scan holds.
 */
export async function xvQueueMissingHeadlines(db: Db, orgId: string, sinceDay: string, opts: { untilDay?: string } = {}): Promise<number> {
  const rows = await db
    .select({ id: xvClips.id })
    .from(xvClips)
    .where(
      and(
        eq(xvClips.orgId, orgId),
        eq(xvClips.status, "new"),
        sql`${xvClips.heading} is null`,
        sql`${xvClips.day} >= ${sinceDay}`,
        opts.untilDay ? sql`${xvClips.day} <= ${opts.untilDay}` : undefined,
        sql`not exists (select 1 from xvideos.clip_job j where j.clip_id = ${xvClips.id} and j.step = 'headline')`,
      ),
    )
    .orderBy(desc(xvClips.day), desc(xvClips.mtime))
    .limit(CHUNK);
  if (!rows.length) return 0;
  // A millisecond apart in this order, so the claim (oldest next_attempt_at first) takes newer days first
  const added = await db
    .insert(xvJobs)
    .values(rows.map((r, i) => ({ clipId: r.id, step: "headline" as const, nextAttemptAt: sql`now() + make_interval(secs => ${i / 1000})` })))
    .onConflictDoNothing({ target: [xvJobs.clipId, xvJobs.step] })
    .returning({ clipId: xvJobs.clipId });
  return added.length;
}

// ─── step 6: the desk's drafts, holds and decisions ─────────────────────────
// Every write names the org and acts only on a clip of that org (the routes check it first as well).

/** Who acts on the desk */
export interface XvActor {
  id: string | null;
  name: string | null;
}

/** The clip, when it belongs to the org */
const ofOrg = (orgId: string, clipId: string) => sql`exists (select 1 from xvideos.clip c where c.id = ${clipId} and c.org_id = ${orgId})`;

/** Saves the editor's draft (null: back to the composed suggestion). False when the clip is not the org's. */
export async function xvSaveDraft(db: Db, orgId: string, clipId: string, draft: XvDeskDraft | null, by: XvActor): Promise<boolean> {
  const rows = await db.execute(sql`
    insert into xvideos.clip_draft (clip_id, draft, updated_by)
    select ${clipId}, ${draft === null ? null : JSON.stringify(draft)}::jsonb, ${by.id} where ${ofOrg(orgId, clipId)}
    on conflict (clip_id) do update set draft = excluded.draft, updated_by = excluded.updated_by, updated_at = now()
    returning clip_id`);
  return rows.rows.length > 0;
}

/**
 * Holds the clip for `by` ("I'm on this one"), or lets it go; anyone may take a hold over (the desk shows who holds
 * it). Letting go of a clip nobody holds writes nothing.
 */
/** A hold not refreshed this long is forgotten: the desk refreshes an open clip's every minute (useXvHold.ts) */
export const XV_HOLD_SECONDS = 3 * 60;

export async function xvSetHold(db: Db, orgId: string, clipId: string, held: boolean, by: XvActor, opts: { takeOver?: boolean } = {}): Promise<void> {
  if (!held) {
    await db
      .update(xvDrafts)
      .set({ heldBy: null, heldByName: null, heldAt: null, updatedBy: by.id })
      // Only the holder lets go: a tab closing late never drops the hold of whoever took the clip over
      .where(and(eq(xvDrafts.clipId, clipId), by.id ? eq(xvDrafts.heldBy, by.id) : isNull(xvDrafts.heldBy), ofOrg(orgId, clipId)));
    return;
  }
  await db.execute(sql`
    insert into xvideos.clip_draft (clip_id, held_by, held_by_name, held_at, updated_by)
    select ${clipId}, ${by.id}, ${by.name}, now(), ${by.id} where ${ofOrg(orgId, clipId)}
    on conflict (clip_id) do update set held_by = excluded.held_by, held_by_name = excluded.held_by_name, held_at = now(),
      updated_by = excluded.updated_by
    -- Someone else's standing hold stays unless it is taken over: the desk asking from a list a few seconds old
    -- (opening a clip, the minute's refresh) must never take it back
    where ${opts.takeOver === true} or clip_draft.held_by is null or clip_draft.held_by = excluded.held_by
      or clip_draft.held_at < now() - make_interval(secs => ${XV_HOLD_SECONDS})`);
}

export interface XvDecisionInput {
  action: XvDecision;
  text?: string | null;
  title?: string | null;
  hashtags?: readonly string[];
  mentions?: readonly string[];
  reason?: string | null;
}

/**
 * Records the desk's decision. Null when one already stands (posted or rejected and not undone; the unique index
 * decides, so two editors acting at once cannot both post) or the clip is not the org's. Either decision lets the hold
 * go (the draft itself stays as saved).
 */
export async function xvDecide(db: Db, orgId: string, clipId: string, d: XvDecisionInput, by: XvActor, opts: { rename?: boolean } = {}): Promise<XvPostRow | null> {
  return db.transaction(async (tx) => {
    const [mine] = await tx.select({ id: xvClips.id }).from(xvClips).where(and(eq(xvClips.id, clipId), eq(xvClips.orgId, orgId)));
    if (!mine) return null;
    const [row] = await tx
      .insert(xvPosts)
      .values({
        clipId,
        orgId,
        action: d.action,
        text: d.text ?? null,
        title: d.title ?? null,
        hashtags: d.hashtags ? [...d.hashtags] : null,
        mentions: d.mentions ? [...d.mentions] : null,
        reason: d.reason ?? null,
        by: by.id,
        byName: by.name,
      })
      .onConflictDoNothing({ target: xvPosts.clipId, where: sql`undone_at is null` })
      .returning();
    if (row) await tx.update(xvDrafts).set({ heldBy: null, heldByName: null, heldAt: null }).where(eq(xvDrafts.clipId, clipId));
    // The file's rename, in the same transaction as the post. It waits for the download (xvDownloadFinished); if none is
    // asked for, it goes after XV_RENAME_WAIT_S. The clip stays as it is on the desk, so this is not queueStep
    if (row && d.action === "posted" && opts.rename) {
      const when = sql`now() + make_interval(secs => ${XV_RENAME_WAIT_S})`;
      await tx
        .insert(xvJobs)
        .values({ clipId, step: "rename", nextAttemptAt: when })
        .onConflictDoUpdate({ target: [xvJobs.clipId, xvJobs.step], set: { status: "pending", attempts: 0, leaseUntil: null, error: null, nextAttemptAt: when, createdAt: sql`now()`, updatedAt: sql`now()` } });
    }
    return row ?? null;
  });
}

/** A posted video's rename waits this long for its download to be asked for */
export const XV_RENAME_WAIT_S = 10 * 60;
/** While a download is being sent, the rename waits this long at most (a download that breaks off never reports back) */
export const XV_RENAME_DOWNLOADING_S = 30 * 60;
/** And this long after the whole file has been sent */
export const XV_RENAME_AFTER_DOWNLOAD_S = 15;

const waitingRename = (clipId: string) => and(eq(xvJobs.clipId, clipId), eq(xvJobs.step, "rename"), eq(xvJobs.status, "pending"));

/** The video's download has begun: its rename waits for it, so the file is not moved from under it */
export async function xvDownloadStarted(db: Db, clipId: string): Promise<void> {
  await db
    .update(xvJobs)
    .set({ nextAttemptAt: sql`greatest(${xvJobs.nextAttemptAt}, now() + make_interval(secs => ${XV_RENAME_DOWNLOADING_S}))`, updatedAt: sql`now()` })
    .where(waitingRename(clipId));
}

/** The whole file has been sent: the rename can go */
export async function xvDownloadFinished(db: Db, clipId: string): Promise<void> {
  await db
    .update(xvJobs)
    .set({ nextAttemptAt: sql`now() + make_interval(secs => ${XV_RENAME_AFTER_DOWNLOAD_S})`, updatedAt: sql`now()` })
    .where(waitingRename(clipId));
}

/** The clip's standing "posted" decision, or null */
export async function xvStandingPost(db: Db, clipId: string): Promise<XvPostRow | null> {
  const [row] = await db
    .select()
    .from(xvPosts)
    .where(and(eq(xvPosts.clipId, clipId), eq(xvPosts.action, "posted"), sql`${xvPosts.undoneAt} is null`));
  return row ?? null;
}

/** The renamed file, kept at once so the desk and the download point at it before the next scan sees it */
export async function xvSaveRename(ex: Executor, clipId: string, f: { fileName: string; heading: string | null; title: string }): Promise<void> {
  await ex
    .update(xvClips)
    .set({ ...f, picked: true, done: true, updatedAt: sql`now()` })
    .where(eq(xvClips.id, clipId));
}

/**
 * Takes back a standing decision of `action`: undo a post, restore a rejected clip. `postId`: only that decision (a
 * stale tab or a second click must not take back a newer one). `withinS`: only when it was made that recently (the
 * desk's undo window). "none": no such decision stands; "too_late": it stands but the window has passed.
 */
export async function xvUndoDecision(
  db: Db,
  orgId: string,
  clipId: string,
  action: XvDecision,
  by: XvActor,
  opts: { postId?: number; withinS?: number } = {},
): Promise<"undone" | "none" | "too_late"> {
  return db.transaction(async (tx) => {
    const standing = and(
      eq(xvPosts.clipId, clipId),
      eq(xvPosts.orgId, orgId),
      eq(xvPosts.action, action),
      sql`${xvPosts.undoneAt} is null`,
      opts.postId === undefined ? undefined : eq(xvPosts.id, opts.postId),
    );
    const [row] = await tx.select({ id: xvPosts.id, fresh: sql<boolean>`${xvPosts.at} > now() - make_interval(secs => ${opts.withinS ?? 0})` }).from(xvPosts).where(standing).for("update");
    if (!row) return "none";
    if (opts.withinS !== undefined && !row.fresh) return "too_late";
    await tx.update(xvPosts).set({ undoneAt: sql`now()`, undoneBy: by.id }).where(eq(xvPosts.id, row.id));
    return "undone";
  });
}

/**
 * Takes the posted decisions learn may add to the directory: standing, past `olderThanS` (longer than the undo window)
 * and not taken before. They are marked taken in the same statement, so two learn runs never take one post twice and a
 * post undone a moment earlier is never taken. Oldest first.
 */
export async function xvTakePostsToLearn(db: Db, orgId: string, olderThanS: number, limit = 200): Promise<XvPostRow[]> {
  const res = await db.execute<{ id: string | number }>(sql`
    update xvideos.clip_post set learned_at = now()
    where id in (
      select id from xvideos.clip_post
      where org_id = ${orgId} and action = 'posted' and undone_at is null and learned_at is null
        and at < now() - make_interval(secs => ${olderThanS})
      order by at limit ${limit}
      for update skip locked)
    returning id`);
  const ids = res.rows.map((r) => Number(r.id));
  if (!ids.length) return [];
  return db.select().from(xvPosts).where(inArray(xvPosts.id, ids)).orderBy(xvPosts.at);
}

/** Gives taken posts back (the build that should have learned them failed), so the next round takes them again */
export async function xvReleasePosts(db: Db, ids: readonly number[]): Promise<void> {
  if (ids.length) await db.update(xvPosts).set({ learnedAt: null }).where(inArray(xvPosts.id, [...ids]));
}

// ─── reads for the API ───────────────────────────────────────────────────────

export interface XvListOptions {
  /** One day folder's clips, "2026-11-27" */
  day: string;
  statuses?: readonly XvClipStatus[];
  limit?: number;
}

/**
 * A clip with what the desk needs around it: its screen read's outcome (step 4), the editor's saved draft and hold, and
 * the decision that stands (step 6)
 */
export interface XvListedClip {
  clip: XvClipRow;
  screenHeadline: string | null;
  screenResult: XvHeadlineResult | null;
  desk: (Pick<XvDraftRow, "draft" | "heldByName" | "heldAt" | "updatedAt"> & { heldBy?: string | null }) | null;
  decision: Pick<XvPostRow, "id" | "action" | "text" | "reason" | "byName" | "at"> | null;
}

const LISTED = {
  clip: xvClips,
  screenHeadline: xvScreens.headline,
  screenResult: xvScreens.result,
  draft: xvDrafts.draft,
  heldBy: xvDrafts.heldBy,
  heldByName: xvDrafts.heldByName,
  heldAt: xvDrafts.heldAt,
  draftAt: xvDrafts.updatedAt,
  postId: xvPosts.id,
  action: xvPosts.action,
  postText: xvPosts.text,
  reason: xvPosts.reason,
  byName: xvPosts.byName,
  decidedAt: xvPosts.at,
};

/** One row of LISTED as the left joins give it (drizzle infers the same; a column type change fails here) */
interface ListedRow {
  clip: XvClipRow;
  screenHeadline: string | null;
  screenResult: XvHeadlineResult | null;
  draft: XvDeskDraft | null;
  heldBy: string | null;
  heldByName: string | null;
  heldAt: Date | null;
  draftAt: Date | null;
  postId: number | null;
  action: XvDecision | null;
  postText: string | null;
  reason: string | null;
  byName: string | null;
  decidedAt: Date | null;
}

function listed(r: ListedRow): XvListedClip {
  return {
    clip: r.clip,
    screenHeadline: r.screenHeadline,
    screenResult: r.screenResult,
    desk: r.draftAt ? { draft: r.draft, heldBy: r.heldBy, heldByName: r.heldByName, heldAt: r.heldAt, updatedAt: r.draftAt } : null,
    decision:
      r.postId !== null && r.action && r.decidedAt
        ? { id: r.postId, action: r.action, text: r.postText, reason: r.reason, byName: r.byName, at: r.decidedAt }
        : null,
  };
}

/** The most clips one list answers */
export const XV_LIST_MAX = 5000;

/** One day folder's clips, every video (x-marked or not), newest file first */
export async function xvListClips(db: Db, orgId: string, opts: XvListOptions): Promise<XvListedClip[]> {
  const where = [eq(xvClips.orgId, orgId), eq(xvClips.day, opts.day)];
  if (opts.statuses?.length) where.push(inArray(xvClips.status, [...opts.statuses]));
  const rows = await db
    .select(LISTED)
    .from(xvClips)
    .leftJoin(xvScreens, eq(xvScreens.clipId, xvClips.id))
    .leftJoin(xvDrafts, eq(xvDrafts.clipId, xvClips.id))
    .leftJoin(xvPosts, and(eq(xvPosts.clipId, xvClips.id), sql`${xvPosts.undoneAt} is null`))
    .where(and(...where))
    .orderBy(desc(xvClips.mtime))
    // A whole day folder: the desk asks for no pages (162 videos by 9 pm on 30 Nov, with more days far busier)
    .limit(Math.min(opts.limit ?? XV_LIST_MAX, XV_LIST_MAX));
  return rows.map((r): XvListedClip => listed(r));
}

export interface XvDayCount {
  /** "2026-11-27" */
  day: string;
  /** Videos on the share */
  clips: number;
  /** Of them, x-marked */
  picked: number;
  /** Of them, marked done */
  done: number;
}

/**
 * The day folders that hold videos now, newest first: the desk's month / day selector. A file cleared from the share
 * is gone for good, so a day whose files are all gone is not listed.
 */
export async function xvListDays(db: Db, orgId: string): Promise<XvDayCount[]> {
  const rows = await db
    .select({
      day: xvClips.day,
      clips: sql<number>`count(*)::int`,
      picked: sql<number>`(count(*) filter (where ${xvClips.picked}))::int`,
      done: sql<number>`(count(*) filter (where ${xvClips.done}))::int`,
    })
    .from(xvClips)
    .where(and(eq(xvClips.orgId, orgId), ne(xvClips.status, "gone"), isNotNull(xvClips.day)))
    .groupBy(xvClips.day)
    .orderBy(desc(xvClips.day));
  return rows.filter((r): r is XvDayCount => r.day !== null);
}

export async function xvGetClip(
  db: Db,
  orgId: string,
  id: string,
): Promise<(XvListedClip & { evidence: XvEvidence | null }) | null> {
  const rows = await db
    .select({ ...LISTED, evidence: xvEvidence.evidence })
    .from(xvClips)
    .leftJoin(xvEvidence, eq(xvEvidence.clipId, xvClips.id))
    .leftJoin(xvScreens, eq(xvScreens.clipId, xvClips.id))
    .leftJoin(xvDrafts, eq(xvDrafts.clipId, xvClips.id))
    .leftJoin(xvPosts, and(eq(xvPosts.clipId, xvClips.id), sql`${xvPosts.undoneAt} is null`))
    .where(and(eq(xvClips.orgId, orgId), eq(xvClips.id, id)));
  const row = rows[0];
  return row ? { ...listed(row), evidence: row.evidence ?? null } : null;
}
