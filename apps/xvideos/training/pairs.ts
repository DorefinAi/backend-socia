// Training step 2, the pure part (build-pairs.ts is the CLI around it): which reads become examples, the prompt each
// one gets (exactly as production asks the model), the answer the model should give, and train, val or test. No files,
// no network: unit-tested in test/training-pairs.test.ts.
//
// Rules, in order (each drop is counted in build-report.json):
//   kind        only news posts are examples. Reads carry `kind` when the capture knew it (the August X baseline:
//               "news" | "jc" | "no-fin" | "english" | "short"); without it the same rules are applied here: the JC show
//               (Jagdish Chandra / Bharat 24 / India 24 in the caption or headline), no #FINVideo tag when there is a
//               caption, an English-only headline, fewer than 5 words.
//   tooShort    the desk's headline (src/headline/desk.ts: the part before the first "|" or "।") has fewer than 5 words
//               or no Hindi
//   promo       the headline is the channel's own promo ("First India", "देखिए", "सबसे पहले", "अपडेट सिर्फ")
//   tooLong     the headline runs past 150 letters (the prompt asks for 50-130)
//   newsTail    the headline still ends "<Place> News": the desk left the separator out ("...मौके पर  Bikaner News", 3 of
//               the August posts); dropped here rather than cut, so the desk rule stays the one judge.py mirrors
//   nothingRead nothing on the bar, no other screen text and no speech
//   ungrounded  under 30 % of the headline's Devanagari words are in what the model is sent (kept bar lines, other
//               text, the speech actually used), by the baseline's word rule: the desk wrote from something the screen
//               never showed, and training on it teaches the model to invent. Only Devanagari words count: the desk
//               writes names in English ("Bhajanlal Sharma") that the screen shows in Devanagari, so they never match
//               (17 of the first 44 drops were only that). Fewer than 3 Devanagari words: not checked, kept. After
//               nothingRead, so an empty read stays counted as empty.
//   duplicates  one example per story: the same headline seen again (copies in two folders or days) is kept once;
//               checked last, so a copy dropped above never keeps out a later copy that is fine
// Speech: production reads the anchor only when fewer than 2 bar lines are left after the day's programme filler, so
// the stored speech is used only then. A read that needed speech but was captured without it (speechRead false) is
// counted as speechMissing and goes in with "(नहीं है)", as production would have sent it had the read failed.
// Split by DAY, never by source or at random: a read on a test day (share clip or X post) is test, on a val day val,
// everything else (the August X posts included) is train.

import { createHash } from "node:crypto";
import { xvScoreWords, xvSplitDeskTitle, xvWordCover } from "../src/headline/desk";
import { xvCanonicalDistrict, type XvDistrictPlace } from "../src/headline/district";
import { XV_MIN_BAR_LINES, xvCleanLines, xvDayProgramme, xvLineKey, type XvProgramme } from "../src/headline/lines";
import { xvHeadlinePrompt } from "../src/headline/model";

/** One captured read (capture-pairs.ts, scripts/_baseline.mts); the fields the build uses */
export interface XvTrainRead {
  id: string;
  source: string;
  day: string;
  headline: string;
  barLines: string[];
  otherText: string[];
  speech: string;
  /** The full post text (X posts only) */
  caption?: string;
  /** Set by the capture when it knew it; else xvReadKind works it out */
  kind?: string;
  /** false: the capture did not read the anchor (it only does when fewer than 2 bar lines were left); share reads always read it */
  speechRead?: boolean;
}

/** A place the composer knows (src/compose/compose.ts directory): its tag, a matcher on plain text, its Hindi names */
export type XvTrainPlace = XvDistrictPlace;

export const XV_DEFAULT_TEST_DAYS = ["2026-11-21", "2026-11-27", "2026-11-28"];
/** The last August days: the newest posts outside test, so val picks the epoch on the desk's latest style */
export const XV_DEFAULT_VAL_DAYS = ["2026-08-28", "2026-08-29", "2026-08-30", "2026-08-31"];
/** The channel promoting itself, not a news headline */
export const XV_PROMO = /First India|फर्स्ट इंडिया|देखिए|सबसे पहले|अपडेट सिर्फ/i;
/** A headline with less than this share of its Devanagari words in the model's input is ungrounded */
export const XV_MIN_GROUNDED = 0.3;
/** Fewer Devanagari scoring words than this: too few to judge grounding on, the row is kept */
export const XV_MIN_GROUNDING_WORDS = 3;
/** Longer than this (letters) is not a headline to learn from */
export const XV_MAX_TRAIN_HEADLINE = 150;
/** A place tag left at the end without its separator ("Breaking News: ..." at the start is a topic prefix, kept) */
export const XV_NEWS_TAIL = /\b[A-Za-z]+\s+News\s*$/i;

// As scripts/_baseline.mts kindOf, so reads with and without `kind` are judged alike
const JC = /Jagdish Chandra|जगदीश चंद्र|Bharat 24|India 24|भारत 24|JC sir|JC Show|Bharat24Ke4Saal|JConModi/i;
const FIN = /#FIN\s*I?Vi?e?d?e?o/i;
const HINDI = /[ऀ-ॿ]/;
const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** "news" or why the post is not a news headline ("jc" | "no-fin" | "english" | "short") */
export function xvReadKind(r: Pick<XvTrainRead, "headline" | "caption" | "kind">): string {
  if (r.kind) return r.kind;
  const caption = r.caption ?? "";
  if (JC.test(caption) || JC.test(r.headline)) return "jc";
  if (caption.trim() && !FIN.test(caption)) return "no-fin";
  if (!HINDI.test(r.headline)) return "english";
  if (wordCount(r.headline) < 5) return "short";
  return "news";
}

export type XvHeadlineDrop = "tooShort" | "promo" | "tooLong" | "newsTail";

/** Why a desk headline (already cut by the desk rule) is no example, in the build's order, or null when it is fine */
export function xvHeadlineDrop(headline: string): XvHeadlineDrop | null {
  if (wordCount(headline) < 5 || !HINDI.test(headline)) return "tooShort";
  if (XV_PROMO.test(headline)) return "promo";
  if ([...headline].length > XV_MAX_TRAIN_HEADLINE) return "tooLong";
  if (XV_NEWS_TAIL.test(headline)) return "newsTail";
  return null;
}

const OUTSIDE = /^(India|Delhi|Bihar|Haryana|Punjab|Gujarat|Uttar Pradesh|Madhya Pradesh|Maharashtra)$/i;

export interface XvTarget {
  /** The headline before the first separator (production adds the ending itself) */
  headline: string;
  /** The tag the district or state came from, else the first tag; "News" left out ("Jaipur", "India", "") */
  ending: string;
  /** The Rajasthan district a tag (else a leading "#Place:") names, else "" */
  district: string;
  /** "Rajasthan" for a district, the state for an outside tag, else "" */
  state: string;
  /** Every tag after the headline, as the desk wrote it */
  tags: string[];
}

/** The desk's title as the answer's headline, district and state (src/headline/desk.ts splits it) */
export function xvTarget(full: string, places: readonly XvTrainPlace[]): XvTarget {
  const { headline, tags, leadingPlace } = xvSplitDeskTitle(full);
  const names = tags.map((t) => t.replace(/\bNews\b/gi, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  // The directory's matcher, then the canonical tag as the model's district is normalised (src/headline/district.ts,
  // exact only: "Sawai Madhopur" -> SawaiMadhopur, "Kotputli" -> KotputliBehror), so both sides use the same names
  const placeOf = (name: string) => (name ? (places.find((p) => p.terms.test(name))?.tag ?? xvCanonicalDistrict(name, places, false)?.tag ?? "") : "");
  // The first tag naming a district wins ("Jodhpur Visit | Congress Politics"), then a leading "#Jaipur:"
  const placed = names.find((n) => placeOf(n));
  const district = placeOf(placed ?? "") || placeOf(leadingPlace);
  if (district) return { headline, ending: placed ?? leadingPlace, district, state: "Rajasthan", tags };
  const outside = names.find((n) => OUTSIDE.test(n));
  return { headline, ending: outside ?? names[0] ?? "", district: "", state: outside ?? "", tags };
}

export type XvSplit = "train" | "val" | "test";

/** Train, val or test, by the read's day only */
export const xvSplitOf = (day: string, testDays: ReadonlySet<string>, valDays: ReadonlySet<string> = new Set()): XvSplit =>
  testDays.has(day) ? "test" : valDays.has(day) ? "val" : "train";

/**
 * Share of the headline's Devanagari scoring words found in what the model is sent (the baseline's word rule), or null
 * when it has fewer than XV_MIN_GROUNDING_WORDS of them (not judged)
 */
export function xvGrounding(headline: string, input: readonly string[]): number | null {
  const deva = xvScoreWords(headline).filter((w) => HINDI.test(w));
  if (deva.length < XV_MIN_GROUNDING_WORDS) return null;
  // The words are already scoring words: joined, xvWordCover reads exactly them back
  return xvWordCover(deva.join(" "), input.join("\n"));
}

/** The anchor's words as production would send them: only when fewer than 2 bar lines are left */
export function xvSpeechFor(keptLines: number, read: Pick<XvTrainRead, "speech" | "speechRead">): { speech: string; missing: boolean } {
  if (keptLines >= XV_MIN_BAR_LINES) return { speech: "", missing: false };
  return { speech: read.speech ?? "", missing: read.speechRead === false };
}

/** What the model answered for the same prompt (--distill), kept for the parts training should not change */
export interface XvBaseAnswer {
  placeHindi: string;
  district: string;
  state: string;
  topicHashtags: string[];
}
export const XV_NO_BASE: XvBaseAnswer = { placeHindi: "", district: "", state: "", topicHashtags: [] };

/** The answer the model is trained to give, in the JSON production parses (xvParseModelAnswer) */
export function xvAnswer(t: XvTarget, base: XvBaseAnswer = XV_NO_BASE) {
  return {
    place_hindi: base.placeHindi,
    district_english: t.district || base.district,
    state_english: t.state || base.state || "Rajasthan",
    headline: t.headline,
    topic_hashtags: base.topicHashtags,
  };
}

/** One example before the answer is filled in (the CLI may ask the base model for place and topics first) */
export interface XvPair {
  read: XvTrainRead;
  split: XvSplit;
  prompt: string;
  target: XvTarget;
  keptLines: number;
  usedSpeech: boolean;
}

/** sha1 hex: a prompt's key in the distill cache, and an example's fingerprint */
export const xvSha1 = (text: string): string => createHash("sha1").update(text, "utf8").digest("hex");

/** One line of train/val/test.jsonl; fingerprint = sha1(prompt + "\n" + answer JSON), so a changed prompt or answer is new */
export function xvExampleRow(p: XvPair, base: XvBaseAnswer = XV_NO_BASE) {
  const answer = JSON.stringify(xvAnswer(p.target, base));
  return {
    id: p.read.id,
    day: p.read.day,
    source: p.read.source,
    split: p.split,
    deskDistrict: p.target.district,
    usedSpeech: p.usedSpeech,
    keptLines: p.keptLines,
    fingerprint: xvSha1(`${p.prompt}\n${answer}`),
    messages: [
      { role: "user", content: p.prompt },
      { role: "assistant", content: answer },
    ],
  };
}

export interface XvBuildReport {
  reads: number;
  /** Reads left out for their kind, per kind */
  droppedKinds: Record<string, number>;
  tooShort: number;
  promo: number;
  tooLong: number;
  newsTail: number;
  nothingRead: number;
  ungrounded: number;
  duplicates: number;
  speechMissing: number;
  usedSpeech: number;
  train: number;
  val: number;
  test: number;
  /** Examples per day and split */
  days: Record<string, Record<XvSplit, number>>;
  /** Examples per source and split */
  sources: Record<string, Record<XvSplit, number>>;
}

/** The reads as examples: filtered, one per story, the production prompt, split by day */
export function xvBuildPairs(
  reads: readonly XvTrainRead[],
  opts: { testDays: ReadonlySet<string>; valDays?: ReadonlySet<string>; places: readonly XvTrainPlace[] },
): { pairs: XvPair[]; report: XvBuildReport } {
  const valDays = opts.valDays ?? new Set<string>();
  const both = [...valDays].filter((d) => opts.testDays.has(d));
  if (both.length) throw new Error(`a day cannot be both val and test: ${both.join(", ")}`);
  // The day's programme from every read of that day, kept or not (production sees all of the day's clips)
  const byDay = new Map<string, XvTrainRead[]>();
  for (const r of reads) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const programmes = new Map<string, XvProgramme>([...byDay].map(([day, rs]) => [day, xvDayProgramme(rs.map((r) => ({ clipId: r.id, lines: r.barLines })))]));

  const report: XvBuildReport = {
    reads: reads.length,
    droppedKinds: {},
    tooShort: 0,
    promo: 0,
    tooLong: 0,
    newsTail: 0,
    nothingRead: 0,
    ungrounded: 0,
    duplicates: 0,
    speechMissing: 0,
    usedSpeech: 0,
    train: 0,
    val: 0,
    test: 0,
    days: {},
    sources: {},
  };
  const seen = new Set<string>();
  const pairs: XvPair[] = [];
  for (const r of reads) {
    const kind = xvReadKind(r);
    if (kind !== "news") {
      report.droppedKinds[kind] = (report.droppedKinds[kind] ?? 0) + 1;
      continue;
    }
    const target = xvTarget(r.headline, opts.places);
    const drop = xvHeadlineDrop(target.headline);
    if (drop) {
      report[drop]++;
      continue;
    }
    const lines = xvCleanLines(r.barLines, programmes.get(r.day)!);
    const { speech, missing } = xvSpeechFor(lines.kept.length, r);
    if (!lines.kept.length && !r.otherText.length && !speech.trim()) {
      report.nothingRead++;
      continue;
    }
    const grounded = xvGrounding(target.headline, [...lines.kept, ...r.otherText, speech]);
    if (grounded !== null && grounded < XV_MIN_GROUNDED) {
      report.ungrounded++;
      continue;
    }
    // Only a read that becomes an example claims its story: a dropped copy must not shut out a later good one
    const key = xvLineKey(target.headline);
    if (seen.has(key)) {
      report.duplicates++;
      continue;
    }
    seen.add(key);
    if (missing) report.speechMissing++;
    const usedSpeech = !!speech.trim();
    if (usedSpeech) report.usedSpeech++;
    const split = xvSplitOf(r.day, opts.testDays, valDays);
    pairs.push({ read: r, split, prompt: xvHeadlinePrompt(lines.kept, r.otherText, speech), target, keptLines: lines.kept.length, usedSpeech });
    report[split]++;
    (report.days[r.day] ??= { train: 0, val: 0, test: 0 })[split]++;
    (report.sources[r.source] ??= { train: 0, val: 0, test: 0 })[split]++;
  }
  return { pairs, report };
}

/** A previous build's row as a distill-cache entry: its prompt is what the base model was asked, its answer what it said */
export function xvSeedFromRow(row: { messages?: { role: string; content: string }[] }): { key: string; base: XvBaseAnswer } | null {
  const prompt = row.messages?.find((m) => m.role === "user")?.content;
  const answer = row.messages?.find((m) => m.role === "assistant")?.content;
  if (!prompt || !answer) return null;
  let a: Record<string, unknown>;
  try {
    a = JSON.parse(answer) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const tags = Array.isArray(a.topic_hashtags) ? a.topic_hashtags.filter((t): t is string => typeof t === "string") : [];
  const base = { placeHindi: str(a.place_hindi), district: str(a.district_english), state: str(a.state_english), topicHashtags: tags };
  // A build without --distill left these empty: nothing the base model said, so nothing to keep
  if (!base.placeHindi && !base.topicHashtags.length) return null;
  return { key: xvSha1(prompt), base };
}

/** The ids of rows whose fingerprint the parent dataset did not have (all of them without a parent) */
export const xvNewVsParent = (rows: readonly { id: string; fingerprint: string }[], parent: readonly { fingerprint: string }[] | null): string[] => {
  const had = new Set((parent ?? []).map((r) => r.fingerprint));
  return rows.filter((r) => !had.has(r.fingerprint)).map((r) => r.id);
};

/** "d007-20261129-153012": the dataset's number and its local build time */
export function xvDatasetName(n: number, at: Date): { id: string; dir: string } {
  const p = (v: number) => String(v).padStart(2, "0");
  const id = `d${String(n).padStart(3, "0")}`;
  return { id, dir: `${id}-${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}` };
}

/**
 * Prompt sizes: characters, and an approximate token count. Qwen3's tokenizer, measured on 289 August prompts (28 Nov
 * 2026): 1.1 tokens per Devanagari character, 0.35 per other character (within 2.5 % of the exact count). Production
 * prompts run ~3,000 tokens; train_lora.py counts them exactly and leaves out any above its --max-len.
 */
export function xvPromptStats(prompts: readonly string[]) {
  if (!prompts.length) return { prompts: 0, maxChars: 0, medianChars: 0, maxTokensApprox: 0, medianTokensApprox: 0 };
  const tokens = (p: string) => {
    const deva = (p.match(/[ऀ-ॿ]/g) ?? []).length;
    return Math.round(deva * 1.1 + (p.length - deva) * 0.35);
  };
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
  };
  const chars = prompts.map((p) => p.length);
  const toks = prompts.map(tokens);
  return { prompts: prompts.length, maxChars: Math.max(...chars), medianChars: median(chars), maxTokensApprox: Math.max(...toks), medianTokensApprox: median(toks) };
}
