// Programme names (src/headline/lines.ts, fix C) found by the day's detection, kept in <XVIDEOS_CACHE>/programmes.json
// so they are cut on every later clip: a programme day's first clips go through before the day has the 3 repeated lines
// that find the name (27 Nov: every bar line started "गांव की"). The file is a cache: missing or unreadable, the worker
// starts with no names (and says so once) and goes on; a write that fails is logged and kept in memory.
// A name expires XV_PROGRAMME_EXPIRY_DAYS after it was last found: programmes are seasonal ("गांव की पंचायत" ran for the
// panchayat elections), and a stale name would cut the first words off a real headline line that happens to start
// with them. Expired names are not applied to a clip and are dropped from the file on its next write.
//
//   { "programmes": [{ "prefix": ["गाव", "की"], "firstSeen": "2026-11-27", "lastSeen": "2026-11-28", "days": ["2026-11-27", "2026-11-28"] }] }

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "pino";

export interface XvKnownProgramme {
  /** The name as word keys (xvLineKey) */
  prefix: string[];
  firstSeen: string;
  lastSeen: string;
  /** Every day it was found on */
  days: string[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A name last found more than this many days before the clip's day is not applied */
export const XV_PROGRAMME_EXPIRY_DAYS = 30;

/** The oldest lastSeen still applied on `day` (YYYY-MM-DD, compared as text) */
export function xvProgrammeCutoff(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! - XV_PROGRAMME_EXPIRY_DAYS)).toISOString().slice(0, 10);
}
const isProgramme = (p: unknown): p is XvKnownProgramme => {
  const o = p as XvKnownProgramme;
  return (
    !!o &&
    Array.isArray(o.prefix) &&
    o.prefix.length > 0 &&
    o.prefix.every((w) => typeof w === "string" && w) &&
    DAY.test(String(o.firstSeen)) &&
    DAY.test(String(o.lastSeen)) &&
    Array.isArray(o.days) &&
    o.days.every((d) => DAY.test(String(d)))
  );
};

export class XvProgrammeStore {
  private list: XvKnownProgramme[] | null = null;

  constructor(
    private readonly file: string,
    private readonly log: Pick<Logger, "warn">,
  ) {}

  private async load(): Promise<XvKnownProgramme[]> {
    if (this.list) return this.list;
    let list: XvKnownProgramme[] = [];
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as { programmes?: unknown };
      if (!Array.isArray(raw?.programmes)) throw new Error("no programmes list");
      list = raw.programmes.filter(isProgramme);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.log.warn({ file: this.file, err: (err as Error).message }, "x videos known programmes unreadable; starting without them");
    }
    this.list = list;
    return list;
  }

  /** The names to cut on a clip of `day`: those found within the last XV_PROGRAMME_EXPIRY_DAYS days */
  async known(day: string): Promise<string[][]> {
    const cutoff = DAY.test(day) ? xvProgrammeCutoff(day) : "";
    return (await this.load()).filter((p) => p.lastSeen >= cutoff).map((p) => p.prefix);
  }

  /**
   * The names the day's detection found, with names expired by `day` pruned; written (atomically) only when something
   * is new or pruned
   */
  async record(day: string, prefixes: readonly (readonly string[])[]): Promise<void> {
    if (!DAY.test(day) || !prefixes.length) return;
    const cutoff = xvProgrammeCutoff(day);
    const all = await this.load();
    const list = all.filter((p) => p.lastSeen >= cutoff);
    let changed = list.length !== all.length;
    this.list = list;
    for (const words of prefixes) {
      const prefix = [...words];
      const p = list.find((x) => x.prefix.join(" ") === prefix.join(" "));
      if (!p) {
        list.push({ prefix, firstSeen: day, lastSeen: day, days: [day] });
        changed = true;
      } else if (!p.days.includes(day)) {
        p.days = [...p.days, day].sort();
        p.firstSeen = p.days[0]!;
        p.lastSeen = p.days.at(-1)!;
        changed = true;
      }
    }
    if (!changed) return;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      await writeFile(tmp, JSON.stringify({ programmes: list }, null, 1), "utf8");
      await rename(tmp, this.file);
    } catch (err) {
      this.log.warn({ file: this.file, err: (err as Error).message }, "x videos known programmes not saved; kept in memory");
    }
  }
}
