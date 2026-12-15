// 15 Dec 2026: the city missing from the heading (qualified datelines, Mount Abu's spellings, Dhankya) and the Raipur that was
// tagged #Beawar. Real files of that day.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PlaceBook, parseBreaking, parsePlacesData } from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const parse = (name: string, lines: string[]) => parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
const REST = ["मंदिर और मजार के सवाल पर अलग खयाल", "दूसरी पंक्ति"];

describe("a dateline with a qualifier is a dateline", () => {
  it.each([
    ["उदयपुर ग्रामीण से खबर", "Udaipur"], ["जयपुर ग्रामीण से खबर", "Jaipur"], ["अजमेर शहर से खबर", "Ajmer"], ["कोटा सिटी", "Kota"], ["जोधपुर ग्रामीण", "Jodhpur"],
  ])("%s → %s, and the next line is the headline", (line, district) => {
    const p = parse("btn_rj_breaking_6046_15dec_us_control_UDR6_big.txt", [line, ...REST]);
    expect(p.headline).toBe(REST[0]);
    expect(p.district).toBe(district);
  });
  it("a headline that only starts with a city is still a headline", () => {
    const p = parse("BTN_RJ_BREAKING_1_15DEC_MS_CONTROL_Ravi_big.txt", ["जयपुर शहर में बारिश से जलभराव", "दूसरी पंक्ति"]);
    expect(p.headline).toBe("जयपुर शहर में बारिश से जलभराव");
  });
});

describe("Mount Abu, Dhankya, Bap", () => {
  it.each(["आबू राज", "आबूराज"])("the dateline %s is Sirohi", (line) => {
    const p = parse("BTN_RJ_BREAKING_2071_15DEC_mh_CONTROL_Kamlesh.txt", [line, "भाजपा युवा नेता को मिली जिम्मेदारी", "दूसरी पंक्ति"]);
    expect(p.district).toBe("Sirohi");
    expect(p.headline).toBe("भाजपा युवा नेता को मिली जिम्मेदारी");
  });
  it("आबूराज in a headline is Sirohi", () => {
    expect(parse("BTN_RJ_BREAKING_2060_15DEC_mh_CONTROL_Kamlesh_big_full.txt", ["आबूराज में लौटी कड़ाके की सर्दी", "दूसरी पंक्ति"]).district).toBe("Sirohi");
  });
  it("धानक्या is Jaipur and बाप is Phalodi", () => {
    expect(book.lookup("धानक्या")?.districts[0]?.name).toBe("Jaipur");
    expect(book.lookup("बाप")?.districts[0]?.name).toBe("Phalodi");
  });
});

describe("a town that is also a bigger place elsewhere needs backing", () => {
  const TV = "BTN_RJ_BREAKING_2323_15DEC_VT_CONTROL_tv_BIG_full.txt";
  it("the TV desk's 'रायपुर' (Chhattisgarh) gets no district and is flagged", () => {
    const p = parse(TV, ["रायपुर", "विधानसभा में तोड़फोड़ मामले में सरकार का बड़ा प्रशासनिक एक्शन", "रायपुर कलेक्टर गौरव कुमार सिंह और ग्रामीण SP हटाए गए, Naxal Operation के ADG को भी"]);
    expect(p.district).toBeNull();
    expect(p.town).toBeNull();
    expect(p.headline).toBe("विधानसभा में तोड़फोड़ मामले में सरकार का बड़ा प्रशासनिक एक्शन");
    expect(p.needsCheck).toContain("town_ambiguous");
  });
  it("the same place line backed by the copy saying राजस्थान or naming another Rajasthan place keeps Beawar", () => {
    expect(parse(TV, ["रायपुर", "राजस्थान में पंचायत समिति का चुनाव", "दूसरी पंक्ति"]).district).toBe("Beawar");
    expect(parse(TV, ["रायपुर", "ब्यावर कलेक्टर ने दिए निर्देश", "दूसरी पंक्ति"]).district).toBe("Beawar");
  });
  it("a place line that names its district ('ब्यावर के रायपुर') is backed", () => {
    expect(parse(TV, ["ब्यावर के रायपुर से खबर", "नई सड़क का उद्घाटन", "दूसरी पंक्ति"]).district).toBe("Beawar");
  });
  it("a Rajasthan reporter's file backs the town: a Pali reporter's रायपुर, a Sikar reporter's पाटन", () => {
    expect(parse("BTN_RJ_BREAKING_2081_27NOV_mh_CONTROL_Pal3_big.txt", ["रायपुर", "कांग्रेस से हीना बानो बनी रायपुर पंचायत समिति की प्रधान", "दूसरी पंक्ति"]).district).toBe("Beawar");
    expect(parse("BTN_RJ_BREAKING_2358_12DEC_VT_CONTROL_HUKAM_BIG.txt", ["पाटन", "हसामपुर में मकान तोड़कर घर में घुसा बेकाबू डंपर", "दूसरी पंक्ति"]).district).toBe("Sikar");
  });
  it("a TV-desk story naming रामगढ़ in Jharkhand is not Alwar's", () => {
    const p = parse("BTN_RJ_BREAKING_2328_29NOV_VT_CONTROL_TV_BIG_FULL.txt", ["झारखंड के रामगढ़ में भीषण सड़क हादसा", "कई लोगों की मौत", "दूसरी पंक्ति"]);
    expect(p.district).toBeNull();
  });
  it("'कोटा ग्रामीण के इटावा' on a TV-desk file is Kota's (another Rajasthan place in the copy)", () => {
    expect(parse(TV, ["इटावा", "कोटा ग्रामीण के इटावा में नाकाबंदी के दौरान पुलिस की कार्रवाई", "दूसरी पंक्ति"]).district).toBe("Kota");
  });
});
