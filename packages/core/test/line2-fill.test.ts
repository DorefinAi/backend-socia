// Owner, 1 Dec 2026: a line 2 that came out under 15 words takes more whole points until it has 16 (b10)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINE2_FILL_WORDS, PlaceBook, assemblePostText, composeBreaking, fillLine2, line2Words, parseHandleRules, parsePlacesData, xLen } from "../src";

const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(json("../../../apps/worker/config/rajasthan-places.json")));
const rules = parseHandleRules(json("../../../apps/worker/config/district-handles.json"));

describe("line 2 of at least 16 words when it came out under 15", () => {
  // The परिसीमन story of 1 Dec 2026: line 2 went out with "…अजमेर-केकड़ी,ब्यावर...."
  const points = [
    "राजस्थान में ये हो सकती है नई लोकसभा सीट !",
    "नीमका थाना,डीग-भरतपुर,अजमेर-केकड़ी,ब्यावर",
    "भीलवाड़ा-शाहपुरा,जोधपुर ग्रामीण,जैसलमेर-फलोदी",
    "बाड़मेर बालोतरा,चितौड़गढ़-प्रतापगढ़,",
    "नागौर-डीडवाना-कुचामन,कोटपूतली बहरोड़",
  ];
  it("adds whole points until 16 words, within the room", () => {
    const short = "राजस्थान में ये हो सकती है नई लोकसभा सीट, नीमका थाना,डीग-भरतपुर,अजमेर-केकड़ी,ब्यावर....";
    expect(line2Words(short)).toBeLessThan(15);
    const filled = fillLine2(points, "....", 240, short);
    expect(line2Words(filled)).toBeGreaterThanOrEqual(LINE2_FILL_WORDS);
    expect(filled.startsWith("राजस्थान में ये हो सकती है नई लोकसभा सीट, नीमका थाना,डीग-भरतपुर,अजमेर-केकड़ी,ब्यावर, भीलवाड़ा-शाहपुरा")).toBe(true);
    expect(filled.endsWith("....")).toBe(true);
    expect(xLen(filled)).toBeLessThanOrEqual(240);
  });
  it("leaves a line of 15 words or more, and one with no room to grow", () => {
    const long = "एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह....";
    expect(fillLine2(points, "....", 240, long)).toBe(long);
    const short = "राजस्थान में ये हो सकती है नई लोकसभा सीट....";
    expect(fillLine2(points, "....", xLen(short), short)).toBe(short);
  });
  it("the composed post: line 2 filled, the post within X's 280", () => {
    const d = composeBreaking(
      { headline: "परिसीमन के बाद...", points, district: "Jaipur", districtFrom: "place_line", town: null, rajasthan: true, leaderPost: false },
      rules, book, {},
    );
    const line2 = d.bodyText.split("\n\n")[1] ?? "";
    expect(line2Words(line2)).toBeGreaterThanOrEqual(LINE2_FILL_WORDS);
    expect(xLen(assemblePostText(d.bodyText, d.hashtags, d.mentions))).toBeLessThanOrEqual(280);
  });
});

describe("4 Dec 2026: line 2 is about 1.5 lines on X", () => {
  it("the Ladnun story (10 words before) and the Shivraj Chouhan post (2.4 lines before) both land near 1.5 lines", async () => {
    const { line2AtWidth, xLines, LINE2_LINES } = await import("../src");
    const ladnun = line2AtWidth(["लोकसभा अध्यक्ष ओम बिरला कल राजस्थान के लाडनूं में रहेंगे", "12वें अंतरराष्ट्रीय शांति एवं अहिंसा सम्मेलन ICPNA 2026 में मुख्य अतिथि के रूप में होंगे शामिल", "जैन विश्व भारती परिसर स्थित सुधर्मा सभा में सुबह 10 बजे करेंगे सम्मेलन का उद्घाटन"], "....", 200);
    expect(ladnun.startsWith("लोकसभा अध्यक्ष ओम बिरला कल राजस्थान के लाडनूं में रहेंगे, 12वें")).toBe(true);
    expect(xLines(ladnun)).toBeGreaterThanOrEqual(LINE2_LINES.min - 0.1);
    expect(xLines(ladnun)).toBeLessThanOrEqual(LINE2_LINES.max);
    const post = line2AtWidth(["आज का दिन ऐतिहासिक भी है और अभूतपूर्व भी, आज देश की माताओं-बहनों के सपनों को नई उड़ान मिली है। आदरणीय प्रधानमंत्री नरेंद्र मोदी जी के नेतृत्व में महिला सशक्तिकरण के एक नए युग का उदय हुआ है"], "....", 200);
    expect(xLines(post)).toBeLessThanOrEqual(LINE2_LINES.max);
    expect(xLines(post)).toBeGreaterThanOrEqual(1.3);
  });
  it("never ends on a linking word, and short points go whole without dots", async () => {
    const { line2AtWidth, LINKING_WORDS } = await import("../src");
    const l = line2AtWidth(["जोधपुर जिले के 89 परीक्षा केंद्रों पर हो रही परीक्षा", "अंतिम दिन की परीक्षा को लेकर प्रशासन ने की व्यापक तैयारियां", "सुरक्षा व्यवस्था के कड़े इंतजाम किए गए"], "....", 200);
    expect(LINKING_WORDS.has(l.replace(/\.+$/, "").split(" ").at(-1)!)).toBe(false);
    expect(line2AtWidth(["पुलिस मौके पर पहुंची", "जांच शुरू"], "....", 200)).toBe("पुलिस मौके पर पहुंची, जांच शुरू");
  });
});
