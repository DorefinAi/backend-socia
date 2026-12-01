// The format watchdog's daily list (owner, 1 Dec 2026: catch a new file format the day it arrives). READ-ONLY.
//
//   node --env-file=.env --import tsx packages/db/scripts/format-watch.ts            (today, IST)
//   node --env-file=.env --import tsx packages/db/scripts/format-watch.ts 2026-12-01
//
// Prints, for one IST day of breaking stories, parsed again with the current rules and breaking-formats.json:
//   1. stories the watchdog flags (odd_format): a headline that is only a place, a code, or a piece of the file name;
//   2. other headlines worth a look: no Hindi at all, or one or two words;
//   3. file-name words that are not a known tag and not a reporter in reporter-handles.json: each is a new reporter
//      (add them to reporter-handles.json) or a new desk tag (add it to breaking-formats.json "tags.add").
// Nothing is written anywhere.

import { readFileSync } from "node:fs";
import pg from "pg";
import { PlaceBook, parseBreaking, parseBreakingFormats, parsePlacesData, parseReporterHandles, pickReporter } from "@socia/core";

const day = process.argv[2] ?? new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error("usage: format-watch.ts [YYYY-MM-DD, IST]");
  process.exit(2);
}
const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const formats = parseBreakingFormats(cfg("breaking-formats.json"), (m) => console.log(`breaking-formats.json: ${m}`));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const db = new pg.Client({ connectionString: url });
await db.connect();
await db.query("SET default_transaction_read_only = on");
const { rows } = await db.query<{ source_text: string; file_name: string; t: string }>(
  `SELECT s.source_text, f.file_name, to_char(s.received_at AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') t
     FROM stories s JOIN ingested_files f ON f.id = s.file_id
    WHERE s.layout = 'breaking' AND s.source_text IS NOT NULL AND (s.received_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date
    ORDER BY s.received_at`,
  [day],
);
await db.end();

const odd: string[] = [];
const look: string[] = [];
const unknown = new Map<string, { n: number; file: string; beside: Set<string> }>();
const unmatchedNames = new Set<string>();
for (const r of rows) {
  const s = parseBreaking(r.source_text, r.file_name, book, formats);
  const line = `${r.t}  ${JSON.stringify(s.headline)}  ${r.file_name}`;
  if (s.needsCheck.includes("odd_format")) odd.push(line);
  else if (s.headline && (!/[ऀ-ॿ]/.test(s.headline) || s.headline.trim().split(/\s+/).length <= 2)) look.push(line);
  const who = pickReporter(s.tags.reporter, reporters);
  if (who.unmatchedToken) {
    // Each word of the unknown name, with the words beside it: a word seen beside two different names ("MS" with
    // RAJEEV, PK and LAXMAN) or of three letters or less is a desk code or tag, not a name
    const parts = who.unmatchedToken.split(/[_\s]+/).filter(Boolean);
    for (const w of parts) {
      const u = unknown.get(w) ?? { n: 0, file: r.file_name, beside: new Set<string>() };
      u.n++;
      for (const o of parts) if (o !== w) u.beside.add(o);
      unknown.set(w, u);
    }
    unmatchedNames.add(who.unmatchedToken);
  }
}
const section = (title: string, lines: string[]) => console.log(`\n${title} (${lines.length})\n${lines.map((l) => `  ${l}`).join("\n") || "  none"}`);
console.log(`Format watch for ${day} (IST): ${rows.length} breaking stories`);
section("1. Flagged odd_format: the headline does not look like one", odd);
section("2. Worth a look: no Hindi, or one or two words", look);
section(
  "3. File-name words that look like a desk code or tag, not a name (add a tag to breaking-formats.json \"tags.add\")",
  [...unknown].filter(([w, u]) => u.beside.size >= 2 || w.length <= 3).sort((a, b) => b[1].n - a[1].n)
    .map(([w, u]) => `${w}  ×${u.n}  beside ${[...u.beside].slice(0, 4).join(", ") || "nothing"}  e.g. ${u.file}`),
);
console.log(`\n${unmatchedNames.size} reporter names on the day's files are not in reporter-handles.json (no byline handle for them)`);
