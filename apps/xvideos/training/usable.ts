// The usable-data report, the pure part (report-usable.ts is the CLI around it): how many of the downloader's X posts
// can become examples, by month and topic, and which days are complete enough to hold a clean final test.
//
// The funnel, in order (each step counted):
//   posts           every dataset.jsonl row of every folder
//   unique          one per post id (a post in two folders is kept from the first folder given)
//   hindi           the desk's headline (src/headline/desk.ts: before the first "|" or "।") has Devanagari
//   news            the build's rules (pairs.ts): xvReadKind ("jc" / "no-fin" / "english" / "short"), then
//                   xvHeadlineDrop ("tooShort" / "promo" / "tooLong" / "newsTail")
//   usable          one per story: the same desk headline (xvLineKey: spaces, nukta, anusvara, chandrabindu ignored)
//                   kept once, the earliest post
// Topics: training/topics.ts on the whole title. Months and days: posted_ist (already IST).
//
// A day is complete when its posts (any kind: what the desk posted, not what survives the funnel) start by 10:00, run
// past 20:00 and never pause longer than 4 hours (posts before 06:00 are the night before's run and left out of this): a day the downloader caught only in part would make a skewed test.
// Candidate days for the final test: complete and not excluded (days already used for training, val or test).

import { xvDeskHeadline } from "../src/headline/desk";
import { xvLineKey } from "../src/headline/lines";
import { xvHeadlineDrop, xvReadKind } from "./pairs";
import { XV_TOPICS, xvTopicOf, type XvTopic } from "./topics";

/** One dataset.jsonl row (the fields the report reads) and the folder it came from */
export interface XvPostRow {
  post_id: string;
  posted_ist: string;
  title: string;
  caption?: string;
  folder: string;
}

export interface XvCompleteRule {
  /** Posts before this time ("HH:MM") are the night before's run: counted, but not for coverage */
  dayStart: string;
  /** The day's first post at or before this time ("HH:MM") */
  firstBy: string;
  /** The day's last post at or after this time */
  lastFrom: string;
  /** No gap between two posts longer than this */
  maxGapH: number;
}
export const XV_COMPLETE_DAY: XvCompleteRule = { dayStart: "06:00", firstBy: "10:00", lastFrom: "20:00", maxGapH: 4 };
/** Days already used: the November test days; every August day is train or val */
export const XV_USED_DAYS = ["2026-11-21", "2026-11-27", "2026-11-28"];
export const XV_USED_MONTHS = ["2026-08"];
/** The final test's size, in usable videos */
export const XV_TEST_SIZE = { min: 150, max: 200 };

export interface XvDayInfo {
  day: string;
  posts: number;
  usable: number;
  first: string;
  last: string;
  maxGapH: number;
  complete: boolean;
  excluded: boolean;
}

export interface XvUsableReport {
  folders: { folder: string; posts: number; newPosts: number }[];
  posts: number;
  unique: number;
  hindi: number;
  news: number;
  usable: number;
  dropped: { duplicatePostIds: number; noHindiHeadline: number; kinds: Record<string, number>; duplicateHeadlines: number };
  byMonth: Record<string, number>;
  byTopic: Record<XvTopic, number>;
  byMonthTopic: Record<string, Record<XvTopic, number>>;
  days: XvDayInfo[];
  candidateDays: { day: string; usable: number; posts: number }[];
  /** Candidate days that reach the test size: the fullest first, listed by date */
  suggestedTest: { days: string[]; usable: number; enough: boolean };
}

const minutes = (hhmm: string) => {
  const [h = "0", m = "0"] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
};
const timeOf = (postedIst: string) => postedIst.slice(11, 16);
const dayOf = (postedIst: string) => postedIst.slice(0, 10);

/** Whether a day's post times (HH:MM) cover the day, and its longest pause in hours */
export function xvDayCoverage(times: readonly string[], rule: XvCompleteRule = XV_COMPLETE_DAY): { first: string; last: string; maxGapH: number; complete: boolean } {
  const sorted = [...times].filter((t) => minutes(t) >= minutes(rule.dayStart)).sort();
  if (!sorted.length) return { first: "", last: "", maxGapH: 24, complete: false };
  let gap = 0;
  for (let i = 1; i < sorted.length; i++) gap = Math.max(gap, minutes(sorted[i]!) - minutes(sorted[i - 1]!));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const maxGapH = Math.round((gap / 60) * 10) / 10;
  return { first, last, maxGapH, complete: minutes(first) <= minutes(rule.firstBy) && minutes(last) >= minutes(rule.lastFrom) && gap <= rule.maxGapH * 60 };
}

const emptyTopics = (): Record<XvTopic, number> => Object.fromEntries(XV_TOPICS.map((t) => [t, 0])) as Record<XvTopic, number>;

export function xvUsableReport(
  rows: readonly XvPostRow[],
  opts: { usedDays?: readonly string[]; usedMonths?: readonly string[]; complete?: XvCompleteRule; testSize?: { min: number; max: number } } = {},
): XvUsableReport {
  const usedDays = new Set(opts.usedDays ?? XV_USED_DAYS);
  const usedMonths = new Set(opts.usedMonths ?? XV_USED_MONTHS);
  const size = opts.testSize ?? XV_TEST_SIZE;
  const excluded = (day: string) => usedDays.has(day) || usedMonths.has(day.slice(0, 7));

  const folders: XvUsableReport["folders"] = [];
  const byId = new Map<string, XvPostRow>();
  for (const r of rows) {
    let f = folders.find((x) => x.folder === r.folder);
    if (!f) folders.push((f = { folder: r.folder, posts: 0, newPosts: 0 }));
    f.posts++;
    if (byId.has(r.post_id)) continue;
    byId.set(r.post_id, r);
    f.newPosts++;
  }
  const unique = [...byId.values()].sort((a, b) => a.posted_ist.localeCompare(b.posted_ist) || a.post_id.localeCompare(b.post_id));

  const kinds: Record<string, number> = {};
  let hindi = 0;
  let news = 0;
  let duplicateHeadlines = 0;
  const seen = new Set<string>();
  const usable: XvPostRow[] = [];
  for (const r of unique) {
    const headline = xvDeskHeadline(r.title);
    if (!/[ऀ-ॿ]/.test(headline)) continue;
    hindi++;
    const kind = xvReadKind({ headline: r.title, caption: r.caption ?? "" });
    const drop = kind === "news" ? xvHeadlineDrop(headline) : kind;
    if (drop) {
      kinds[drop] = (kinds[drop] ?? 0) + 1;
      continue;
    }
    news++;
    const key = xvLineKey(headline);
    if (seen.has(key)) {
      duplicateHeadlines++;
      continue;
    }
    seen.add(key);
    usable.push(r);
  }

  const byMonth: Record<string, number> = {};
  const byTopic = emptyTopics();
  const byMonthTopic: Record<string, Record<XvTopic, number>> = {};
  const usableByDay = new Map<string, number>();
  for (const r of usable) {
    const month = r.posted_ist.slice(0, 7);
    const topic = xvTopicOf(r.title);
    byMonth[month] = (byMonth[month] ?? 0) + 1;
    byTopic[topic]++;
    (byMonthTopic[month] ??= emptyTopics())[topic]++;
    usableByDay.set(dayOf(r.posted_ist), (usableByDay.get(dayOf(r.posted_ist)) ?? 0) + 1);
  }

  const timesByDay = new Map<string, string[]>();
  for (const r of unique) timesByDay.set(dayOf(r.posted_ist), [...(timesByDay.get(dayOf(r.posted_ist)) ?? []), timeOf(r.posted_ist)]);
  const days: XvDayInfo[] = [...timesByDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, times]) => ({ day, posts: times.length, usable: usableByDay.get(day) ?? 0, ...xvDayCoverage(times, opts.complete), excluded: excluded(day) }));
  const candidateDays = days.filter((d) => d.complete && !d.excluded && d.usable > 0).map((d) => ({ day: d.day, usable: d.usable, posts: d.posts }));

  // The fullest candidate days first, each only while it keeps the test under its maximum
  let total = 0;
  const picked: string[] = [];
  for (const d of [...candidateDays].sort((a, b) => b.usable - a.usable || a.day.localeCompare(b.day))) {
    if (total >= size.min) break;
    if (total + d.usable > size.max) continue;
    picked.push(d.day);
    total += d.usable;
  }

  return {
    folders,
    posts: rows.length,
    unique: unique.length,
    hindi,
    news,
    usable: usable.length,
    dropped: { duplicatePostIds: rows.length - unique.length, noHindiHeadline: unique.length - hindi, kinds, duplicateHeadlines },
    byMonth,
    byTopic,
    byMonthTopic,
    days,
    candidateDays,
    suggestedTest: { days: picked.sort(), usable: total, enough: total >= size.min },
  };
}
