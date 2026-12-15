// 15 Dec 2026: the owner-approved hashtag study (20,000 stories): 81 topic, event and leader hashtags as SUGGESTION-ONLY
// keyword rules in campaigns.json. Real headlines of the window.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PlaceBook, composeBreaking, isRajasthanStory, parseBreaking, parseHandleRules, parseHashtagNormalise, parsePartyHandles, parsePlacesData,
  parseReporterHandles, parseSubjectHandles, parseSuggestRules, pickReporter, slotFromTags, suggestTags,
} from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const campaigns = cfg("campaigns.json");
const rules = parseSuggestRules(campaigns);
const AT = new Date("2026-12-15T08:00:00Z");
const tags = (text: string, rajasthan = true) => suggestTags(text, rules, AT, rajasthan);

const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const handleRules = parseHandleRules(cfg("district-handles.json"));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));
const opts = {
  subjects: parseSubjectHandles(cfg("subject-handles.json")), reporters, parties: parsePartyHandles(cfg("party-handles.json")),
  normaliser: parseHashtagNormalise(cfg("hashtag-normalise.json"), undefined, book.districts.map((d) => d.tag)), suggestRules: rules, at: AT,
};
function compose(name: string, lines: string[]) {
  const p = parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
  const slot = slotFromTags(p.tags);
  const rajasthan = isRajasthanStory(book, p.district, p.tags, [p.headline, ...p.points], pickReporter(slot.reporterToken, reporters).match?.districts);
  return composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode }, handleRules, book, opts);
}

describe("the 15 Dec 2026 hashtag study rules", () => {
  it("are all suggestion-only keyword rules (no campaign window, no election)", () => {
    const study = campaigns.entries.filter((e: { note?: string }) => /hashtag study/.test(e.note ?? ""));
    expect(study.length).toBeGreaterThanOrEqual(81);
    for (const e of study) expect(e).toMatchObject({ kind: "keyword" });
    expect(study.some((e: { election?: boolean }) => e.election)).toBe(false);
  });

  it.each([
    ["ColdWave", "चूरू में 4 डिग्री पहुंचा न्यूनतम तापमान, सर्दी का बढ़ा असर"],
    ["DenseFog", "अलसुबह से ग्रामीण क्षेत्रों में छाया घना कोहरा, विजिबिलिटी हुई कम"],
    ["Earthquake", "जम्मू कश्मीर के डोडा में भूकंप के झटके"],
    ["FireAccident", "डग कस्बे के माली मोहल्ले में मकान में लगी आग"],
    ["Wildlife", "सीकर में पैंथर का सफल सुरक्षित रेस्क्यू"],
    ["Murder", "बावलास हत्याकांड के 10 दिन बाद भी आरोपी पुलिस गिरफ्त से दूर"],
    ["Theft", "महामंदिर थाना क्षेत्र में मोटरसाइकिल चोरी का मामला"],
    ["CyberFraud", "64 वर्षीय बुजुर्ग से 10 लाख रुपए की साइबर ठगी"],
    ["DrugSmuggling", "चूरू में डोडा-पोस्त और अफीम तस्करी के 2 दोषियों को 10-10 साल की जेल"],
    ["IllegalMining", "अवैध खनन के खिलाफ जिला प्रशासन की ताबड़तोड़ कार्रवाई"],
    ["Delimitation", "लोकसभा में पास हुआ परिसीमन बिल"],
    ["WomenReservation", "महिला आरक्षण विधेयक पर संसद की मुहर"],
    ["Parliament", "लोकसभा की कार्यवाही रात 11 बजे तक बढ़ी"],
    ["UCC", "विधानसभा में कल UCC विधेयक"],
    ["ConstitutionDay", "पीएम नरेंद्र मोदी ने संविधान दिवस पर देशवासियों को दिया संदेश"],
    ["Tribute", "प्रो. दामोदर शास्त्री का निधन"],
    ["IndiGo", "Indigo की अहमदाबाद की Flight हुई लेट"],
    ["FlightDelay", "अकासा एयर लाइन की फ्लाइट हुई डायवर्ट"],
    ["JDA", "न्यू सांगानेर रोड पर JDA की ओर से अतिक्रमण हटाने का मामला"],
    ["OmBirla", "लोकसभा अध्यक्ष ओम बिरला का 11 दिसम्बर को लाखेरी दौरा"],
    ["RahulGandhi", "राहुल गांधी का जयपुर दौरा"],
    ["GovindSinghDotasra", "पीसीसी चीफ गोविंद सिंह डोटासरा की पोस्ट"],
  ])("#%s is suggested on its copy", (tag, text) => {
    expect(tags(text)).toContain(tag);
  });

  it("is never put on the post by itself: only offered", () => {
    const d = compose("BTN_RJ_BREAKING_2060_15DEC_mh_CONTROL_HUKAM_big.txt", ["सीकर में कड़ाके की सर्दी", "न्यूनतम तापमान 4 डिग्री, शीतलहर से ठिठुरे लोग"]);
    expect(d.hashtagSuggestions).toContain("#ColdWave");
    expect(d.hashtags).not.toContain("#ColdWave");
    expect(d.bodyText).not.toContain("#ColdWave");
  });

  describe("blocking words", () => {
    it("electricity theft is not #Theft, an ordinary theft is", () => {
      expect(tags("मुंडावर में बिजली चोरों पर विद्युत विभाग का शिकंजा")).not.toContain("Theft");
      expect(tags("बिजली चोरी के 8 मामले पकड़े")).not.toContain("Theft");
      expect(tags("एक ही रात में 11 मकानों के ताले टूटे, लाखों की चोरी")).toContain("Theft");
    });
    it("a sporting or market 'performance' is not #Protest, a real protest is", () => {
      expect(tags("राजसमंद में प्रतापगढ़ के पहलवानों का दमदार प्रदर्शन")).not.toContain("Protest");
      expect(tags("घरेलू PNG में कंपनीवार कमजोर प्रदर्शन")).not.toContain("Protest");
      expect(tags("राजस्व पटवारी देवीलाल मेघवाल का धरना दूसरे दिन भी जारी")).toContain("Protest");
      expect(tags("परिसीमन बिल के खिलाफ यूथ कांग्रेस का विरोध प्रदर्शन")).toContain("Protest");
    });
    it("'आतंक' used for thieves is not a terrorism tag (none is proposed)", () => {
      expect(tags("मुख्य बाजार में चोरों का आतंक")).not.toContain("Terrorism");
    });
  });

  it("Rajasthan-only tags are not offered on a national story", () => {
    const text = "पर्यटन विभाग की नई योजना, विधानसभा की कार्यवाही शुरू";
    expect(tags(text, true)).toEqual(expect.arrayContaining(["RajasthanTourism", "RajasthanAssembly"]));
    expect(tags(text, false)).not.toContain("RajasthanTourism");
    expect(tags(text, false)).not.toContain("RajasthanAssembly");
  });

  it("a name needs the full name: the bare surname Rathore is nobody's tag", () => {
    expect(tags("राठौड़ ने दिया बयान")).not.toEqual(expect.arrayContaining(["MadanRathore", "RajendraRathore"]));
    expect(tags("बीजेपी प्रदेशाध्यक्ष मदन राठौड़ ने कहा")).toContain("MadanRathore");
    expect(tags("पूर्व नेता प्रतिपक्ष राजेंद्र राठौड़ ने कहा")).toContain("RajendraRathore");
  });

  it("every pattern loads within the 300-character and speed limits", () => {
    expect(() => parseSuggestRules(campaigns)).not.toThrow();
  });
});
