// The district check on the real places directory (apps/worker/config/rajasthan-places.json)
import { describe, expect, it } from "vitest";
import { XvTerms, xvLoadDirectory } from "../src/compose/compose";
import { xvCanonicalDistrict, xvLatinKey, xvNormaliseDistrict, xvRomanise } from "../src/headline/district";
import { xvTarget } from "../training/pairs";

const dir = xvLoadDirectory();
const { places, otherStates } = dir;
const fix = (district: string, screen: { bar?: string[]; other?: string[] } = {}, more: { placeHindi?: string; state?: string } = {}) =>
  xvNormaliseDistrict({ district, placeHindi: more.placeHindi ?? "", state: more.state ?? "Rajasthan" }, { bar: screen.bar ?? [], other: screen.other ?? [] }, places, otherStates);

describe("romanised names", () => {
  it("writes Hindi names as the desk spells them in English", () => {
    expect(["हिंडोली", "नवलगढ़", "किशनगढ़", "झुंझुनूं", "खेतड़ी", "सवाई माधोपुर"].map(xvRomanise)).toEqual(["hindoli", "navalgarh", "kishangarh", "jhunjhunu", "khetri", "savai madhopur"]);
  });

  it("folds spelling variants in the compared key", () => {
    expect(xvLatinKey("Sawai Madhopur")).toBe(xvLatinKey("savai madhopur"));
    expect(xvLatinKey("Chomu")).toBe(xvLatinKey(xvRomanise("चौमू")));
  });
});

describe("xvCanonicalDistrict", () => {
  it("gives the canonical tag for an exact name, any case or spacing, or a part of a two-part tag", () => {
    expect(xvCanonicalDistrict("jaipur", places)).toEqual({ tag: "Jaipur", how: "exact" });
    expect(xvCanonicalDistrict("Sawai Madhopur", places)?.tag).toBe("SawaiMadhopur");
    expect(xvCanonicalDistrict("Sri Ganganagar", places)?.tag).toBe("SriGanganagar");
    expect(xvCanonicalDistrict("Kotputli", places)?.tag).toBe("KotputliBehror");
    expect(xvCanonicalDistrict("Jaipur Rural", places)?.tag).toBe("Jaipur");
  });

  it("fixes a spelling slip (Jhunjunu -> Jhunjhunu) but not a different name that starts differently", () => {
    expect(xvCanonicalDistrict("Jhunjunu", places)).toEqual({ tag: "Jhunjhunu", how: "spelling" });
    expect(xvCanonicalDistrict("Chittaurgarh", places)?.tag).toBe("Chittorgarh");
    // "Raipur" is 0.83 like "Jaipur": a town of Beawar, never Jaipur misspelt
    expect(xvCanonicalDistrict("Raipur", places)?.tag).not.toBe("Jaipur");
  });

  it("gives a town's or tehsil's district (Hindoli -> Bundi), in Latin or Hindi", () => {
    expect(xvCanonicalDistrict("Hindoli", places)).toEqual({ tag: "Bundi", how: "town" });
    expect(xvCanonicalDistrict("हिंडोली", places)).toEqual({ tag: "Bundi", how: "town" });
    expect(xvCanonicalDistrict("Bhiwadi", places)?.tag).toBe("KhairthalTijara");
    // A town close to a district's spelling goes to the closer one
    expect(xvCanonicalDistrict("Bilara", places)?.tag).toBe("Jodhpur");
  });

  it("places nothing outside Rajasthan", () => {
    for (const n of ["Delhi", "Gurugram", "Bhopal", "Lucknow", "Mumbai", "Rajasthan", "x"]) expect(xvCanonicalDistrict(n, places)).toBeNull();
  });

  it("reads the desk's tags exactly, without guessing", () => {
    expect(xvCanonicalDistrict("Jhunjunu", places, false)).toBeNull();
    expect(xvCanonicalDistrict("Hindoli", places, false)).toBeNull();
    expect(xvCanonicalDistrict("Sawai Madhopur", places, false)?.tag).toBe("SawaiMadhopur");
  });
});

describe("xvNormaliseDistrict", () => {
  it("normalises the model's district: exact, misspelt, a tehsil", () => {
    expect(fix("Jaipur")).toEqual({ district: "Jaipur", how: "exact" });
    expect(fix("Jhunjunu")).toEqual({ district: "Jhunjhunu", how: "spelling" });
    expect(fix("Hindoli")).toEqual({ district: "Bundi", how: "town" });
  });

  it("leaves a district it cannot place blank, never guessing from the screen instead", () => {
    expect(fix("Delhi", { bar: ["जयपुर में बैठक"] })).toEqual({ district: "", how: "unknown" });
  });

  it("fills a blank from the model's place, then the place tag, then the bar (the 5 Jaipur blanks)", () => {
    expect(fix("", {}, { placeHindi: "खेतड़ी" })).toEqual({ district: "Jhunjhunu", how: "place" });
    // The place tag comes before the bar
    expect(fix("", { other: ["जयपुर से LIVE", "मुख्यमंत्री भजनलाल शर्मा का बयान"], bar: ["कोटा के लिए नई योजना"] })).toEqual({ district: "Jaipur", how: "screen" });
    expect(fix("", { bar: ["मुख्यमंत्री ने जयपुर में किया उद्घाटन"] })).toEqual({ district: "Jaipur", how: "screen" });
    // "Rajasthan" as the district is no district claimed
    expect(fix("Rajasthan", { bar: ["जयपुर में धरना"] }).district).toBe("Jaipur");
  });

  it("reads a town only from a place tag, and the bar only when it names one district by its own name", () => {
    expect(fix("", { other: ["निवाई से LIVE"] })).toEqual({ district: "Tonk", how: "screen" });
    // रामगढ़ is Alwar's in the directory, but रामगढ़ विषधारी is Bundi's: a town on the bar is not read
    expect(fix("", { bar: ["रामगढ़ विषधारी सड़क चौड़ीकरण पर आपत्ति"] })).toEqual({ district: "", how: "none" });
    expect(fix("", { bar: ["कोटा में बारिश", "कोटा के लिए नई योजना"] })).toEqual({ district: "Kota", how: "screen" });
  });

  it("skips a screen naming two districts, and a line naming another state", () => {
    expect(fix("", { bar: ["जयपुर से अजमेर तक लंबा जाम", "कोटा में बारिश"] })).toEqual({ district: "", how: "none" });
    expect(fix("", { other: ["दिल्ली से LIVE"], bar: ["दिल्ली में जयपुर के सांसद का धरना"] })).toEqual({ district: "", how: "none" });
  });

  it("keeps a story outside Rajasthan blank", () => {
    expect(fix("", { bar: ["जयपुर के कलाकार"] }, { state: "Delhi" })).toEqual({ district: "", how: "outside" });
    expect(fix("", { bar: ["जयपुर के कलाकार"] }, { placeHindi: "दिल्ली", state: "" })).toEqual({ district: "", how: "outside" });
    expect(fix("", { bar: ["संसद में बहस"] })).toEqual({ district: "", how: "none" });
  });

  it("works without the other states list or the Hindi names (a bare directory)", () => {
    const bare = [{ tag: "Kota", terms: new XvTerms(["कोटा", "Kota"]) }];
    expect(xvNormaliseDistrict({ district: "kota", placeHindi: "", state: "" }, { bar: [], other: [] }, bare)).toEqual({ district: "Kota", how: "exact" });
    expect(xvNormaliseDistrict({ district: "", placeHindi: "", state: "" }, { bar: ["कोटा में हादसा"], other: [] }, bare)).toEqual({ district: "Kota", how: "screen" });
  });
});

describe("the desk's district uses the same canonical names", () => {
  it("reads spaced and part names as the canonical tag", () => {
    expect(xvTarget("नहर में गिरी कार, दो लोगों को बचाया गया | Sri Ganganagar News", places).district).toBe("SriGanganagar");
    expect(xvTarget("खेत में मिला पैंथर, वन विभाग की टीम मौके पर | Didwana News", places).district).toBe("DidwanaKuchaman");
    expect(xvTarget("रणथंभौर में बाघ की साइटिंग से पर्यटक रोमांचित | Sawai Madhopur", places).district).toBe("SawaiMadhopur");
    expect(xvTarget("खेतड़ी में खनन माफिया पर बड़ी कार्रवाई | Jhunjhunu News", places).district).toBe("Jhunjhunu");
    expect(xvTarget("दिल्ली में बड़ी बैठक हुई आज | Delhi News", places)).toMatchObject({ district: "", state: "Delhi" });
  });
});
