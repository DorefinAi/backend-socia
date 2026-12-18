// 18 Dec 2026 (owner): a town written with its city word ("हिंडौन सिटी", "कुचामन सिटी", "पीपाड़ शहर") keeps it, joined as
// the desk writes it (#हिंडौनसिटी) in the post; the card spells it as the copy does ("हिंडौन सिटी"). Real files of 18 Dec.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PlaceBook, composeBreaking, isRajasthanStory, parseBreaking, parseHandleRules, parseHashtagNormalise, parsePartyHandles, parsePlacesData,
  parseReporterHandles, parseSubjectHandles, pickReporter, slotFromTags,
} from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const rules = parseHandleRules(cfg("district-handles.json"));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));
const opts = {
  subjects: parseSubjectHandles(cfg("subject-handles.json")), reporters, parties: parsePartyHandles(cfg("party-handles.json")),
  normaliser: parseHashtagNormalise(cfg("hashtag-normalise.json"), undefined, book.districts.map((d) => d.tag)),
};
function draft(name: string, lines: string[]) {
  const p = parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
  const slot = slotFromTags(p.tags);
  const rajasthan = isRajasthanStory(book, p.district, p.tags, [p.headline, ...p.points], pickReporter(slot.reporterToken, reporters).match?.districts);
  return composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode }, rules, book, opts);
}
const line1 = (d: { bodyText: string }) => d.bodyText.split("\n")[0]!;
const STORY = ["अतिक्रमणों पर चला नगर परिषद का पीला पंजा", "कार्रवाई में कच्चे-पक्के अतिक्रमण ध्वस्त"];

describe("the city word stays in the town's tag and on the card", () => {
  it.each([
    ["करौली के हिण्डौन सिटी से खबर", "BTN_RJ_BREAKING_1063_18dec_MS_CONTROL_Kro3_big.txt", "#Karauli #हिंडौनसिटी: ", "हिण्डौन सिटी"],
    ["हिंडौन सिटी से खबर", "BTN_RJ_BREAKING_1064_18dec_MS_CONTROL_Kro3_big.txt", "#Karauli #हिंडौनसिटी: ", "हिंडौन सिटी"],
    ["कुचामन सिटी से खबर", "BTN_RJ_BREAKING_1065_18dec_MS_CONTROL_Ngr8_big.txt", "#Didwana #कुचामनसिटी: ", "कुचामन सिटी"],
    ["नागौर के मेड़ता सिटी से खबर", "BTN_RJ_BREAKING_1013_24NOV_MS_CONTROL_Ngr8_big.txt", "#Nagaur #मेड़तासिटी: ", "मेड़ता सिटी"],
    ["जोधपुर के पीपाड़ शहर से खबर", "BTN_RJ_BREAKING_1066_18dec_MS_CONTROL_Jdr1_big.txt", "#Jodhpur #पीपाड़शहर: ", "पीपाड़ शहर"],
  ])("%s", (place, file, lead, card) => {
    const d = draft(file, [place, ...STORY]);
    expect(line1(d).startsWith(lead)).toBe(true);
    expect(d.headingPlace.card).toBe(card);
  });

  it("the plain town (no city word) is as it was: #हिंडौन, #कुचामन, #मेड़ता", () => {
    expect(line1(draft("BTN_RJ_BREAKING_1067_18dec_MS_CONTROL_Kro3_big.txt", ["करौली के हिंडौन से खबर", ...STORY])).startsWith("#Karauli #हिंडौन: ")).toBe(true);
    expect(line1(draft("BTN_RJ_BREAKING_1068_18dec_MS_CONTROL_Ngr8_big.txt", ["नागौर के मेड़ता से खबर", ...STORY])).startsWith("#Nagaur #मेड़ता: ")).toBe(true);
  });

  it("a tag the desk typed either way still reads as the same town", () => {
    expect(book.hashtag("हिंडौन")?.districts[0]?.name).toBe("Karauli");
    expect(book.hashtag("हिंडौनसिटी")?.districts[0]?.name).toBe("Karauli");
    expect(book.hashtag("कुचामनसिटी")?.districts[0]?.name).toBe("Didwana-Kuchaman");
  });
});
