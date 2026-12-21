// Owner, 21 Dec 2026: Nirmal Tiwari's topic handles (tourism, forest, nhai in beat-handles.json), for his stories only.
// Composed with the shipped config files, the way the worker composes a breaking file; no database.

import { LEADER_POST, asFileTags, composeBreaking, isRajasthanStory, pickReporter, slotFromTags } from "@socia/core";
import { readFileSync } from "node:fs";
import pino from "pino";
import { beforeAll, describe, expect, it } from "vitest";
import { REPORTER_HANDLES_FILE, loadDataFiles, phaseOneData, type PhaseOneData } from "../src/data-files";

const log = pino({ level: "silent" });
let data: PhaseOneData;

beforeAll(async () => {
  data = phaseOneData(log);
  await loadDataFiles(data);
});

const TOURISM = ["@my_rajasthan", "@tourismgoi", "@gssjodhpur", "@KumariDiya"];
const FOREST = ["@ForestRajasthan", "@Sanjay4India1", "@byadavbjp", "@ntca_india", "@moefcc"];
const NHAI = ["@nitin_gadkari", "@NHAI_Official", "@KumariDiya"];

/** The handles a beat offered, and everything the draft carries or offers (lower-cased) */
async function compose(headline: string, points: string[], reporter = "NIRMAL") {
  const book = (await data.places.get()).value;
  const reporters = (await data.reporters.get()).value;
  const tags = asFileTags({ tv: false, big: true, web: false, date: "21DEC", desk: "US", full: false, other: [], photo: false, update: false, district: null, reporter, exclusive: false });
  const slot = slotFromTags(tags);
  const d = composeBreaking(
    {
      headline, points, district: null, districtFrom: null, town: null,
      rajasthan: isRajasthanStory(book, null, tags, [headline, ...points], pickReporter(slot.reporterToken, reporters).match?.districts),
      leaderPost: LEADER_POST.test(headline), assemblyCoverage: false,
      reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode,
    },
    (await data.handles.get()).value, book,
    {
      subjects: (await data.subjects.get()).value, reporters, parties: (await data.parties.get()).value,
      normaliser: (await data.normalise.get()).value, suggestRules: (await data.campaigns.get()).value, beats: (await data.beats.get()).value,
      at: new Date("2026-12-21T10:00:00Z"), reporterPrior: true,
    },
  );
  const at = (h: string) => "@" + h.replace(/^@/, "").toLowerCase();
  return {
    beat: (key: string) => d.handleSuggestions.filter((h) => h.reason === "beat" && h.source === `beat.${key}`).map((h) => at(h.handle)),
    all: new Set([...d.mentions.map(at), ...d.handleSuggestions.map((h) => at(h.handle))]),
    mentions: d.mentions.map(at),
  };
}
const lc = (hs: string[]) => hs.map((h) => h.toLowerCase());

describe("Nirmal Tiwari's topic handles (21 Dec 2026)", () => {
  it("loads the three beats with every handle the owner listed (@RajGovOfficial can never be a beat handle)", async () => {
    const beats = (await data.beats.get()).value.beats;
    expect(lc(beats.get("tourism")!.handles.map((h) => "@" + h))).toEqual(lc(TOURISM));
    expect(lc(beats.get("forest")!.handles.map((h) => "@" + h))).toEqual(lc(FOREST));
    expect(lc(beats.get("nhai")!.handles.map((h) => "@" + h))).toEqual(lc(NHAI));
    const file = JSON.parse(readFileSync(REPORTER_HANDLES_FILE, "utf8")) as { entries: { handle: string; beats?: string[]; beats_source?: string }[] };
    const nirmal = file.entries.find((r) => r.handle === "@Nirmaltiwaribki")!;
    expect(nirmal.beats).toEqual(["tourism", "forest", "nhai", "mining"]);
    expect(nirmal.beats_source).toBe("desk");
  });

  it("a tourism story of his offers the tourism handles", async () => {
    const r = await compose("शाही गाड़ी पैलेस ऑन व्हील्स पहुंची जयपुर", ["8 देशों के 70 पर्यटकों के साथ पहुंची जयपुर", "गांधीनगर स्टेशन पर होगा पर्यटकों का स्वागत"]);
    for (const h of lc(TOURISM)) expect(r.all.has(h), h).toBe(true);
    expect(r.beat("tourism").length).toBeGreaterThan(0);
  });

  it("a forest story of his offers the forest handles", async () => {
    const r = await compose("सरिस्का में डोबा गांव के पास पहुंचा नर बाघ", ["वन विभाग की टीम ने किया ट्रेंकुलाइज", "बाघ को एनक्लोजर में छोड़ा गया"]);
    for (const h of lc(FOREST)) expect(r.all.has(h), h).toBe(true);
    expect(r.beat("forest").length).toBeGreaterThan(0);
  });

  it("an NHAI story of his offers the NHAI handles", async () => {
    const r = await compose("दौलतपुरा टोल प्लाजा पर NHAI की संयुक्त कार्रवाई", ["राष्ट्रीय राजमार्ग पर ओवरलोड वाहनों की जांच"]);
    for (const h of lc(NHAI)) expect(r.all.has(h), h).toBe(true);
    expect(r.beat("nhai").length).toBeGreaterThan(0);
  });

  it("a safari story offers both tourism and forest", async () => {
    const r = await compose("रणथंभौर टाइगर रिजर्व में सफारी सीटें हाउसफुल", ["क्रिसमस और न्यू ईयर पर पर्यटकों की भारी मांग"]);
    expect(r.beat("tourism").length).toBeGreaterThan(0);
    expect(r.beat("forest").length).toBeGreaterThan(0);
  });

  it("only his stories: the same copy by another reporter gets no beat offer", async () => {
    const r = await compose("सरिस्का में डोबा गांव के पास पहुंचा नर बाघ",["वन विभाग की टीम ने किया ट्रेंकुलाइज"], "RITURAJ");
    expect([...r.beat("forest"), ...r.beat("tourism"), ...r.beat("nhai")]).toEqual([]);
  });

  it("never offers a beat to him on a word that misfired in his stories", async () => {
    // झालाना is also the Rajasthan International Centre's address
    expect((await compose("हरमनप्रीत कौर की वैक्स प्रतिमा का होगा अनावरण", ["कल राजस्थान इंटरनेशनल सेंटर, झालाना में होगा आयोजन"])).beat("forest")).toEqual([]);
    // अरावली: his mining stories
    expect((await compose("मेजर मिनरल ब्लॉकों के ऑक्शन में राजस्थान अव्वल", ["अरावली क्षेत्र के बाहर के ब्लॉक"])).beat("forest")).toEqual([]);
    // फोरलेन: state RSRDC roads
    expect((await compose("RSRDC की परियोजनाओं की समीक्षा", ["भरतपुर-अलवर फोरलेन की DPR अटकी"])).beat("nhai")).toEqual([]);
    // दीया कुमारी alone: every department she runs
    expect((await compose("उपमुख्यमंत्री दीया कुमारी ने की बजट तैयारियों की समीक्षा", ["वित्त विभाग के अधिकारियों के साथ बैठक"])).beat("tourism")).toEqual([]);
  });

  it("offers only: the beat never adds a handle to the post by itself", async () => {
    const r = await compose("शाही गाड़ी पैलेस ऑन व्हील्स पहुंची जयपुर", ["8 देशों के 70 पर्यटकों के साथ पहुंची जयपुर"]);
    for (const h of r.beat("tourism")) expect(r.mentions).not.toContain(h);
  });
});
