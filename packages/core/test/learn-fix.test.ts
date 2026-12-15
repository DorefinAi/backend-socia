// The learning fix (25 Nov 2026), rule by rule, on the cases the audit found: @jpr_rural learned Air India and
// Hyderabad, @JaipurDiscom1 Mumbai and IndiGo, @NitinNabin Delhi and Punjab, @forest (a stub of @ForestRajasthan)
// Tonk; @hbh and @nwr were offered on almost every story and never taken; #RajasthanPanchayatElection2026 learned
// the stories' places; the desk typed #Balotrapolice for @BalotraPolice. Rule 1 (only what the desk typed) is
// packages/db typedHandles; the cleanup is packages/db learn-cleanup.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DESK_LEARNED_AUTO_USES, DESK_LEARNED_POSTED_USES, PlaceBook, PostedLearner, SUGGEST_RETIRE_OFFERS, deskAutoKey, deskHandleRules, deskKeywordAuto, deskKeywordOffered,
  districtKeywordCandidates, handleDistricts, handleIsLocal, handleLookalikeOf, handleStoryNames, handleTypoOf, mergeKeywords, parseHandleRules, parsePlacesData, parseSubjectHandles,
  pickHandlesExplained, placeDistricts, placeOutsideHandle, strictHandlePrefix, suggestionRetired, tagLooksLikeHandle, tagRuleKeywords, withKeywordUses,
  type DeskHandleRow, type LearnStory,
} from "../src";

const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(json("../../../apps/worker/config/rajasthan-places.json")));
const subjects = parseSubjectHandles(json("../../../apps/worker/config/subject-handles.json"));
const rules = parseHandleRules(json("../../../apps/worker/config/district-handles.json"));
const ctx = { book, subjects };
const files = [...(rules.all ?? []), ...(subjects.handles ?? [])];
const learner = new PostedLearner({ book, subjects, fileHandles: files });
const candidates = [...districtKeywordCandidates(), ...(subjects.keywordCandidates ?? [])];
const story = (headline: string, body = "", district: string | null = null, town: string | null = null): LearnStory => ({ headline, body, district, town });
const pick = (headline: string, district: string | null, rows: DeskHandleRow[]) =>
  pickHandlesExplained({ headline, points: [], district, rajasthan: true, leaderPost: false }, rules, { subjects, desk: deskHandleRules(rows) });

describe("rule 2: a learned place never makes a handle tagged on its own", () => {
  const jaipurStories = [1, 2, 3, 4, 5].map((i) => story(`जयपुर में बैठक ${i}`, "", "Jaipur"));
  it("@jpr_rural with a learned Jaipur, on five desk-typed Jaipur stories: offered, never added", () => {
    const r = withKeywordUses({ handle: "jpr_rural", entityName: "jpr_rural", aliases: ["Jaipur", "जयपुर", "जोबनेर"] }, jaipurStories, candidates);
    expect(r.aliases.map((k) => deskKeywordAuto(r, k))).toEqual([false, false, false]);
    expect(r.aliases.map((k) => deskKeywordOffered(r, k))).toEqual([true, true, false]);
    const p = pick("जयपुर में बैठक", "Jaipur", [r]);
    expect(p.handles.map((h) => h.handle)).not.toContain("jpr_rural");
    expect(p.suggestions.map((h) => h.handle)).toContain("jpr_rural");
  });
  it("a place that is part of the handle string is added from the start (@BaranNews ↔ Baran)", () => {
    const r = withKeywordUses({ handle: "BaranNews", entityName: "BaranNews", aliases: ["Baran", "बारां", "Kota"] }, [], candidates);
    expect(r.aliases.map((k) => deskKeywordAuto(r, k))).toEqual([true, true, false]);
  });
  it("a subject's handle never counts the district in its name as its own (@JaipurDiscom1 is not Jaipur)", () => {
    const r = withKeywordUses({ handle: "JaipurDiscom1", entityName: "Jaipur Discom", aliases: ["Jaipur Discom", "Jaipur", "जयपुर"] }, jaipurStories, candidates);
    expect(r.aliases.map((k) => deskKeywordAuto(r, k))).toEqual([true, false, false]);
  });
  it(`a learned subject (not a place) is added from ${DESK_LEARNED_AUTO_USES} desk-typed stories`, () => {
    const subject = (subjects.keywordCandidates ?? []).find((c) => c.latin === "JVVNL")!;
    expect(subject).toBeDefined();
    const row: DeskHandleRow = { handle: "PowerDeskRaj", entityName: "PowerDeskRaj", aliases: ["JVVNL"] };
    const at = (n: number) => withKeywordUses(row, Array.from({ length: n }, (_, i) => story(`JVVNL ने बिजली काटी ${i}`)), candidates);
    expect([1, 2, 3].map((n) => [deskKeywordOffered(at(n), "JVVNL"), deskKeywordAuto(at(n), "JVVNL")])).toEqual([[false, false], [true, false], [true, true]]);
  });
});

describe("an editor's aliases (Settings) work at once; only learned ones wait for desk-typed evidence", () => {
  // @KotaNewsDesk: Kota typed by an editor; रामगंजमंडी typed by an editor; चौमूं learned
  const row: DeskHandleRow = { handle: "KotaNewsDesk", entityName: "KotaNewsDesk", aliases: ["Kota", "रामगंजमंडी", "चौमूं"] };
  const evidence = (posted: LearnStory[], typed: LearnStory[] = []) => ({ stories: typed, suggest: { offered: 0, accepted: 0 }, learned: ["चौमूं"], postedStories: posted });
  const offered = (r: DeskHandleRow) => r.aliases.map((k) => [deskKeywordOffered(r, k), deskKeywordAuto(r, k)]);

  it("with no posts at all: the editor's keywords are offered, the learned one is not used", () => {
    const r = withKeywordUses(row, evidence([]), candidates);
    expect(offered(r)).toEqual([[true, true], [true, false], [false, false]]);
    expect(pick("रामगंजमंडी में बारिश", "Kota", [r]).suggestions.map((h) => h.handle)).toContain("KotaNewsDesk");
    expect(pick("चौमूं में बारिश", "Jaipur", [r]).suggestions.map((h) => h.handle)).not.toContain("KotaNewsDesk");
  });
  it("an editor's keyword is added on its own after 2 posted stories of any kind (as before the fix), a place included", () => {
    const posted = [story("रामगंजमंडी में मेला", "", "Kota"), story("रामगंजमंडी में जाम", "", "Kota")];
    const r = withKeywordUses(row, evidence(posted), candidates);
    expect(offered(r)[1]).toEqual([true, true]);
    expect(pick("रामगंजमंडी में बारिश", "Kota", [r]).handles.map((h) => h.handle)).toContain("KotaNewsDesk");
  });
  it("a learned keyword still needs 2 desk-typed stories, and as a place is never added", () => {
    const typed = [story("चौमूं में मेला", "", "Jaipur"), story("चौमूं में जाम", "", "Jaipur")];
    const r = withKeywordUses(row, evidence(typed, typed), candidates);
    expect(offered(r)[2]).toEqual([true, false]);
  });
  it("without the learned list (stories only), every keyword counts as learned: the strict rule", () => {
    const r = withKeywordUses(row, [], candidates);
    expect(offered(r)).toEqual([[true, true], [false, false], [false, false]]);
  });
});

describe("rule 3: places only from the story's own district and town, only the handle's own", () => {
  it("knows a handle's district from its name or its file code; a person's or a stub's has none", () => {
    expect(handleDistricts("@jpr_rural", book)).toEqual(["Jaipur"]);
    expect(handleDistricts("@JprRuralPolice", book)).toEqual(["Jaipur"]);
    expect(handleDistricts("@BaranPolice", book)).toEqual(["Baran"]);
    for (const h of ["@NitinNabin", "@forest", "@hbh", "@nwr", "@satyatv99", "@laxmanraghav"]) expect(handleDistricts(h, book)).toEqual([]);
  });
  it("@jpr_rural learns its Jaipur town, never Air India, Hyderabad or IndiGo from the body", () => {
    const s = story("जोबनेर में हादसा", "एयर इंडिया की उड़ान हैदराबाद से आई, IndiGo की भी", "Jaipur", "जोबनेर");
    expect(handleStoryNames("@jpr_rural", s, ctx)).toEqual(["Jaipur", "जयपुर", "जोबनेर"]);
  });
  it("@jpr_rural typed on a Jhalawar or Hanumangarh story learns nothing", () => {
    expect(handleStoryNames("@jpr_rural", story("झालावाड़ में हादसा", "", "Jhalawar", "झालावाड़"), ctx)).toEqual([]);
    expect(handleStoryNames("@jpr_rural", story("हनुमानगढ़ में बारिश", "", "Hanumangarh"), ctx)).toEqual([]);
  });
  it("@NitinNabin marked a person (entity_type) never learns a place: not Delhi, Telangana, Punjab or Jaipur", () => {
    for (const [d, t] of [["Delhi", "दिल्ली"], ["Jaipur", "जयपुर"], [null, null]] as const) {
      expect(handleStoryNames("@NitinNabin", story("दिल्ली, तेलंगाना और पंजाब में बैठक", "जयपुर से अमित शाह", d, t), ctx, "person")).toEqual([]);
    }
    for (const type of ["party", "organisation"]) expect(handleStoryNames("@SomeDesk", story("चाकसू में हादसा", "", "Jaipur"), ctx, type)).toEqual([]);
  });
  it("an unknown (local) handle learns only the story's own Rajasthan district and town, never the body's places", () => {
    // The API test's case: @ChaksuNews typed on a Jaipur story whose headline opens with its town
    expect(handleStoryNames("@ChaksuNews", story("चाकसू में हादसा", "", "Jaipur"), ctx)).toEqual(["Jaipur", "जयपुर", "चाकसू"]);
    expect(handleStoryNames("@ChaksuNews", story("हादसा", "दिल्ली, तेलंगाना, हैदराबाद और कोटा की टीम", "Jaipur", "चाकसू"), ctx)).toEqual(["Jaipur", "जयपुर", "चाकसू"]);
    // Unflagged A desk-typed local handle is local by definition: the own district of a Jaipur story, never Delhi or Punjab
    expect(handleStoryNames("@LocalDeskNews", story("जयपुर में बैठक", "दिल्ली और पंजाब के नेता", "Jaipur", "जयपुर"), ctx)).toEqual(["Jaipur", "जयपुर"]);
    // A story outside Rajasthan gives no place; neither does one with no district or town
    expect(handleStoryNames("@ChaksuNews", story("दिल्ली में बैठक", "", "Delhi", "दिल्ली"), ctx)).toEqual([]);
    expect(handleStoryNames("@ChaksuNews", story("तेज बारिश", "कोटा में", null, null), ctx)).toEqual([]);
    // A handle naming a place outside Rajasthan is national: no place
    expect(handleIsLocal("@DelhiUpdates", ctx)).toBe(false);
    expect(handleStoryNames("@DelhiUpdates", story("चाकसू में हादसा", "", "Jaipur"), ctx)).toEqual([]);
  });
  it("a local handle's learned places are stored, offered only from 2 desk-typed posts, and never tag it alone", () => {
    const base: DeskHandleRow = { handle: "ChaksuNews", entityName: "ChaksuNews", aliases: ["Jaipur", "जयपुर", "चाकसू"] };
    const one = withKeywordUses(base, [story("चाकसू में हादसा", "", "Jaipur")], candidates);
    expect(one.aliases.map((k) => deskKeywordOffered(one, k))).toEqual([false, false, false]);
    const two = withKeywordUses(base, [story("चाकसू में हादसा", "", "Jaipur"), story("चाकसू में मेला", "", "Jaipur")], candidates);
    expect(two.aliases.map((k) => [deskKeywordOffered(two, k), deskKeywordAuto(two, k)])).toEqual([[true, false], [true, false], [true, false]]);
  });
  it("@JaipurDiscom1 learns only its own subject's names, never Mumbai, IndiGo, Jodhpur or Tonk", () => {
    const names = handleStoryNames("@JaipurDiscom1", story("मालपुरा में JVVNL की कटौती", "मुंबई की IndiGo उड़ान, जोधपुर", "Tonk", "मालपुरा"), ctx);
    expect(names).toContain("JVVNL");
    for (const n of names) expect(placeDistricts(n, book)).toBeNull();
  });
  it("places outside a handle's own district are told apart from its own", () => {
    expect(placeOutsideHandle("@jpr_rural", "जोबनेर", ctx)).toBe(false);
    expect(placeOutsideHandle("@jpr_rural", "Hyderabad", ctx)).toBe(true);
    expect(placeOutsideHandle("@jpr_rural", "Jhalawar", ctx)).toBe(true);
    expect(placeOutsideHandle("@forest", "Tonk", ctx)).toBe(true);
    expect(placeOutsideHandle("@jpr_rural", "IndiGo", ctx)).toBe(false);
  });
});

describe("rule 4: a learned keyword needs two desk-typed stories before it is even offered", () => {
  it(`counts only the stories it is given (the desk-typed ones), ${DESK_LEARNED_POSTED_USES} needed`, () => {
    const row: DeskHandleRow = { handle: "jpr_rural", entityName: "jpr_rural", aliases: ["चौमूं"] };
    const one = withKeywordUses(row, [story("चौमूं में मेला", "", "Jaipur", "चौमूं")], candidates);
    const two = withKeywordUses(row, [story("चौमूं में मेला", "", "Jaipur", "चौमूं"), story("चौमूं में जाम")], candidates);
    expect(pick("चौमूं में बारिश", "Jaipur", [one]).suggestions.map((h) => h.handle)).not.toContain("jpr_rural");
    expect(pick("चौमूं में बारिश", "Jaipur", [two]).suggestions.map((h) => h.handle)).toContain("jpr_rural");
    expect(deskAutoKey([one])).not.toBe(deskAutoKey([two]));
  });
});

describe("rule 5: a typo or stub of a known handle is not learned; the known one is named instead", () => {
  const directory = ["forestRajasthan", "NWRailways", "khairthalpolice", "Khirthalpolice", "forest", "nwr", "satyatv99_news"];
  it("strict prefix (3 letters or more) and near duplicates, case-insensitive", () => {
    expect(strictHandlePrefix("@forest", "forestRajasthan")).toBe(true);
    expect(strictHandlePrefix("@forestRajasthan", "forest")).toBe(false);
    expect(strictHandlePrefix("@jp", "jpr_rural")).toBe(false);
    expect(handleLookalikeOf("@forest", directory)).toBe("forestRajasthan");
    expect(handleLookalikeOf("@nwr", directory)).toBe("NWRailways");
    expect(handleLookalikeOf("@Khirthalpolice", directory)).toBe("khairthalpolice");
    expect(handleLookalikeOf("@hbh", directory)).toBeNull();
  });
  it("@forest learns nothing (lookalike) and the desk is pointed at @forestRajasthan; the full handle is not a lookalike of its stub", () => {
    expect(learner.handleWithheld("@forest", directory)).toBe("lookalike");
    expect(learner.handleLookalike("@forest", directory)).toBe("forestRajasthan");
    // @forestRajasthan is a subject-file handle: the file decides when it is tagged, so it never learns either
    expect(learner.handleWithheld("@forestRajasthan", directory)).toBe("file_handle");
    expect(learner.handleWithheld("@JhalawarUp", ["JhalawarUpdates"])).toBe("lookalike");
    expect(learner.handleWithheld("@JhalawarUpdates", ["JhalawarUp"])).toBeNull();
  });
  it("still catches @forest, @nwr, @Khirthalpolice and @jaipurpolice against the files and the directory", () => {
    const known = ["forestRajasthan", "NWRailways", "Khirthalpolice", "forest", "nwr", "jaipurpolice"];
    expect(learner.handleLookalike("@forest", known)).toBe("forestRajasthan");
    expect(learner.handleLookalike("@nwr", known)).toBe("NWRailways");
    // khairthalpolice and jaipur_police are district-file handles: one edit away, and without "_"
    expect(learner.handleLookalike("@Khirthalpolice", known)).toBe("khairthalpolice");
    expect(learner.handleLookalike("@jaipurpolice", known)).toBe("jaipur_police");
    expect(handleTypoOf("@avinashgehlot_", ["avinashgehlot"])).toBe("avinashgehlot");
    expect(handleTypoOf("@JaipurDiscom", ["JaipurDiscom1"])).toBe("JaipurDiscom1");
  });
  it("never flags real, different handles that only look alike (@INCRajasthan, @BJP4Rajasthan, @RajGovOfficial)", () => {
    const known = ["secrajasthan", "bjprajasthan", "rhbgovofficial", "INCRajasthan", "BJP4Rajasthan", "RajGovOfficial"];
    for (const h of ["@INCRajasthan", "@BJP4Rajasthan", "@RajGovOfficial"]) expect(learner.handleLookalike(h, known), h).toBeNull();
    // Two edits apart: not a typo under any rule
    expect(handleTypoOf("@INCRajasthan", ["secrajasthan"])).toBeNull();
    expect(handleTypoOf("@RajGovOfficial", ["rhbgovofficial"])).toBeNull();
    // One edit apart, but @BJP4Rajasthan is a data-file handle (protected): never a typo
    expect(handleTypoOf("@BJP4Rajasthan", ["bjprajasthan"], ["bjp4rajasthan"])).toBeNull();
    // A Settings-verified directory row is protected the same way
    expect(learner.handleLookalike("@forest", ["forestRajasthan"], ["forest"])).toBeNull();
  });
  it("a stub needs the known handle 4 or more letters longer; one edit counts only at 8 letters or more", () => {
    expect(handleTypoOf("@JhalawarPolic", ["jhalawarpolice"])).toBe("jhalawarpolice"); // one edit, 13 letters
    expect(strictHandlePrefix("@JhalawarPolic", "jhalawarpolice")).toBe(false);
    expect(strictHandlePrefix("@JhalawarUp", "JhalawarUpdates")).toBe(true);
    expect(handleTypoOf("@kotanws", ["kotanews"])).toBeNull(); // 7 letters
    expect(handleTypoOf("@hbh", ["bjp", "nwr"])).toBeNull();
  });
  it("a desk row that is a stub of another desk row is never suggested", () => {
    const forest: DeskHandleRow = { handle: "forest", entityName: "forest", aliases: ["Tonk", "टोंक"] };
    const real: DeskHandleRow = { handle: "forestRajasthan", entityName: "forestRajasthan", aliases: [] };
    expect(deskHandleRules([forest]).count).toBe(1);
    expect(deskHandleRules([forest, real]).count).toBe(0);
  });
});

describe("rule 6: a typed hashtag learns its own words, never places; a #handle is never a rule", () => {
  it("#RajasthanPanchayatElection2026 learns Panchayat, Election, never the stories' places", () => {
    expect(tagRuleKeywords("#RajasthanPanchayatElection2026", ctx)).toEqual({ keywords: ["Panchayat", "Election"], known: false });
    expect(tagRuleKeywords("#WeatherUpdate", ctx)).toEqual({ keywords: ["Weather"], known: false });
    expect(tagRuleKeywords("#JaipurMetro", ctx)).toEqual({ keywords: ["Metro"], known: false });
    expect(learner.tagKeywords("#bbhbh")).toEqual({ keywords: [], known: false });
  });
  it("#Balotrapolice (meant @BalotraPolice) is a handle: it is a known handle's name, case and _ ignored", () => {
    expect(tagLooksLikeHandle("#Balotrapolice", ["BalotraPolice"])).toBe(true);
    expect(tagLooksLikeHandle("#jaipur_police", ["jaipurpolice"])).toBe(true);
    // @BalotraPolice is in district-handles.json: the learner knows it without the directory
    expect(learner.tagIsHandle("#Balotrapolice")).toBe(true);
    // <District>Police / DM / Collector only where such a handle exists
    expect(tagLooksLikeHandle("#TonkCollector", ["TonkCollectorOffice"])).toBe(true);
    expect(tagLooksLikeHandle("#TonkCollector", ["jaipur_police"])).toBe(false);
    expect(tagLooksLikeHandle("#JaipurDM")).toBe(false);
  });
  it("a topic tag that merely ends in police, DM or collector is not a handle (#RajasthanPolice)", () => {
    expect(learner.tagIsHandle("#RajasthanPolice")).toBe(false);
    expect(learner.tagIsHandle("#RajasthanPolice", ["PoliceRajasthan", "jaipur_police"])).toBe(false);
    expect(learner.tagIsHandle("#TrafficPolice")).toBe(false);
    expect(tagLooksLikeHandle("#JaipurPoliceNews", ["jaipur_police"])).toBe(false);
    for (const t of ["#RajasthanPanchayatElection2026", "#Jaisalmer", "#जयपुर"]) expect(learner.tagIsHandle(t)).toBe(false);
  });
  it("a tag naming a known subject is a topic even when a handle of that name exists (#NarendraModi)", () => {
    expect(learner.tagIsHandle("#NarendraModi", ["narendramodi"])).toBe(false);
    expect(learner.tagIsHandle("#Balotrapolice", [])).toBe(true);
  });
});

describe("rule 7: a desk handle the desk keeps ignoring is offered no more", () => {
  it(`offered ${SUGGEST_RETIRE_OFFERS} times or more and taken under 5%`, () => {
    expect(suggestionRetired({ offered: 123, accepted: 0 })).toBe(true); // @hbh
    expect(suggestionRetired({ offered: 124, accepted: 0 })).toBe(true); // @nwr
    expect(suggestionRetired({ offered: 55, accepted: 1 })).toBe(true); // @jpr_rural's suggestions
    expect(suggestionRetired({ offered: 19, accepted: 0 })).toBe(false);
    expect(suggestionRetired({ offered: 40, accepted: 2 })).toBe(false);
    expect(suggestionRetired(undefined)).toBe(false);
  });
  it("@hbh is not suggested once retired, and the change rebuilds the rules", () => {
    const evidence = (offered: number) => ({ stories: [1, 2, 3].map((i) => story(`बूंदी में हादसा ${i}`, "", "Bundi")), suggest: { offered, accepted: 0 } });
    const fresh = withKeywordUses({ handle: "hbh", entityName: "hbh", aliases: ["Bundi", "बूंदी"] }, evidence(5), candidates);
    const retired = withKeywordUses({ handle: "hbh", entityName: "hbh", aliases: ["Bundi", "बूंदी"] }, evidence(123), candidates);
    expect(pick("बूंदी में बारिश", "Bundi", [fresh]).suggestions.map((h) => h.handle)).toContain("hbh");
    expect(pick("बूंदी में बारिश", "Bundi", [retired]).suggestions.map((h) => h.handle)).not.toContain("hbh");
    expect(deskAutoKey([fresh])).not.toBe(deskAutoKey([retired]));
  });
});

describe("G6: re-running the learning over decisions-like posts", () => {
  // Shaped like post_decisions rows (decisions_1524): the story's district and town, the final post, and each handle's
  // outcome. Emitted (kept) and accepted handles are what fed the old loop; only desk_added ones may teach now.
  type Row = { district: string | null; town: string | null; text: string; handles: [string, "desk_added" | "kept" | "accepted"][] };
  const rows: Row[] = [
    { district: "Jaipur", town: "जोबनेर", text: "जोबनेर में हादसा, एयर इंडिया की उड़ान", handles: [["@jpr_rural", "desk_added"]] },
    { district: "Jaipur", town: "चौमूं", text: "चौमूं में जाम, हैदराबाद से लौटे यात्री", handles: [["@jpr_rural", "desk_added"]] },
    { district: "Jhalawar", town: "झालावाड़", text: "झालावाड़ में IndiGo की चर्चा", handles: [["@jpr_rural", "kept"]] },
    { district: "Hanumangarh", town: null, text: "हनुमानगढ़ में स्वास्थ्य मंत्रालय की टीम", handles: [["@jpr_rural", "desk_added"]] },
    { district: "Tonk", town: "मालपुरा", text: "मालपुरा में बिजली कटौती, मुंबई की IndiGo", handles: [["@JaipurDiscom1", "kept"]] },
    { district: "Jodhpur", town: null, text: "जोधपुर में JVVNL जैसी कटौती, CMO Rajasthan", handles: [["@JaipurDiscom1", "desk_added"]] },
    { district: "Delhi", town: "दिल्ली", text: "दिल्ली में बैठक, तेलंगाना और पंजाब के नेता", handles: [["@NitinNabin", "desk_added"]] },
    { district: "Jaipur", town: "जयपुर", text: "जयपुर में अमित शाह, सचिन पायलट", handles: [["@NitinNabin", "accepted"], ["@forest", "desk_added"]] },
    { district: "Tonk", town: "टोंक", text: "टोंक में वन विभाग, सवाई माधोपुर रणथंभौर", handles: [["@forest", "desk_added"], ["@hbh", "desk_added"]] },
    { district: "Bikaner", town: null, text: "बीकानेर में निर्वाचन, तेलंगाना", handles: [["@laxmanraghav", "desk_added"], ["@satyatv99", "desk_added"], ["@nwr", "desk_added"]] },
  ];
  const directory = ["jpr_rural", "JaipurDiscom1", "NitinNabin", "forest", "forestRajasthan", "laxmanraghav", "satyatv99", "satyatv99_news", "hbh", "nwr", "NWRailways"];

  it("no handle learns a keyword outside its own district or name, or (a local handle) the stories it was typed on", () => {
    const learned = new Map<string, string[]>(directory.map((h) => [h, []]));
    const allowed = new Map<string, Set<string>>(directory.map((h) => [h, new Set(handleDistricts(h, book))]));
    for (const r of rows) {
      for (const [h, outcome] of r.handles) {
        if (outcome !== "desk_added") continue;
        const handle = h.replace(/^@/, "");
        if (learner.handleWithheld(handle, directory)) continue;
        for (const p of [r.district, r.town]) for (const d of (p ? placeDistricts(p, book) : null) ?? []) allowed.get(handle)!.add(d);
        const names = learner.handleNames(handle, story(r.text, "", r.district, r.town));
        learned.set(handle, mergeKeywords(learned.get(handle) ?? [], names).keywords);
      }
    }
    for (const [handle, keywords] of learned) {
      const own = new Set(learner.ownSubjectNames(handle));
      for (const k of keywords) {
        const of = placeDistricts(k, book);
        expect(of === null || of.some((d) => allowed.get(handle)!.has(d)), `${handle} ← ${k}`).toBe(true);
        expect(placeDistricts(k, book) !== null || own.has(k), `${handle} ← ${k} is neither its place nor its subject`).toBe(true);
      }
    }
    expect(learned.get("jpr_rural")).toEqual(["Jaipur", "जयपुर", "जोबनेर", "चौमूं"]);
    // 12 Dec 2026: @JaipurDiscom1 is now a keyworded subject (JVVNL, Jaipur Discom), so there is nothing left to learn for it
    expect(learned.get("JaipurDiscom1")).toEqual([]);
    // Unflagged local handles take the own places of the stories the desk typed them on, nothing from the bodies
    expect(learned.get("laxmanraghav")).toEqual(["Bikaner", "बीकानेर"]);
    expect(learned.get("hbh")).toEqual(["Tonk", "टोंक"]);
    // Typed only on a Delhi story (outside Rajasthan); a lookalike; a data-file handle
    for (const h of ["NitinNabin", "forest", "nwr"]) expect(learned.get(h), h).toEqual([]);
  });
});

describe("PostedLearner.learnable: the one rule learning and learn-cleanup share", () => {
  const s1 = story("चाकसू में हादसा", "मुंबई से टीम", "Jaipur");
  const s2 = story("जोबनेर में मेला", "", "Jaipur", "जोबनेर");
  it("is handleStoryNames over the stories, each name once", () => {
    expect(learner.learnable("ChaksuNews", [s1, s2]).names).toEqual(["Jaipur", "जयपुर", "चाकसू", "जोबनेर"]);
    expect(learner.learnable("ChaksuNews", [s1, s2]).names).toEqual([...new Set([...handleStoryNames("ChaksuNews", s1, ctx), ...handleStoryNames("ChaksuNews", s2, ctx)])]);
  });
  it("withholds a reporter's handle, a typo of a known one, and gives a person's no place", () => {
    expect(learner.learnable("satyatv99", [s1], { reporters: ["@satyatv99"] })).toEqual({ withheld: "file_handle", names: [] });
    expect(learner.learnable("forest", [s1], { directory: ["forestRajasthan"] })).toEqual({ withheld: "lookalike", names: [] });
    expect(learner.learnable("SomeDesk", [s1], { type: "person" })).toEqual({ withheld: null, names: [] });
  });
});
