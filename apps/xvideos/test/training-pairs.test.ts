// Training step 2's pure rules (training/pairs.ts): which reads become examples, the answer, the speech rule, the
// split by day and the dataset bookkeeping (fingerprints, the distill-cache seed, rows new against the parent). No
// files, no model.

import { describe, expect, it } from "vitest";
import {
  xvAnswer,
  xvBuildPairs,
  xvDatasetName,
  xvExampleRow,
  xvGrounding,
  xvNewVsParent,
  xvPromptStats,
  xvReadKind,
  xvSeedFromRow,
  xvSha1,
  xvSpeechFor,
  xvSplitOf,
  xvTarget,
  type XvTrainPlace,
  type XvTrainRead,
} from "../training/pairs";
import { xvWordCover } from "../src/headline/desk";

const places: XvTrainPlace[] = [
  { tag: "Jaipur", terms: { test: (t) => /Jaipur|जयपुर/i.test(t) } },
  { tag: "Kota", terms: { test: (t) => /Kota|कोटा/i.test(t) } },
  { tag: "Jodhpur", terms: { test: (t) => /Jodhpur|जोधपुर/i.test(t) } },
];
const TEST_DAYS = new Set(["2026-11-21", "2026-11-27", "2026-11-28"]);
const VAL_DAYS = new Set(["2026-08-30", "2026-08-31"]);
const NEWS = "मानसरोवर थाना इलाके की घटना, उधार दिए रुपये मांगे तो भेज दिए नकली नोट";

let n = 0;
const read = (over: Partial<XvTrainRead> = {}): XvTrainRead => ({
  id: `r${++n}`,
  source: "xpost",
  day: "2026-08-05",
  headline: `${NEWS} ${n} | Jaipur News`,
  barLines: ["मानसरोवर थाना इलाके की घटना", "उधार दिए रुपये मांगे तो भेज दिए नकली नोट"],
  otherText: [],
  speech: "",
  ...over,
});

describe("xvReadKind", () => {
  it("trusts the kind the capture set", () => {
    expect(xvReadKind({ headline: NEWS, kind: "jc" })).toBe("jc");
    expect(xvReadKind({ headline: "short", kind: "news" })).toBe("news");
  });
  it("works it out without one, as the baseline did", () => {
    expect(xvReadKind({ headline: NEWS, caption: `${NEWS} #FINVideo Jagdish Chandra` })).toBe("jc");
    expect(xvReadKind({ headline: `JC Show: ${NEWS}` })).toBe("jc");
    expect(xvReadKind({ headline: NEWS, caption: `${NEWS} #FirstIndiaNews` })).toBe("no-fin");
    expect(xvReadKind({ headline: "Gas tanker leakage in Jaipur today", caption: "x #FINVideo" })).toBe("english");
    expect(xvReadKind({ headline: "जयपुर में जाम", caption: "x #FINVideo" })).toBe("short");
    expect(xvReadKind({ headline: NEWS, caption: `${NEWS} #FINVideo` })).toBe("news");
  });
  it("does not ask share clips (no caption) for #FINVideo", () => {
    expect(xvReadKind({ headline: NEWS })).toBe("news");
    expect(xvReadKind({ headline: NEWS, caption: "" })).toBe("news");
  });
});

describe("xvTarget", () => {
  it("splits the tags off and reads the district from them", () => {
    expect(xvTarget(`${NEWS} | Jaipur News`, places)).toEqual({ headline: NEWS, ending: "Jaipur", district: "Jaipur", state: "Rajasthan", tags: ["Jaipur News"] });
    expect(xvTarget(`${NEWS} । Kota News`, places)).toMatchObject({ headline: NEWS, district: "Kota" });
  });
  it("splits on a | or a danda, with or without spaces (235 of 256 desk dandas have none before them)", () => {
    const head = "मुख्यमंत्री भजनलाल शर्मा से प्रतिनिधिमंडल की मुलाकात";
    expect(xvTarget(`${head}| Rajasthan News`, places)).toEqual({ headline: head, ending: "Rajasthan", district: "", state: "", tags: ["Rajasthan News"] });
    expect(xvTarget(`${head}|Jaipur News`, places)).toMatchObject({ headline: head, district: "Jaipur" });
    expect(xvTarget(`${head}। Kota News`, places)).toMatchObject({ headline: head, district: "Kota", tags: ["Kota News"] });
  });
  it("takes the first tag that names a district, after topic tags too", () => {
    expect(xvTarget(`${NEWS} । Jodhpur Visit | Congress Politics`, places)).toMatchObject({ headline: NEWS, district: "Jodhpur", ending: "Jodhpur Visit" });
    expect(xvTarget(`${NEWS} | Exclusive | Kota News`, places)).toMatchObject({ district: "Kota", ending: "Kota", state: "Rajasthan" });
  });
  it("falls back to a leading #Place:", () => {
    expect(xvTarget(`#Jaipur: ${NEWS} | Rajasthan Government #FINVideo`, places)).toMatchObject({ headline: NEWS, district: "Jaipur", state: "Rajasthan", tags: ["Rajasthan Government"] });
  });
  it("keeps an outside state and no district", () => {
    expect(xvTarget(`${NEWS} | Delhi News`, places)).toEqual({ headline: NEWS, ending: "Delhi", district: "", state: "Delhi", tags: ["Delhi News"] });
  });
  it("leaves district and state empty without a tag", () => {
    expect(xvTarget(`${NEWS} |`, places)).toEqual({ headline: NEWS, ending: "", district: "", state: "", tags: [] });
    expect(xvTarget(NEWS, places)).toEqual({ headline: NEWS, ending: "", district: "", state: "", tags: [] });
  });
});

describe("xvSplitOf and xvSpeechFor", () => {
  it("splits by day only", () => {
    expect(xvSplitOf("2026-11-27", TEST_DAYS)).toBe("test");
    expect(xvSplitOf("2026-08-01", TEST_DAYS)).toBe("train");
    expect(xvSplitOf("2026-08-30", TEST_DAYS, VAL_DAYS)).toBe("val");
  });
  it("uses speech only when fewer than 2 bar lines are left", () => {
    expect(xvSpeechFor(2, { speech: "एंकर", speechRead: true })).toEqual({ speech: "", missing: false });
    expect(xvSpeechFor(1, { speech: "एंकर", speechRead: true })).toEqual({ speech: "एंकर", missing: false });
    expect(xvSpeechFor(0, { speech: "", speechRead: false })).toEqual({ speech: "", missing: true });
    expect(xvSpeechFor(0, { speech: "एंकर" })).toEqual({ speech: "एंकर", missing: false });
  });
});

describe("xvAnswer", () => {
  it("takes the headline and district from the desk, the rest from the base model", () => {
    const t = xvTarget(`${NEWS} | Jaipur News`, places);
    expect(xvAnswer(t)).toEqual({ place_hindi: "", district_english: "Jaipur", state_english: "Rajasthan", headline: NEWS, topic_hashtags: [] });
    const base = { placeHindi: "मानसरोवर", district: "Tonk", state: "Rajasthan", topicHashtags: ["#JaipurPolice"] };
    expect(xvAnswer(t, base)).toMatchObject({ place_hindi: "मानसरोवर", district_english: "Jaipur", topic_hashtags: ["#JaipurPolice"] });
    expect(xvAnswer(xvTarget(NEWS, places), base)).toMatchObject({ district_english: "Tonk", state_english: "Rajasthan" });
  });
});

describe("xvBuildPairs", () => {
  it("drops all but news, counts each kind, and splits by day not source", () => {
    const reads = [
      read({ kind: "news" }), // August X post -> train
      read({ kind: "jc" }),
      read({ kind: "english" }),
      read({ kind: "english" }),
      read({ kind: "news", day: "2026-11-27" }), // X post on a test day -> test
      read({ source: "share", day: "2026-11-27" }), // share clip on a test day -> test
      read({ source: "share", day: "2026-11-24" }), // share clip on another day -> train
      read({ day: "2026-08-31" }), // val day -> val
    ];
    const { pairs, report } = xvBuildPairs(reads, { testDays: TEST_DAYS, valDays: VAL_DAYS, places });
    expect(report.droppedKinds).toEqual({ jc: 1, english: 2 });
    expect(pairs.map((p) => [p.read.source, p.split])).toEqual([
      ["xpost", "train"],
      ["xpost", "test"],
      ["share", "test"],
      ["share", "train"],
      ["xpost", "val"],
    ]);
    expect(report).toMatchObject({ reads: 8, train: 2, val: 1, test: 2 });
    expect(report.sources).toEqual({ xpost: { train: 1, val: 1, test: 1 }, share: { train: 1, val: 0, test: 1 } });
    expect(report.days["2026-11-27"]).toEqual({ train: 0, val: 0, test: 2 });
  });

  it("refuses a day that is both val and test", () => {
    expect(() => xvBuildPairs([], { testDays: TEST_DAYS, valDays: new Set(["2026-11-27"]), places })).toThrow(/both val and test: 2026-11-27/);
  });

  it("keeps one example per story, drops too-short and empty reads", () => {
    const reads = [
      read({ headline: `${NEWS} | Jaipur News` }),
      read({ headline: `${NEWS}। Kota News`, day: "2026-11-27" }), // same story, other ending (danda glued)
      read({ headline: "जयपुर में जाम | Jaipur News", kind: "news" }), // 3 words
      read({ barLines: [], otherText: [], speech: "", speechRead: true }),
    ];
    const { pairs, report } = xvBuildPairs(reads, { testDays: TEST_DAYS, places });
    expect(pairs).toHaveLength(1);
    expect(report).toMatchObject({ duplicates: 1, tooShort: 1, nothingRead: 1 });
  });

  it("drops the channel's promos, headlines past 150 letters and ones the screen does not support", () => {
    const long = `${NEWS}, ${"और भी बहुत कुछ हुआ ".repeat(8)}`.trim();
    const reads = [
      read({ headline: "देखिए राजस्थान की बड़ी खबरें सबसे पहले | Jaipur News" }),
      read({ headline: "First India पर देखिए आज की पांच बड़ी खबरें | Jaipur News" }),
      read({ headline: `${long} | Jaipur News` }),
      read({ headline: "कोटा में छात्र ने कोचिंग संस्थान की छत से लगाई छलांग | Kota News" }), // nothing of it on the bar
      read({ headline: `${NEWS}  Jaipur News` }), // the desk left the separator out
      read({ headline: `Breaking News: ${NEWS} | Jaipur News` }), // a topic prefix, kept
    ];
    const { pairs, report } = xvBuildPairs(reads, { testDays: TEST_DAYS, places });
    expect([...long].length).toBeGreaterThan(150);
    expect(report).toMatchObject({ promo: 2, tooLong: 1, ungrounded: 1, newsTail: 1 });
    expect(pairs.map((p) => p.read.id)).toEqual([reads[5]!.id]);
  });

  it("measures grounding on what is sent: kept lines, other text and the speech used", () => {
    expect(xvGrounding("कोटा में छात्र ने लगाई छलांग", ["कोटा में छात्र ने लगाई छलांग"])).toBe(1);
    expect(xvGrounding("कोटा में छात्र ने लगाई छलांग", ["जयपुर में बारिश"])).toBe(0);
    // English names the desk writes never match the Devanagari screen: only the Devanagari words are scored
    const english = "Bhajanlal Sharma Amit Shah Meeting Parliament House Delhi Visit: संसद भवन में गृह मंत्री से मिले मुख्यमंत्री";
    expect(xvWordCover(english, "संसद भवन में गृह मंत्री")).toBeLessThan(0.3);
    expect(xvGrounding(english, ["संसद भवन में गृह मंत्री"])).toBe(0.67);
    // Fewer than 3 Devanagari scoring words: not judged, so never dropped as ungrounded
    expect(xvGrounding("CM Bhajanlal Sharma Amit Shah Meeting: दिल्ली में मुलाकात", ["कुछ और"])).toBeNull();
    const fewHindi = read({ headline: "Jaipur Rising Summit 2026: CM Bhajanlal Sharma का संबोधन | Jaipur News", otherText: [] });
    expect(xvBuildPairs([fewHindi], { testDays: TEST_DAYS, places }).report).toMatchObject({ ungrounded: 0, tooShort: 0, train: 1 });
    // Speech counts when it was sent: a speech-only clip whose headline the anchor read is grounded
    const spoken = read({ headline: "कोटा में छात्र ने कोचिंग की छत से लगाई छलांग | Kota News", barLines: [], speech: "कोटा में एक छात्र ने कोचिंग की छत से छलांग लगाई", speechRead: true });
    expect(xvBuildPairs([spoken], { testDays: TEST_DAYS, places }).report).toMatchObject({ ungrounded: 0, train: 1 });
  });

  it("does not let an empty copy of a story keep out a later copy with text", () => {
    const headline = `${NEWS} खाली | Jaipur News`;
    const reads = [read({ headline, barLines: [], otherText: [], speech: "", speechRead: true }), read({ headline })];
    const { pairs, report } = xvBuildPairs(reads, { testDays: TEST_DAYS, places });
    expect(pairs.map((p) => p.read.id)).toEqual([reads[1]!.id]);
    expect(report).toMatchObject({ nothingRead: 1, duplicates: 0 });
  });

  it("puts the anchor's words in the prompt only when fewer than 2 bar lines are left", () => {
    const reads = [
      read({ speech: "एंकर बोले कुछ", speechRead: true }), // 2 bar lines: speech not used
      read({ barLines: ["मानसरोवर थाना इलाके की घटना"], otherText: ["उधार दिए रुपये मांगे तो भेज दिए नकली नोट"], speech: "एंकर बोले कुछ", speechRead: true }),
      read({ barLines: ["मानसरोवर थाना इलाके की घटना"], otherText: ["उधार दिए रुपये मांगे तो भेज दिए नकली नोट"], speech: "", speechRead: false }),
    ];
    const { pairs, report } = xvBuildPairs(reads, { testDays: TEST_DAYS, places });
    expect(pairs.map((p) => p.usedSpeech)).toEqual([false, true, false]);
    expect(pairs[0]!.prompt).not.toContain("एंकर बोले कुछ");
    expect(pairs[1]!.prompt).toContain("एंकर बोले कुछ");
    expect(pairs[2]!.prompt).toContain("(नहीं है)");
    expect(report).toMatchObject({ usedSpeech: 1, speechMissing: 1 });
  });
});

describe("dataset rows and bookkeeping", () => {
  const pair = () => xvBuildPairs([read({ day: "2026-08-30" })], { testDays: TEST_DAYS, valDays: VAL_DAYS, places }).pairs[0]!;

  it("writes each line with its split, desk district and a fingerprint of prompt and answer", () => {
    const p = pair();
    const row = xvExampleRow(p);
    expect(row).toMatchObject({ id: p.read.id, day: "2026-08-30", source: "xpost", split: "val", deskDistrict: "Jaipur", usedSpeech: false, keptLines: 2 });
    expect(row.messages[0]).toEqual({ role: "user", content: p.prompt });
    expect(row.fingerprint).toBe(xvSha1(`${p.prompt}\n${row.messages[1]!.content}`));
    expect(row.fingerprint).toMatch(/^[0-9a-f]{40}$/);
    // Another answer is another example
    expect(xvExampleRow(p, { placeHindi: "मानसरोवर", district: "", state: "", topicHashtags: [] }).fingerprint).not.toBe(row.fingerprint);
  });

  it("seeds the distill cache from a distilled row, keyed by its prompt, and skips undistilled ones", () => {
    const answer = { place_hindi: "मानसरोवर", district_english: "Jaipur", state_english: "Rajasthan", headline: NEWS, topic_hashtags: ["#JaipurPolice"] };
    const row = { messages: [{ role: "user", content: "PROMPT" }, { role: "assistant", content: JSON.stringify(answer) }] };
    expect(xvSeedFromRow(row)).toEqual({ key: xvSha1("PROMPT"), base: { placeHindi: "मानसरोवर", district: "Jaipur", state: "Rajasthan", topicHashtags: ["#JaipurPolice"] } });
    const empty = { messages: [row.messages[0]!, { role: "assistant", content: JSON.stringify({ ...answer, place_hindi: "", topic_hashtags: [] }) }] };
    expect(xvSeedFromRow(empty)).toBeNull();
    expect(xvSeedFromRow({ messages: [row.messages[0]!, { role: "assistant", content: "not json" }] })).toBeNull();
    expect(xvSeedFromRow({})).toBeNull();
  });

  it("lists the rows whose fingerprint the parent did not have", () => {
    const rows = [
      { id: "a", fingerprint: "1" },
      { id: "b", fingerprint: "2" },
    ];
    expect(xvNewVsParent(rows, [{ fingerprint: "1" }])).toEqual(["b"]);
    expect(xvNewVsParent(rows, null)).toEqual(["a", "b"]);
  });

  it("names a dataset by its number and local build time", () => {
    expect(xvDatasetName(7, new Date(2026, 10, 29, 9, 5, 3))).toEqual({ id: "d007", dir: "d007-20261129-090503" });
  });
});

describe("xvPromptStats", () => {
  it("reports max and median characters and an approximate token count", () => {
    const s = xvPromptStats(["abcd", "abcdefgh", "कखगघङ"]);
    expect(s).toMatchObject({ prompts: 3, maxChars: 8, medianChars: 5 });
    // Devanagari 1.1 a letter (5.5 -> 6), other 0.35 (8 -> 3, 4 -> 1)
    expect(s).toMatchObject({ maxTokensApprox: 6, medianTokensApprox: 3 });
    expect(xvPromptStats([]).prompts).toBe(0);
  });
});
