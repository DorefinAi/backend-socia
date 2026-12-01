// Reads the video share, never writes it: lists a month's day folders, walks a day folder and every folder under it,
// and stats the video files. Every call has a timeout (an SMB hang can last minutes); a listing cut short says so, so
// the caller never takes clips off the desk on a partial scan.

import { promises as fsp } from "node:fs";
import { dirname, join } from "node:path";
import { xvDayDate, xvIsVideo, xvMatchFolder, type XvMonth } from "../share/rules";
import { xvCanCheckWhole, xvMp4Whole } from "../share/whole";

/** A share call slower than this counts as the share being down */
export const XV_SHARE_TIMEOUT_MS = 20_000;
/**
 * File checks that may hang at once. Each holds one of Node's file threads until the share answers (if it ever does);
 * past this the share is treated as down, before nothing is left for the other reads
 */
const MAX_STUCK_CHECKS = 4;
/**
 * Folders under a day folder are walked this deep. The desk's own folders follow no pattern ("Convert 3 pm to\New
 * folder\…"); the limit only stops a folder loop.
 */
const MAX_DEPTH = 8;
/** Stats at once: low enough that a hung share cannot fill Node's thread pool (UV_THREADPOOL_SIZE=16) */
const STAT_CONCURRENCY = 8;

export interface XvShareFs {
  readdir: (path: string) => Promise<{ name: string; isDirectory(): boolean; isFile(): boolean }[]>;
  stat: (path: string) => Promise<{ size: number; mtime: Date }>;
  /** Whether the MP4 at `path`, `size` bytes long, has all its boxes (xvMp4Whole) */
  isWhole: (path: string, size: number) => Promise<boolean>;
}

const realFs: XvShareFs = {
  readdir: (path) => fsp.readdir(path, { withFileTypes: true }),
  stat: (path) => fsp.stat(path),
  async isWhole(path, size) {
    const file = await fsp.open(path, "r");
    try {
      return await xvMp4Whole(size, async (at, length) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, at);
        return buffer.subarray(0, bytesRead);
      });
    } finally {
      await file.close();
    }
  },
};

export interface XvFoundFile {
  /** Folder parts under the share root: year, month (as on the share), day, the folders inside the day */
  folder: string[];
  fileName: string;
  size: number;
  mtime: Date;
}

export interface XvDayListing {
  files: XvFoundFile[];
  /** Every folder under the day was listed and every file stated: safe to mark the missing ones gone */
  complete: boolean;
  /** Full paths of the folders that could not be listed and the files that could not be stated this time */
  unread: string[];
}

export interface XvMonthListing {
  /** The month folder's parts as on the share (["2026", "November 2026"]), or null when the share has none yet */
  monthFolder: string[] | null;
  /** Its day folders, newest first: the date ("2026-11-27"), the folder's name and its parts; non-date folders are left out */
  days: { folder: [string, string, string]; name: string; day: string }[];
}

export class XvShareUnreachable extends Error {
  constructor(readonly code: string) {
    super(`The video share cannot be read (${code}).`);
    this.name = "XvShareUnreachable";
  }
}

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "EUNKNOWN";
const isMissing = (err: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(err));

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("share timeout"), { code: "ETIMEDOUT" })), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class XvShareReader {
  /** Files whose check timed out and has still not come back */
  private readonly stuck = new Set<string>();

  constructor(
    readonly root: string,
    private readonly fs: XvShareFs = realFs,
    private readonly timeoutMs = XV_SHARE_TIMEOUT_MS,
  ) {}

  private async readdir(parts: readonly string[]) {
    return withTimeout(this.fs.readdir(join(this.root, ...parts)), this.timeoutMs);
  }

  /** The share's own name for a child folder of `parts` (month folders differ in case), or null */
  private async child(parts: readonly string[], name: string): Promise<string | null> {
    const entries = await this.readdir(parts);
    return xvMatchFolder(entries.filter((e) => e.isDirectory()).map((e) => e.name), name);
  }

  /** A month's day folders. Throws XvShareUnreachable when the share cannot be read. */
  async listMonth(month: XvMonth): Promise<XvMonthListing> {
    try {
      const year = await this.child([], month.year);
      const name = year && (await this.child([year], month.month));
      if (!year || !name) return { monthFolder: null, days: [] };
      const days = (await this.readdir([year, name]))
        .filter((e) => e.isDirectory())
        .flatMap((e) => {
          const day = xvDayDate(e.name, month);
          return day ? [{ folder: [year, name, e.name] as [string, string, string], name: e.name, day }] : [];
        })
        .sort((a, b) => b.day.localeCompare(a.day));
      return { monthFolder: [year, name], days };
    } catch (err) {
      throw new XvShareUnreachable(codeOf(err));
    }
  }

  /**
   * The video files of one day folder, at any depth under it. A day folder deleted from the share lists as empty and
   * complete (its clips are gone). Throws XvShareUnreachable when the day folder cannot be read, so a hung share
   * stops the scan at the first folder instead of waiting out every day of the month.
   */
  async listDay(dayFolder: readonly string[]): Promise<XvDayListing> {
    const found: { folder: string[]; name: string }[] = [];
    const unread: string[] = [];
    const walk = async (parts: string[], depth: number): Promise<void> => {
      let entries;
      try {
        entries = await this.readdir(parts);
      } catch (err) {
        if (depth === 0) {
          if (isMissing(err)) return;
          throw new XvShareUnreachable(codeOf(err));
        }
        // A folder inside the day that cannot be read, or was renamed mid-scan: nothing may be marked gone this time
        unread.push(join(this.root, ...parts));
        return;
      }
      for (const e of entries) {
        if (e.isFile() && xvIsVideo(e.name)) found.push({ folder: parts, name: e.name });
        else if (e.isDirectory() && depth < MAX_DEPTH) await walk([...parts, e.name], depth + 1);
      }
    };
    await walk([...dayFolder], 0);

    const files: XvFoundFile[] = [];
    for (let i = 0; i < found.length; i += STAT_CONCURRENCY) {
      const batch = found.slice(i, i + STAT_CONCURRENCY);
      const stats = await Promise.allSettled(batch.map((f) => withTimeout(this.fs.stat(join(this.root, ...f.folder, f.name)), this.timeoutMs)));
      stats.forEach((s, j) => {
        const f = batch[j]!;
        // A file listed but gone by its stat was most likely renamed (x → x…done) between the two calls: incomplete, so
        // the clip is not taken off the desk while the new name settles
        if (s.status === "fulfilled") files.push({ folder: f.folder, fileName: f.name, size: s.value.size, mtime: s.value.mtime });
        else unread.push(this.pathOf(f.folder, f.name));
      });
    }
    return { files, complete: !unread.length, unread };
  }

  /**
   * Whether the file at `path` has finished arriving, as far as it can be told: false while an MP4 is missing a part, or
   * cannot be opened (still held by whatever writes it); true for a type that cannot be checked. A check that hangs on
   * one file is false too, and is not started again until it comes back, so the other videos carry on. Throws
   * XvShareUnreachable when its folder cannot be listed either (the share hangs, so a scan does not wait it out file by
   * file), or when too many checks are hanging.
   */
  async isWhole(path: string, size: number): Promise<boolean> {
    if (!xvCanCheckWhole(path)) return true;
    if (this.stuck.has(path)) return false;
    if (this.stuck.size >= MAX_STUCK_CHECKS) throw new XvShareUnreachable("ETIMEDOUT");
    const check = this.fs.isWhole(path, size);
    try {
      return await withTimeout(check, this.timeoutMs);
    } catch (err) {
      if (codeOf(err) !== "ETIMEDOUT") return false;
      this.stuck.add(path);
      const done = () => void this.stuck.delete(path);
      check.then(done, done);
      try {
        await withTimeout(this.fs.readdir(dirname(path)), this.timeoutMs);
      } catch (listError) {
        throw new XvShareUnreachable(codeOf(listError));
      }
      return false;
    }
  }

  /** The file's full path on the share */
  pathOf(folder: readonly string[], fileName: string): string {
    return join(this.root, ...folder, fileName);
  }
}
