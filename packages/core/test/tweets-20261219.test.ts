// Owner, 19 Dec 2026: the posts @1stIndiaNews published on 17-18 Dec (1,316) set against what Socia composes for the same stories.
// A Japan earthquake went out #RajasthanWithFirstIndia ("it should be #FirstIndiaNews as its international news"); the desk made
// 31 other national stories #FirstIndiaNews by hand. Real file names and copy of those days.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PlaceBook, composeBreaking, isRajasthanStory, parseBreaking, parseHandleRules, parseHashtagNormalise, parsePartyHandles, parsePlacesData,
  parseReporterHandles, parseSubjectHandles, parseSuggestRules, pickReporter, slotFromTags, suggestTags,
} from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const problems: string[] = [];
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json"), (m) => problems.push(m)));
const rules = parseHandleRules(cfg("district-handles.json"));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));
const suggest = parseSuggestRules(cfg("campaigns.json"), (m) => problems.push(m));
const subjects = parseSubjectHandles(cfg("subject-handles.json"), (m) => problems.push(m));
const parties = parsePartyHandles(cfg("party-handles.json"), (m) => problems.push(m));
const opts = {
  subjects, reporters, parties, suggestRules: suggest, at: new Date("2026-12-18T10:00:00Z"),
  normaliser: parseHashtagNormalise(cfg("hashtag-normalise.json"), undefined, book.districts.map((d) => d.tag)),
};

function worker(name: string, lines: string[]) {
  const p = parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
  const slot = slotFromTags(p.tags);
  const rajasthan = isRajasthanStory(book, p.district, p.tags, [p.headline, ...p.points], pickReporter(slot.reporterToken, reporters).match?.districts);
  return { ...composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode }, rules, book, opts), rajasthan };
}

describe("the files load whole", () => {
  it("no entry of the places, campaigns, subject or party files is rejected", () => {
    expect(problems).toEqual([]);
  });
});

describe("international news is #FirstIndiaNews (owner, 19 Dec 2026)", () => {
  it("the Japan earthquake of 18 and 19 Dec, whatever the file's date or desk", () => {
    const a = worker("BTN_RJ_BREAKING_2330_19DEC_VT_CONTROL_TV_BIG_FULL.txt", ["जापान में भूकंप के तेज झटके महसूस", "जापान में 7.2 तीव्रता का आया भूकंप"]);
    expect(a.rajasthan).toBe(false);
    expect(a.hashtags).toContain("#FirstIndiaNews");
    expect(a.hashtags).not.toContain("#RajasthanWithFirstIndia");
    const b = worker("btn_rj_breaking_18Dec_vks_1514_control_tv_big_breaking_full.txt", ["जापान में भूकंप के तेज झटके महसूस", "रिक्टर स्केल पर भूकंप की तीव्रता रही 7.2", "होक्काइडो के पूर्वी तट के पास झटके महसूस"]);
    expect(b.hashtags).toContain("#FirstIndiaNews");
  });

  it.each([
    ["आस्ट्रेलिया में बड़ा हादसा", "ऑस्ट्रेलिया"],
    ["ब्रिटेन के प्रधानमंत्री का बयान", "ब्रिटेन"],
    ["यूएई में भारतीय दूतावास ने जारी की एडवाइजरी", "यूएई"],
    ["श्रीलंका में चक्रवात से तबाही", "श्रीलंका"],
  ])("%s", (head) => {
    const d = worker("BTN_RJ_BREAKING_1200_19DEC_VT_CONTROL_TV_BIG_FULL.txt", [head, "राहत और बचाव कार्य जारी"]);
    expect(d.rajasthan).toBe(false);
    expect(d.hashtags).toContain("#FirstIndiaNews");
  });

  it("a Rajasthan story that names a country keeps its brand", () => {
    const d = worker("BTN_RJ_BREAKING_1200_19DEC_VT_CONTROL_TV_BIG_FULL.txt", ["जयपुर में जापान के प्रतिनिधिमंडल ने की मुख्यमंत्री से मुलाकात", "निवेश पर हुई चर्चा"]);
    expect(d.rajasthan).toBe(true);
  });

  it("states and cities the desk posted national on 17-18 Dec (Nagaland, Amritsar, Asansol, Kathua)", () => {
    for (const head of ["नागालैंड के DGP का WhatsApp अकाउंट हुआ हैक", "अमृतसर के तरनतारन रोड पर धमाका", "आसनसोल में खदान हादसा", "कठुआ में भीषण सड़क हादसा"]) {
      const d = worker("btn_rj_breaking_18dec_vks_1510_control_tv_big_breaking.txt", [head, "जांच शुरू"]);
      expect(d.rajasthan, head).toBe(false);
    }
  });

  it("the US President or the RBI as the subject of a TV desk file with no place is national", () => {
    expect(worker("btn_raj_breaking_1342_18dec_ndr_controll_tv_big_full.txt", ["अमेरिकी राष्ट्रपति डोनाल्ड ट्रंप का बड़ा बयान", "भारत में कारोबार पर अब टैरिफ नहीं"]).rajasthan).toBe(false);
    expect(worker("btn_rj_breaking_18dec_vks_1511_control_tv_big_breaking_full.txt", ["RBI ने रेपो रेट में किया बदलाव", "बाजार पर असर"]).rajasthan).toBe(false);
  });

  it("no Rajasthan town's name is also a country, state or city of the new list", () => {
    for (const d of book.nationals()) expect(book.district(d.name)?.rajasthan, d.name).toBe(false);
  });
});

describe("towns the desk wrote before the colon that the places file did not know", () => {
  it.each([
    ["तखतगढ़", "Pali"], ["गोनेर", "Jaipur"], ["विद्याधरनगर", "Jaipur"], ["आकोला", "Chittorgarh"], ["मंगलवाड़", "Chittorgarh"],
    ["बोरतलाई", "Udaipur"], ["सैंपऊ", "Dholpur"], ["सैपऊ", "Dholpur"],
  ])("%s is in %s", (town, district) => {
    const hit = book.lookup(town);
    expect(hit?.kind).toBe("town");
    expect(hit?.districts[0]?.name).toBe(district);
  });
});

describe("hashtags offered from the 17-18 Dec posts (suggestion only, never put on)", () => {
  const offered = (text: string, rajasthan = true) => suggestTags(text, suggest, new Date("2026-12-18T10:00:00Z"), rajasthan);
  it("#RajasthanHighCourt on a Rajasthan story, not on a national one", () => {
    expect(offered("राजस्थान हाईकोर्ट से 10 आरोपियों को जमानत")).toContain("RajasthanHighCourt");
    expect(offered("इलाहाबाद हाईकोर्ट के पूर्व CJ से मुलाकात", false)).not.toContain("RajasthanHighCourt");
  });
  it("#IASTransfer, #SeniorJournalist, #JogaramPatel, #DrJagdeeshChandra, #JammuKashmir", () => {
    expect(offered("IAS तबादला सूची में कुछ अधिकारियों का भार हुआ हल्का")).toContain("IASTransfer");
    expect(offered("वरिष्ठ पत्रकार प्रकाश भंडारी का निधन")).toContain("SeniorJournalist");
    expect(offered("कैबिनेट मंत्री जोगाराम पटेल के स्वास्थ्य में सुधार")).toContain("JogaramPatel");
    expect(offered("'जयपुर गौरव सम्मान' सीजन-2 का आज भव्य आयोजन")).toContain("DrJagdeeshChandra");
    expect(offered("जम्मू-कश्मीर के मुख्यमंत्री उमर अब्दुल्ला का बड़ा ऐलान", false)).toContain("JammuKashmir");
  });
  it("the December panchayat result tags are offered inside their window only", () => {
    const t = "श्रीगंगानगर में जिला परिषद के जोन 18 से कांग्रेस जीती";
    expect(suggestTags(t, suggest, new Date("2026-12-18T10:00:00Z"), true)).toEqual(expect.arrayContaining(["RajasthanPanchayatElection", "PanchayatElection2026"]));
    expect(suggestTags(t, suggest, new Date("2027-02-01T10:00:00Z"), true)).not.toContain("PanchayatElection2026");
  });
});

describe("handles added from the 17-18 Dec posts", () => {
  it.each([
    ["डॉ. जितेंद्र सिंह ने सुशासन सप्ताह का किया शुभारंभ", "@DrJitendraSingh"],
    ["भाजपा के राष्ट्रीय महासचिव सुनील बंसल आज करेंगे PC", "@sunilbansalbjp"],
    ["राज्यसभा सांसद पवन खेड़ा आज करेंगे प्रेस वार्ता", "@Pawankhera"],
    ["उपराष्ट्रपति सी.पी.राधाकृष्णन पहुंचे भारत महिला व्यापार मेले में", "@CPR_VP"],
  ])("%s", (head, handle) => {
    const hit = subjects.gazetteer.find(head).some((m) => m.entry.data.handle.toLowerCase() === handle.slice(1).toLowerCase());
    expect(hit).toBe(true);
  });
});
