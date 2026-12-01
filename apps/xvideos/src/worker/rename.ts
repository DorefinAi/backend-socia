// The rename role (XVIDEOS_RENAME=on only): after Copy & Mark Posted, the video's file on the share becomes
// X_Done_<line 1 of the posted caption> (share/done-name.ts), once its download has had time to finish. Only the video
// is renamed, never a file beside it, and never over another file (worker/move.ts). A rename that cannot be done now
// (the file open in another program, the share down, no right to write) is tried again later; the post stands.

import { stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Db } from "@socia/db";
import type { Logger } from "pino";
import { xvClaimJob, xvDeferJob, xvFinishJob, xvSaveRename, xvStandingPost } from "../db/clips";
import { xvDoneName } from "../share/done-name";
import { xvFingerprint, xvHeading, xvMarks } from "../share/rules";
import { xvMoveNoOverwrite } from "./move";
import type { XvShareReader } from "./share";

const LEASE_S = 120;
/** A rename that failed is tried again after a minute, after ten minutes of failing every five */
export const XV_RENAME_RETRY_S = [60, 5 * 60] as const;
const SOON_MS = 10 * 60_000;
/** The share clears a day's files within days: after this long there is nothing left to rename */
const GIVE_UP_MS = 4 * 24 * 3600_000;
/** A share call that never answers must not hold the role */
const MOVE_TIMEOUT_MS = 30_000;

function within<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("share timeout"), { code: "ETIMEDOUT" })), MOVE_TIMEOUT_MS);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class XvRenameStep {
  constructor(
    private readonly db: Db,
    private readonly share: XvShareReader,
    private readonly log: Logger,
    private readonly move: typeof xvMoveNoOverwrite = xvMoveNoOverwrite,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async tick(): Promise<boolean> {
    const job = await xvClaimJob(this.db, "rename", LEASE_S);
    if (!job) return false;
    const { clip } = job;
    const about = { clip: job.clipId, file: clip.fileName };
    const finish = async (why: string) => {
      await xvFinishJob(this.db, job, null);
      this.log.info(about, `x videos rename: ${why}`);
      return true;
    };

    const post = await xvStandingPost(this.db, job.clipId);
    if (!post) return finish("not needed, the clip is no longer marked posted");
    if (clip.done) return finish("not needed, the file is marked done on the share already");

    const folder = join(this.share.root, ...clip.folder);
    const caption = (post.title?.trim() || post.text?.trim() || "").split("\n")[0]!;
    const wanted = xvDoneName(caption, extname(clip.fileName), folder);
    if (!wanted) return finish("left as it is: the caption gives no name Windows can take in this folder");

    try {
      const there = await within(stat(join(folder, clip.fileName)));
      // Another file may have taken the name since the last scan: only the video that was posted is renamed
      if (xvFingerprint(there.size, there.mtime) !== clip.fingerprint) throw Object.assign(new Error("the file under that name is not the posted video any more"), { code: "ECHANGED" });
      const name = await within(this.move(folder, clip.fileName, wanted));
      const marks = xvMarks(name);
      await xvFinishJob(this.db, job, null, (tx) => xvSaveRename(tx, job.clipId, { fileName: name, heading: xvHeading(name), title: marks.title }));
      this.log.info({ ...about, to: name }, "x videos renamed a posted video");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "EUNKNOWN";
      const age = this.now() - job.createdAt.getTime();
      if (age > GIVE_UP_MS) {
        await xvFinishJob(this.db, job, null);
        this.log.error({ ...about, code }, "x videos rename given up after days of trying; the post stands, the file keeps its name");
        return true;
      }
      const wait = XV_RENAME_RETRY_S[age < SOON_MS ? 0 : 1];
      await xvDeferJob(this.db, job, wait, `rename: ${code}`);
      this.log.warn({ ...about, code, retryInS: wait }, "x videos rename did not go through; trying again later");
    }
    return true;
  }
}
