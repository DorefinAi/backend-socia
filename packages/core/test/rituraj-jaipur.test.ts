// Owner, 2 Dec 2026: Rituraj always "#Jaipur:" (card "Jaipur:"), whatever extra word his file name carries; a city he
// writes wins; a national story gets none; other reporters unchanged. And the card spells a town as the copy does.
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
  return composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode, assemblyCoverage: p.tags.vidhanSabha }, rules, book, opts);
}
const line1 = (d: BreakingDraft) => d.bodyText.split("\n")[0]!;
const card = (d: BreakingDraft) => d.headingPlace.cardHeadline;

describe("Rituraj: always #Jaipur", () => {
  it("keeps Yogesh's existing Jaipur rule and adds only @RajAssembly for a VIS file", () => {
    const d = worker("BTN_RJ_BREAKING_2090_14DEC_mh_CONTROL_yogesh_vis_big.txt", ["विधानसभा की कार्यवाही", "सदन में UCC विधेयक पर चर्चा जारी"]);
    expect(line1(d)).toBe("#Jaipur: विधानसभा की कार्यवाही");
    expect(card(d)).toBe("Jaipur: विधानसभा की कार्यवाही");
    expect(d.mentions).toContain("@RajAssembly");
    expect(d.mentions).toContain("@yogesh2727sh1");
    expect(d.hashtags).toContain("#RajasthanWithFirstIndia");
    expect(d.hashtags).not.toContain("#RajasthanVidhanSabha");
  });

  it.each([
    ["BTN_RJ_BREAKING_2137_2DEC_mh_CONTROL_Rituraj_Tour_big.txt", ["मुख्य सचिव वी. श्रीनिवास कल गुजरात दौरे पर", "CS वी.श्रीनिवास जाएंगे गुजरात के गांधीनगर स्थित GIFT सिटी"]],
    ["btn_rj_breaking_6041_25nov_us_control_Rituraj_Visitor_big.txt", ["दो से अधिक संतान वाले कार्मिकों को ACP में अब भी छूट नहीं", "पदोन्नति में छूट, लेकिन ACP पर तीन साल की रोक बरकरार"]],
    ["BTN_RJ_BREAKING_2076_29NOV_mh_CONTROL_Rituraj_Engagement_big.txt", ["मुख्य सचिव वी.श्रीनिवास का आज का कार्यक्रम", "सुबह 11 बजे दीक्षांत समारोह में मुख्य अतिथि"]],
    ["BTN_RJ_BREAKING_2053_28NOV_mh_CONTROL_shivendra_Rituraj_big_.txt", ["37 जिलों में आज हटाई गई आचार संहिता", "राज्य निर्वाचन आयोग ने हटाई आचार संहिता"]],
    ["BTN_RJ_BREAKING_2021_25NOV_mh_CONTROL_Rituraj_big.txt", ["मुख्यमंत्री भजनलाल शर्मा ने ली बैठक", "विकास कार्यों की समीक्षा"]],
  ])("%s → \"#Jaipur:\", card \"Jaipur:\"", (name, lines) => {
    const d = worker(name, lines);
    expect(line1(d)).toMatch(/^#Jaipur: /);
    expect(card(d)).toMatch(/^Jaipur: /);
  });
  it("a naresh_rituraj file about the CS (was only offered #Jaipur, 23 Nov) now leads #Jaipur:", () => {
    const d = worker("BTN_RJ_BREAKING_2109_23NOV_mh_CONTROL_naresh_rituraj_big.txt", ["मुख्य सचिव वी.श्रीनिवास पहुंचे लोकभवन", "राज्यपाल हरिभाऊ बागडे से कर रहे मुलाकात"]);
    expect(line1(d)).toMatch(/^#Jaipur: /);
  });
  it("even over a headline opening with जयपुर", () => {
    const d = worker("BTN_RJ_BREAKING_2022_25NOV_mh_CONTROL_Rituraj_big.txt", ["जयपुर में मुख्यमंत्री ने किया लोकार्पण", "कई योजनाओं की सौगात"]);
    expect(line1(d)).toMatch(/^#Jaipur: /);
    expect(card(d)).toMatch(/^Jaipur: /);
  });
  it("a city he writes at the top wins", () => {
    const d = worker("BTN_RJ_BREAKING_6121_26NOV_US_CONTROL_Rituraj_big.txt", ["दिल्ली", "मुख्य सचिव वी.श्रीनिवास ने सचिवालय में दिलाई अधिकारियों को शपथ", "संविधान दिवस पर दिलाई शपथ"]);
    expect(line1(d)).toMatch(/^#Delhi: /);
  });
  it("the CS's Delhi trip named in the headline is still #Jaipur (owner, 2 Dec 2026)", () => {
    const d = worker("BTN_RJ_BREAKING_2099_1NOV_mh_CONTROL_Rituraj_Movement_big.txt", ["मुख्य सचिव वी.श्रीनिवास पहुंचे दिल्ली", "राजस्थान की विकास योजनाओं पर केंद्र में अधिकारियों से चर्चा"]);
    expect(line1(d)).toMatch(/^#Jaipur: /);
  });
  it("a national story gets no #Jaipur", () => {
    const d = worker("BTN_RJ_BREAKING_6122_26NOV_US_CONTROL_Rituraj_big.txt", ["अखिल भारतीय सिविल सेवा बास्केटबॉल प्रतियोगिता", "4 से 8 जनवरी 2027 तक हैदराबाद में होगी प्रतियोगिता"]);
    expect(`${d.bodyText} ${d.hashtags.join(" ")}`).not.toMatch(/#Jaipur/);
  });
  it("another reporter is unchanged: Nirmal_Visitor still gets no #Jaipur from his rule", () => {
    const d = worker("btn_rj_breaking_6044_25nov_us_control_nirmal_Visitor_big.txt", ["दो से अधिक संतान वाले कार्मिकों को ACP में अब भी छूट नहीं", "पदोन्नति में छूट"]);
    expect(line1(d)).not.toMatch(/^#Jaipur/);
  });
});

describe("the card spells a town as the copy does", () => {
  it("'छोटी सादड़ी': the post keeps #छोटीसादड़ी, the card says छोटी सादड़ी", () => {
    const d = worker("btn_rj_breaking_9927_2dec_yn_control_PRG4.txt", ["छोटी सादड़ी", "छोटी सादड़ी में अतिक्रमण पर नगर पालिका की मेहरबानी", "शहर कोर्ट में अतिक्रमण हटाने की कार्रवाई के बाद फिर लौटे अतिक्रमणकारी"]);
    expect(line1(d)).toContain("#छोटीसादड़ी");
    expect(card(d)).toBe("छोटी सादड़ी में अतिक्रमण पर नगर पालिका की मेहरबानी");
  });
  it("a one-word town is unchanged (किशनगढ़)", () => {
    const d = worker("btn_rj_breaking_678_bps_02DEC_control_ajm2_BIG.txt", ["किशनगढ़", "SP हर्षवर्धन अग्रवाला ने ली 7 थानों की क्राइम बैठक", "अपराध नियंत्रण को लेकर दिए सख्त निर्देश"]);
    expect(card(d)).toBe("किशनगढ़: SP हर्षवर्धन अग्रवाला ने ली 7 थानों की क्राइम बैठक");
  });
});
