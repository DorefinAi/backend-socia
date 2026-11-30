// Training steps 3 and 5: scores headline writers on test.jsonl (build-pairs.ts), the same way the trials scored them.
//
// For each test video the model gets the production prompt and its headline is compared with the desk's, both cut by
// the desk rule (src/headline/desk.ts: the part before the first "|" or "।"): word match (the baseline's cover(), as
// judge.py scores it) and letter similarity. Writers compared:
//
//   <model>            the prompt as production sends it (e.g. qwen3:14b today, qwen3-xv once trained)
//   <model>+examples   the same, with the 8 training headlines most like this video's screen text added as style
//                      examples (no training needed; the baseline a trained model must beat)
//
//   node --env-file=.env --import tsx training/evaluate.ts [--models qwen3:14b,qwen3-xv] [--examples 8] [--data <dir>]
//   --data   a dataset folder (build-pairs.ts); default the registry's latest, else <XVIDEOS_CACHE>/training itself
//   writes <XVIDEOS_CACHE>/training/eval-<time>.json

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { xvDeskHeadline, xvScoreWords, xvWordCover } from "../src/headline/desk";
import { xvLineKey, xvSimilarity } from "../src/headline/lines";
import { XvModelClient, xvParseModelAnswer } from "../src/headline/model";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = join(process.env.XVIDEOS_CACHE ?? ".", "training");
function latestDataset(): string {
  const registry = join(dir, "datasets", "registry.json");
  if (!existsSync(registry)) return dir;
  const r = JSON.parse(readFileSync(registry, "utf8")) as { datasets: { id: string; dir: string }[]; latest: string | null };
  const d = r.datasets.find((x) => x.id === r.latest);
  return d ? join(dir, "datasets", d.dir) : dir;
}
const data = arg("--data") ?? latestDataset();
const models = (arg("--models") ?? "qwen3:14b").split(",");
const nExamples = Number(arg("--examples") ?? "8");
const ollama = process.env.XVIDEOS_OLLAMA_URL ?? "http://127.0.0.1:11434";

interface Row {
  id: string;
  day: string;
  messages: { role: string; content: string }[];
}
const load = (f: string): Row[] =>
  readFileSync(join(data, f), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Row);
const test = load("test.jsonl");
const train = load("train.jsonl");
// Datasets built before the desk rule kept "। Sikar News" tails: cut here too
const headlineOf = (r: Row) => xvDeskHeadline((JSON.parse(r.messages[1]!.content) as { headline: string }).headline);
const promptOf = (r: Row) => r.messages[0]!.content;

// The trials' word match (src/headline/desk.ts), the one judge.py reproduces; its words also pick the style examples
const words = xvScoreWords;
const cover = xvWordCover;

// The training headlines most like a test video's screen text (shared words), as style examples
const trainWords = train.map((r) => ({ headline: headlineOf(r), words: new Set(words(promptOf(r).split("## हेडलाइन बार")[1] ?? "")) }));
function examplesFor(prompt: string): string[] {
  const mine = new Set(words(prompt.split("## हेडलाइन बार")[1] ?? ""));
  return trainWords
    .map((t) => ({ t, score: [...t.words].filter((w) => mine.has(w)).length }))
    .sort((a, b) => b.score - a.score)
    .slice(0, nExamples)
    .map((x) => x.t.headline);
}
const withExamples = (prompt: string, ex: string[]) =>
  prompt.replace("## हेडलाइन बार (समय के क्रम में)", `## डेस्क की मिलती-जुलती पुरानी हेडलाइन (सिर्फ़ शैली के लिए; इनके तथ्य मत लेना)\n${ex.map((h) => `- ${h}`).join("\n")}\n\n## हेडलाइन बार (समय के क्रम में)`);

const writers = models.flatMap((m) => [
  { name: m, model: m, examples: false },
  { name: `${m}+examples`, model: m, examples: true },
]);
const results: Record<string, { cover: number; letters: number; failed: number; n: number }> = {};
const detail: { id: string; desk: string; got: Record<string, string> }[] = [];

for (const r of test) {
  const desk = headlineOf(r);
  const row = { id: r.id, desk, got: {} as Record<string, string> };
  for (const w of writers) {
    const res = (results[w.name] ??= { cover: 0, letters: 0, failed: 0, n: 0 });
    const prompt = w.examples ? withExamples(promptOf(r), examplesFor(promptOf(r))) : promptOf(r);
    try {
      const got = xvParseModelAnswer((await new XvModelClient(ollama, w.model).ask(prompt)).content).headline;
      res.cover += cover(desk, got);
      res.letters += xvSimilarity(xvLineKey(got), xvLineKey(desk));
      row.got[w.name] = got;
    } catch {
      res.failed++;
    }
    res.n++;
  }
  detail.push(row);
  if (detail.length % 10 === 0) console.log(`${detail.length}/${test.length}`);
}

const summary = Object.fromEntries(
  Object.entries(results).map(([k, v]) => [k, { wordMatch: +(v.cover / v.n).toFixed(3), letterMatch: +(v.letters / v.n).toFixed(3), failed: v.failed, videos: v.n }]),
);
console.table(summary);
writeFileSync(join(dir, `eval-${Date.now()}.json`), JSON.stringify({ data, summary, detail }, null, 1), "utf8");
