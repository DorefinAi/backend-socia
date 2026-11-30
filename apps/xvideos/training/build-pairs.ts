// Training step 2: the captured reads (capture-pairs.ts, scripts/_baseline.mts) as training examples, exactly as
// production asks the model. The rules (which reads, the prompt, the answer, train, val or test) are in pairs.ts.
//
// The answer the model should give is the desk's headline:
//   headline          the desk's title before its first "|" or "।" (src/headline/desk.ts; production adds the ending)
//   district / state  from the first tag naming a Rajasthan district ("| Jaipur News"), else a leading "#Jaipur:", else
//                     what the base model said
//   place, topics     what the base model (qwen3:14b) says for the same prompt (--distill, every split, so test answers
//                     have the same shape as train), so training changes the headline and nothing else the composer
//                     reads. Without --distill they are empty and the trained model would learn to leave them empty:
//                     use --distill for a real run.
//
// Split by day: a read on a --test-days day is test, on a --val-days day val (share clip or X post alike), everything
// else is train. Each line: {id, day, source, split, deskDistrict, usedSpeech, keptLines, fingerprint, messages};
// deskDistrict (the district the desk's title names, "" when none) is for judge.py.
//
// Every build is a new dataset, never written over: <root>/datasets/d<NNN>-<YYYYMMDD-HHMMSS>/ with train.jsonl,
// val.jsonl, test.jsonl, build-report.json and manifest.json (inputs, days, counts, every row's id and fingerprint, the
// parent dataset and which rows are new against it). <root>/datasets/registry.json lists them and names the latest. The
// folder is written under a temporary name and renamed when complete, so a half-written dataset never shows.
//
// The base model's answers are kept in <root>/distill-cache.jsonl by sha1(prompt) and model: a rebuild asks only for
// prompts it has not seen (~40 min of GPU saved). A missing cache is seeded from a previous build's train.jsonl and
// test.jsonl in --seed-from (default <root>): those rows' prompts are what the base model was asked.
//
//   node --env-file=.env --import tsx training/build-pairs.ts [--in a.jsonl,b.jsonl,...] [--root <dir>] [--out <dir>]
//        [--test-days 2026-11-21,2026-11-27,2026-11-28] [--val-days 2026-08-28,...,2026-08-31] [--distill]
//        [--distill-model qwen3:14b] [--seed-from <dir>]
//   --distill-model  the base model asked for place and topics, default qwen3:14b. Not XVIDEOS_HEADLINE_MODEL: once
//                    production runs the trained model, distilling from it would feed training its own answers
//   --root   default <XVIDEOS_CACHE>/training
//   --in     default <root>/share-reads.jsonl and xposts-reads.jsonl (the ones that exist)
//   --out    writes exactly there instead (train/val/test.jsonl, build-report.json, manifest.json), no registry

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { xvLoadDirectory } from "../src/compose/compose";
import { XvModelClient, xvParseModelAnswer } from "../src/headline/model";
import {
  XV_DEFAULT_TEST_DAYS,
  XV_DEFAULT_VAL_DAYS,
  XV_NO_BASE,
  xvBuildPairs,
  xvDatasetName,
  xvExampleRow,
  xvNewVsParent,
  xvPromptStats,
  xvSeedFromRow,
  xvSha1,
  type XvBaseAnswer,
  type XvSplit,
  type XvTrainRead,
} from "./pairs";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const days = (v: string) => new Set(v.split(",").map((d) => d.trim()).filter(Boolean));
const root = arg("--root") ?? join(process.env.XVIDEOS_CACHE ?? ".", "training");
const outDir = arg("--out");
const seedFrom = arg("--seed-from") ?? root;
const wanted = (arg("--in") ?? [join(root, "share-reads.jsonl"), join(root, "xposts-reads.jsonl")].join(",")).split(",").map((f) => f.trim()).filter(Boolean);
const missing = wanted.filter((f) => !existsSync(f));
if (arg("--in") && missing.length) throw new Error(`--in file not found: ${missing.join(", ")}`);
const inputs = wanted.filter((f) => existsSync(f));
if (!inputs.length) throw new Error(`no reads to build from (looked for ${wanted.join(", ")})`);
const testDays = days(arg("--test-days") ?? XV_DEFAULT_TEST_DAYS.join(","));
const valDays = days(arg("--val-days") ?? XV_DEFAULT_VAL_DAYS.join(","));
const distill = args.includes("--distill");
const model = new XvModelClient(process.env.XVIDEOS_OLLAMA_URL ?? "http://127.0.0.1:11434", arg("--distill-model") ?? "qwen3:14b");

/** Temp file + rename: a reader never sees half a file */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}
/** JSON lines; a line that does not parse (a file still being written ends mid-line) is counted, not fatal */
function jsonl<T>(file: string): { rows: T[]; bad: number } {
  let bad = 0;
  const rows = readFileSync(file, "utf8")
    .replace(/^﻿/, "")
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        bad++;
        return [];
      }
    });
  return { rows, bad };
}

let badLines = 0;
const reads: XvTrainRead[] = inputs.flatMap((f) => {
  const { rows, bad } = jsonl<XvTrainRead>(f);
  badLines += bad;
  return rows;
});

const { pairs, report } = xvBuildPairs(reads, { testDays, valDays, places: xvLoadDirectory().places });
if (!distill) console.warn("no --distill: place_hindi and topic_hashtags are left empty in the answers (fine for a pilot, not for the real run)");

// The distill cache: one line per answer, appended as it comes, so a stopped run keeps what it paid for
interface CacheLine extends XvBaseAnswer {
  key: string;
  model: string;
  seeded?: boolean;
}
mkdirSync(root, { recursive: true });
const cacheFile = join(root, "distill-cache.jsonl");
const cache = new Map<string, XvBaseAnswer>();
const cacheKey = (m: string, key: string) => `${m}\n${key}`;
let seeded = 0;
if (existsSync(cacheFile)) {
  for (const c of jsonl<CacheLine>(cacheFile).rows) if (c?.key && c.model) cache.set(cacheKey(c.model, c.key), c);
} else {
  // Rows of an earlier build carry the base model's place and topics; the district may be the desk's (kept: it is
  // only used where the desk's title names none, and then the build had nothing better either)
  const lines: CacheLine[] = [];
  for (const f of ["train.jsonl", "val.jsonl", "test.jsonl"].map((n) => join(seedFrom, n)).filter(existsSync)) {
    for (const row of jsonl<{ messages?: { role: string; content: string }[] }>(f).rows) {
      const s = xvSeedFromRow(row);
      if (!s || cache.has(cacheKey(model.model, s.key))) continue;
      cache.set(cacheKey(model.model, s.key), s.base);
      lines.push({ key: s.key, model: model.model, seeded: true, ...s.base });
    }
  }
  seeded = lines.length;
  writeAtomic(cacheFile, lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : ""));
}

let distillFailed = 0;
let cached = 0;
let asked = 0;
const rows: Record<XvSplit, ReturnType<typeof xvExampleRow>[]> = { train: [], val: [], test: [] };
for (const p of pairs) {
  const key = xvSha1(p.prompt);
  const hit = cache.get(cacheKey(model.model, key));
  if (hit) cached++;
  let base: XvBaseAnswer = XV_NO_BASE;
  if (distill) {
    if (hit) base = hit;
    else {
      asked++;
      try {
        const a = xvParseModelAnswer((await model.ask(p.prompt)).content);
        base = { placeHindi: a.placeHindi, district: a.district, state: a.state, topicHashtags: a.topicHashtags };
        cache.set(cacheKey(model.model, key), base);
        appendFileSync(cacheFile, JSON.stringify({ key, model: model.model, ...base } satisfies CacheLine) + "\n", "utf8");
      } catch {
        distillFailed++;
      }
      if (asked % 50 === 0) console.log(`distill: asked ${asked} (${cached} from the cache) of ${pairs.length}`);
    }
  }
  rows[p.split].push(xvExampleRow(p, base));
}

const counts = { train: rows.train.length, val: rows.val.length, test: rows.test.length };
const full = {
  inputs,
  badLines,
  testDays: [...testDays],
  valDays: [...valDays],
  distill,
  distillFailed,
  distillCache: { file: cacheFile, model: model.model, entries: cache.size, seeded, cached, asked },
  ...report,
  promptsTrain: xvPromptStats(pairs.filter((p) => p.split === "train").map((p) => p.prompt)),
  promptsVal: xvPromptStats(pairs.filter((p) => p.split === "val").map((p) => p.prompt)),
  promptsTest: xvPromptStats(pairs.filter((p) => p.split === "test").map((p) => p.prompt)),
};
const ids = (split: XvSplit) => rows[split].map((r) => ({ id: r.id, fingerprint: r.fingerprint }));
const manifestRows = { train: ids("train"), val: ids("val"), test: ids("test") };
const jsonlText = (xs: readonly unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n") + (xs.length ? "\n" : "");

/** The dataset's files into `dir` (each atomic) */
function writeDataset(dir: string, manifest: object): void {
  mkdirSync(dir, { recursive: true });
  for (const split of ["train", "val", "test"] as const) writeAtomic(join(dir, `${split}.jsonl`), jsonlText(rows[split]));
  writeAtomic(join(dir, "build-report.json"), JSON.stringify(full, null, 1));
  writeAtomic(join(dir, "manifest.json"), JSON.stringify(manifest, null, 1));
}

const created = new Date();
let where: string;
if (outDir) {
  writeDataset(outDir, { id: null, created: created.toISOString(), inputs, testDays: [...testDays], valDays: [...valDays], counts, parent: null, rows: manifestRows, newVsParent: xvNewVsParent([...manifestRows.train, ...manifestRows.val, ...manifestRows.test], null) });
  where = outDir;
} else {
  interface Entry {
    id: string;
    dir: string;
    created: string;
    counts: typeof counts;
  }
  const datasets = join(root, "datasets");
  mkdirSync(datasets, { recursive: true });
  const registryFile = join(datasets, "registry.json");
  // A registry that does not parse is not written over: it is the only list of what was built
  const registry: { datasets: Entry[]; latest: string | null } = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8")) : { datasets: [], latest: null };
  const numbers = [...registry.datasets.map((d) => d.id), ...readdirSync(datasets)].map((n) => /^(?:\.tmp-)?d(\d+)/.exec(n)?.[1]).filter(Boolean).map(Number);
  const name = xvDatasetName(Math.max(0, ...numbers) + 1, created);
  const parentEntry = registry.latest ? registry.datasets.find((d) => d.id === registry.latest) : undefined;
  let parentRows: { fingerprint: string }[] | null = null;
  if (parentEntry) {
    const m = JSON.parse(readFileSync(join(datasets, parentEntry.dir, "manifest.json"), "utf8")) as { rows: Record<string, { fingerprint: string }[]> };
    parentRows = Object.values(m.rows).flat();
  }
  const all = [...manifestRows.train, ...manifestRows.val, ...manifestRows.test];
  const tmp = join(datasets, `.tmp-${name.dir}`);
  writeDataset(tmp, { id: name.id, created: created.toISOString(), inputs, testDays: [...testDays], valDays: [...valDays], counts, parent: parentEntry?.id ?? null, rows: manifestRows, newVsParent: xvNewVsParent(all, parentRows) });
  renameSync(tmp, join(datasets, name.dir));
  registry.datasets.push({ id: name.id, dir: name.dir, created: created.toISOString(), counts });
  registry.latest = name.id;
  writeAtomic(registryFile, JSON.stringify(registry, null, 1));
  where = join(datasets, name.dir);
}

console.log(JSON.stringify(full, null, 1));
console.log(`dataset written to ${where}`);
if (!rows.test.length) console.warn(`no test examples: none of the reads is on ${[...testDays].join(", ")}`);
if (!rows.val.length) console.warn(`no val examples: none of the reads is on ${[...valDays].join(", ")}`);
