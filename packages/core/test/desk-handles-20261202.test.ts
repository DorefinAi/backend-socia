// Owner, 2 Dec 2026: the handle directory against the desk's own edits of 15 Nov–2 Dec (real posts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PlaceBook, composeBreaking, isRajasthanStory, parseBreaking, parseHandleRules, parseHashtagNormalise, parsePartyHandles, parsePlacesData,
  parseReporterHandles, parseSubjectHandles, pickReporter, slotFromTags, type BreakingDraft,
} from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const rules = parseHandleRules(cfg("district-handles.json"));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));
const opts = {
  subjects: parseSubjectHandles(cfg("subject-handles.json")), reporters, parties: parsePartyHandles(cfg("party-handles.json")),
  normaliser: parseHashtagNormalise(cfg("hashtag-normalise.json"), undefined, book.districts.map((d) => d.tag)),
};
function worker(name: string, lines: string[]): BreakingDraft {
  const p = parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
  const slot = slotFromTags(p.tags);
  const rajasthan = isRajasthanStory(book, p.district, p.tags, [p.headline, ...p.points], pickReporter(slot.reporterToken, reporters).match?.districts);
  return composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode }, rules, book, opts);
}
const offered = (d: BreakingDraft) => d.handleSuggestions.map((h) => `@${h.handle.replace(/^@/, "")}`.toLowerCase());
const tagged = (d: BreakingDraft) => d.mentions.map((h) => h.toLowerCase());

describe("airport and Nagar Nigam: offered on the desk's own words", () => {
  it("a flight 'जयपुर आने वाली Flight' offers @Jaipur_Airport beside the airline", () => {
    const d = worker("BTN_RJ_BREAKING_01DEC_2727_AM_CONTROL_CONTROLROOM_BIG_.txt", ["जयपुर।", "Indigo की Flight No. 6E-7136 लेट, यात्री हुए परेशान", "Indigo की इंदौर से जयपुर आने वाली Flight No. 6E-7136 हुई लेट"]);
    expect(tagged(d)).toContain("@indigo6e");
    expect(offered(d)).toContain("@jaipur_airport");
  });
  it("'जयपुर एयरपोर्ट' still tags the airport", () => {
    const d = worker("BTN_RJ_BREAKING_01DEC_2728_AM_CONTROL_CONTROLROOM_BIG_.txt", ["जयपुर एयरपोर्ट पर यात्रियों का हंगामा", "फ्लाइट रद्द होने से नाराज यात्री"]);
    expect(tagged(d)).toContain("@jaipur_airport");
  });
  it("'ग्रेटर नगर निगम से खबर' offers @Swachh_Jaipur, never tags it", () => {
    const d = worker("btn_rj_breaking_9903_1dec_yn_control_bharat_big.txt", ["ग्रेटर नगर निगम से खबर", "महापौर सुनील कोठारी पहुंचे निगम मुख्यालय"]);
    expect(offered(d)).toContain("@swachh_jaipur");
    expect(tagged(d)).not.toContain("@swachh_jaipur");
  });
});

describe("Rajasthan Police HQ named: offered", () => {
  it("'राजस्थान पुलिस और NSG' offers @PoliceRajasthan", () => {
    const d = worker("btn_rj_breaking_9974_1dec_yn_control_shivendra_big.txt", ["राजस्थान पुलिस और NSG के बीच रणनीतिक समन्वय को मिलेगी नई गति", "आतंकवाद से मुकाबले की तैयारी"]);
    expect([...offered(d), ...tagged(d)]).toContain("@policerajasthan");
  });
});

describe("the district police on a district-level election story: offered, not tagged", () => {
  it("'जिला परिषद वार्ड से जीते सदस्य का अपहरण' offers the police and the collector (as the desk posted it)", () => {
    const d = worker("BTN_RJ_BREAKING_24NOV_2790_AM_CONTROL_RAVI_BRT_BIG_.txt", ["जिला परिषद वार्ड नंबर 31 से जीते सदस्य का अपहरण", "बेटे ने कराया पुलिस थाने में मामला दर्ज"]);
    expect(tagged(d).some((h) => /police|sp/i.test(h))).toBe(false);
    expect(offered(d).some((h) => /police/i.test(h))).toBe(true);
    expect(offered(d).some((h) => /dm/i.test(h))).toBe(true);
  });
  it("polling-day violence keeps the police (the desk kept it on all 17)", () => {
    const d = worker("BTN_RJ_BREAKING_16NOV_2736_AM_CONTROL_ALW21_BIG_.txt", ["पंचायत चुनाव में मतदान के दौरान बवाल, दो पक्षों में जमकर पत्थरबाजी", "पुलिस ने संभाला मोर्चा"]);
    expect(tagged(d).some((h) => /police/i.test(h))).toBe(true);
  });
  it("a court reporter's bail story is unchanged: the police stay tagged (no pattern the desk follows)", () => {
    const d = worker("BTN_RJ_BREAKING_6075_21NOV_US_CONTROL_kamalkant_big.txt", ["जयपुर", "अपहरण और फिरौती मामले में एक आरोपी योगेश को अपील लंबित रहने तक जमानत", "राजस्थान हाईकोर्ट ने दिया आदेश"]);
    expect(tagged(d)).toContain("@jaipur_police");
  });
});

describe("review fixes, 2 Dec 2026", () => {
  it("a former holder is a crime story: the police stay tagged", () => {
    for (const h of ["पूर्व उप जिला प्रमुख के बेटे पर हमला", "पूर्व जिला परिषद सदस्य की हत्या", "पूर्व पंचायत समिति सदस्य पर हमला"]) {
      const d = worker("BTN_RJ_BREAKING_24NOV_2791_AM_CONTROL_RAVI_BRT_BIG_.txt", [h, "पुलिस मौके पर पहुंची"]);
      expect(tagged(d).some((x) => /police/i.test(x)), h).toBe(true);
    }
  });
  it("जिला प्रमुख counting day keeps the police", () => {
    const d = worker("BTN_RJ_BREAKING_24NOV_2792_AM_CONTROL_RAVI_BRT_BIG_.txt", ["जिला प्रमुख चुनाव की मतगणना के दौरान हंगामा", "पुलिस ने संभाला मोर्चा"]);
    expect(tagged(d).some((x) => /police/i.test(x))).toBe(true);
  });
  it("another state's or a former DGP offers no @PoliceRajasthan", () => {
    for (const h of ["पंजाब के DGP ने की बैठक", "पूर्व डीजीपी का निधन"]) {
      const d = worker("btn_rj_breaking_9980_1dec_yn_control_shivendra_big.txt", ["जयपुर", h, "कई अधिकारी रहे मौजूद"]);
      expect([...offered(d), ...tagged(d)], h).not.toContain("@policerajasthan");
    }
  });
});

describe("5 Dec 2026: Younus files from Nagaur (home_districts)", () => {
  it("a Younus file with no district code naming जयपुर and नागौर is '#Nagaur:', never #Jaipur", () => {
    const d = worker("BTN_RAJ_BREAKING_1385_5DEC_NDR_younus_BIG.txt", ["निजी स्कूल संचालकों के जयपुर धरने को नागौर प्राइवेट स्कूल एसोसिएशन का समर्थन", "7 दिसंबर सोमवार को जयपुर शहीद स्मारक पर धरने में शामिल होंगे जिले के निजी स्कूल संचालक"]);
    expect(d.bodyText.split("\n")[0]).toMatch(/^#Nagaur: /);
    expect(`${d.bodyText} ${d.hashtags.join(" ")} ${d.mentions.join(" ")}`).not.toMatch(/Jaipur|jaipur/);
  });
  it("his NGR files and a place he writes are unchanged", () => {
    expect(worker("BTN_RJ_BREAKING_04DEC_2772_AM_CONTROL_YOUNUS_NGR_BIG_.txt", ["11 माह से फरार वांछित आरोपी कैलाश गिरफ्तार", "पुलिस ने की कार्रवाई"]).bodyText).toMatch(/^#Nagaur: /);
    const d = worker("btn_rj_breaking_05Dec_vks_1580_control_younus_big.txt", ["डीडवाना", "डीडवाना में किसानों का प्रदर्शन", "कलेक्टर को सौंपा ज्ञापन"]);
    expect(`${d.bodyText} ${d.hashtags.join(" ")}`).toMatch(/Didwana/);
  });
  it("another reporter's file is untouched", () => {
    const d = worker("BTN_RJ_BREAKING_2021_25NOV_mh_CONTROL_Rituraj_big.txt", ["मुख्यमंत्री भजनलाल शर्मा ने ली बैठक", "विकास कार्यों की समीक्षा"]);
    expect(d.bodyText).toMatch(/^#Jaipur: /);
  });
});
