// The usable-data report (the owner's plan, point 1): how many of the downloaded X posts can become examples, by
// month and topic, and which complete, unused days could hold a clean final test of 150-200 videos. The rules are in
// usable.ts; this reads the folders and prints.
//
//   node --import tsx training/report-usable.ts <dataset dir> [<dataset dir> ...] [--out report.json]
//        [--used-days 2026-11-21,2026-11-27,2026-11-28] [--used-months 2026-08]
//   <dataset dir>  a downloader folder holding dataset.jsonl (post_id, post_url, posted_ist, title, caption, ...)
//   --out          the JSON report, default usable-report.json in the current folder
//   --used-days / --used-months   days already used for training, val or test: never offered as test days
// No network, no model: it only reads the dataset files.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { XV_USED_DAYS, XV_USED_MONTHS, xvUsableReport, type XvPostRow } from "./usable";

const args = process.argv.slice(2);
const flags = new Set(["--out", "--used-days", "--used-months"]);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const list = (v: string | undefined, fallback: readonly string[]) => (v === undefined ? [...fallback] : v.split(",").map((d) => d.trim()).filter(Boolean));
const dirs = args.filter((a, i) => !flags.has(a) && !flags.has(args[i - 1] ?? ""));
if (!dirs.length) {
  console.error("usage: report-usable.ts <dataset dir> [<dataset dir> ...] [--out report.json] [--used-days d1,d2] [--used-months 2026-08]");
  process.exit(2);
}

const rows: XvPostRow[] = [];
let badLines = 0;
for (const dir of dirs) {
  const file = join(dir, "dataset.jsonl");
  if (!existsSync(file)) throw new Error(`no dataset.jsonl in ${dir}`);
  const folder = basename(resolve(dir));
  for (const line of readFileSync(file, "utf8").replace(/^﻿/, "").split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      badLines++;
      continue;
    }
    const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
    if (!str(r.post_id) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str(r.posted_ist))) {
      badLines++;
      continue;
    }
    rows.push({ post_id: str(r.post_id), posted_ist: str(r.posted_ist), title: str(r.title), caption: str(r.caption), folder });
  }
}

const report = xvUsableReport(rows, { usedDays: list(arg("--used-days"), XV_USED_DAYS), usedMonths: list(arg("--used-months"), XV_USED_MONTHS) });
const out = arg("--out") ?? "usable-report.json";
writeFileSync(out, JSON.stringify({ builtAt: new Date().toISOString(), inputs: dirs.map((d) => resolve(d)), badLines, ...report }, null, 1) + "\n", "utf8");

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)} %` : "-");
const lines = [
  `Folders: ${report.folders.map((f) => `${f.folder} ${f.posts}${f.newPosts !== f.posts ? ` (${f.newPosts} new)` : ""}`).join(", ")}${badLines ? `; ${badLines} bad lines skipped` : ""}`,
  `Posts ${report.posts} -> unique ${report.unique} -> Hindi desk headline ${report.hindi} -> news ${report.news} -> usable (one per story) ${report.usable} (${pct(report.usable, report.unique)} of unique)`,
  `Dropped: ${report.dropped.duplicatePostIds} duplicate post ids, ${report.dropped.noHindiHeadline} without a Hindi headline, ${Object.entries(report.dropped.kinds).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}, ${report.dropped.duplicateHeadlines} duplicate headlines`,
  `By month: ${Object.entries(report.byMonth).map(([m, n]) => `${m} ${n}`).join(", ")}`,
  `By topic: ${Object.entries(report.byTopic).map(([t, n]) => `${t} ${n} (${pct(n, report.usable)})`).join(", ")}`,
  ...Object.entries(report.byMonthTopic).map(([m, t]) => `  ${m}: ${Object.entries(t).map(([k, n]) => `${k} ${n}`).join(", ")}`),
  `Days (posts / usable / first-last / longest pause / complete / used):`,
  ...report.days.map((d) => `  ${d.day} ${String(d.posts).padStart(3)} ${String(d.usable).padStart(3)}  ${d.first}-${d.last}  ${d.maxGapH.toFixed(1)} h  ${d.complete ? "complete" : "partial "}  ${d.excluded ? "used" : ""}`),
  `Candidate test days (complete, unused): ${report.candidateDays.length ? report.candidateDays.map((d) => `${d.day} (${d.usable})`).join(", ") : "none"}`,
  report.suggestedTest.days.length
    ? `Suggested final test: ${report.suggestedTest.days.join(", ")} = ${report.suggestedTest.usable} videos${report.suggestedTest.enough ? "" : " (short of 150: download more days)"}`
    : "Suggested final test: none possible from these folders (download complete days outside the used ones)",
  `Report: ${resolve(out)}`,
];
console.log(lines.join("\n"));
