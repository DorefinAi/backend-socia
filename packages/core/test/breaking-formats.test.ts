// Owner, 1 Dec 2026: file formats the desk changes without code (breaking-formats.json), the "जयपुर।" dateline and the
// format watchdog (odd_format).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORMATS, PlaceBook, RESERVED_FILE_WORDS, fileTags, isSkipLine, parseBreaking, parseBreakingFormats, parsePlacesData } from "../src";

const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(json("../../../apps/worker/config/rajasthan-places.json")));
const shipped = parseBreakingFormats(json("../../../apps/worker/config/breaking-formats.json"));

describe("breaking-formats.json", () => {
  it("the shipped file loads with no problem", () => {
    const problems: string[] = [];
    parseBreakingFormats(json("../../../apps/worker/config/breaking-formats.json"), (m) => problems.push(m));
    expect(problems).toEqual([]);
    expect([...shipped.hiddenTags].sort()).toEqual(["BLAST", "FASH", "FLASH"]);
  });

  it("no settings file: FLASH and BLAST hidden, nothing extra skipped", () => {
    expect(DEFAULT_FORMATS.skipLines).toEqual([]);
    expect([...DEFAULT_FORMATS.hiddenTags]).toEqual(["FLASH", "FASH", "BLAST"]);
  });

  it("a new tag word is a tag, never the reporter's name; hidden tags stay out of the labels", () => {
    const name = "BTN_RJ_BREAKING_6012_1DEC_US_CONTROL_NWS_NEWDESK_FLASH_BIG.txt";
    expect(fileTags(name, book.codes)).toMatchObject({ reporter: "NEWDESK", other: ["NWS", "FLASH"], labels: ["NWS"] });
    const formats = parseBreakingFormats({ tags: { add: ["newdesk"] } });
    expect(fileTags(name, book.codes, formats)).toMatchObject({ reporter: null, other: ["NWS", "NEWDESK", "FLASH"], labels: ["NWS", "NEWDESK"] });
  });

  it("rejects a bad entry alone and says why", () => {
    const problems: string[] = [];
    const f = parseBreakingFormats({
      tags: { add: ["OK", "two words", 7] },
      skipLines: [
        { pattern: ".*", example: "x" }, // matches an empty line
        { pattern: "(", example: "(" }, // does not compile
        { pattern: "^HOLD$", example: "WAIT" }, // misses its own example
        { pattern: "^HOLD$", example: "hold" },
      ],
    }, (m) => problems.push(m));
    expect([...f.tagWords]).toEqual(["OK"]);
    expect(f.skipLines).toHaveLength(1);
    expect(problems).toHaveLength(5);
  });

  it("takes the desk's \"2 TIME BIG ONLY\" note off; the headline is the next line", () => {
    const name = "btn_rj_breaking_30Nov_vks_1511_control_Ravi_udr_big_breaking.txt";
    const text = `${name.replace(/\.txt$/, "")}\n2 TIME BIG ONLY\nउदयपुर\nसुखेर थाने पर भाजपा नेताओं का जमावड़ा\nपुलिस पर लगाए आरोप\n`;
    expect(parseBreaking(text, name, book).headline).toBe("2 TIME BIG ONLY");
    const s = parseBreaking(text, name, book, shipped);
    expect(s.headline).toBe("सुखेर थाने पर भाजपा नेताओं का जमावड़ा");
    expect(s.district).toBe("Udaipur");
    expect(s.needsCheck).toContain("desk_note");
    expect(s.needsCheck).not.toContain("text_changed");
  });
});

describe("a dateline ending in a danda (owner, 1 Dec 2026)", () => {
  const name = "BTN_RJ_BREAKING_01DEC_2707_AM_CONTROL_ControlRoom_BIG_.txt";
  it("\"जयपुर।\" is the dateline, the next line the headline", () => {
    const text = `${name.replace(/\.txt$/, "")}\n\nजयपुर।\nआज बेंगलुरु से जयपुर की Flight Cancel\nAkasa Air की बेंगलुरु से जयपुर Flight हुई Cancel\n`;
    const s = parseBreaking(text, name, book);
    expect(s.headline).toBe("आज बेंगलुरु से जयपुर की Flight Cancel");
    expect(s).toMatchObject({ district: "Jaipur", districtFrom: "place_line" });
    expect(s.needsCheck).toEqual([]);
  });
  it("one unknown word with a danda is a sentence, not a place", () => {
    const text = `${name.replace(/\.txt$/, "")}\n\nहादसा।\nबस पलटी, कई घायल\n`;
    expect(parseBreaking(text, name, book).headline).toBe("हादसा।");
  });
});

describe("the format watchdog (odd_format)", () => {
  const name = "BTN_RJ_BREAKING_2032_9NOV_mh_CONTROL_Jpr9.txt";
  const odd = (headlineLine: string) => parseBreaking(`${name.replace(/\.txt$/, "")}\n\n${headlineLine}\nदूसरी पंक्ति में खबर का पूरा ब्योरा\n`, name, book).needsCheck.includes("odd_format");
  it("flags a headline that is only a place, a code, or a piece of the file name", () => {
    expect(odd("जमवारामगढ़:")).toBe(true);
    expect(odd("SOMEONE_BIG")).toBe(true);
    expect(odd("btn_rj_breaking_7903_yn_19NOV_control_tv_big_full_screen_7903_अभिनेता सैफ अली खान को धमकी")).toBe(true);
  });
  it("leaves real headlines alone, English ones included", () => {
    expect(odd("जमवारामगढ़ में सड़क हादसा, दो घायल")).toBe(false);
    expect(odd("Run for zero hunger !")).toBe(false);
    expect(odd("WELCOME BACK !")).toBe(false);
    expect(odd("जयपुर में बड़ी कार्रवाई")).toBe(false);
  });
});

describe("the settings file cannot do harm by mistake (review, 1 Dec 2026)", () => {
  it("a pattern is matched against the whole line, never a word inside it", () => {
    const f = parseBreakingFormats({ skipLines: [{ pattern: "ONLY", example: "only" }] });
    const name = "BTN_RJ_BREAKING_2032_9NOV_mh_CONTROL_Jpr9.txt";
    const s = parseBreaking(`${name.replace(/\.txt$/, "")}\n\nONLY\nजयपुर में Only One प्रदर्शनी शुरू\nदूसरी पंक्ति\n`, name, book, f);
    expect(s.headline).toBe("जयपुर में Only One प्रदर्शनी शुरू");
  });
  it("a long line is never a desk note", () => {
    const f = parseBreakingFormats({ skipLines: [{ pattern: "[A-Z]+", example: "HOLD" }] });
    expect(isSkipLine("HOLD", f)).toBe(true);
    expect(isSkipLine("A".repeat(200), f)).toBe(false);
  });
  it("a word the file name already reads is never made a tag", () => {
    const problems: string[] = [];
    const f = parseBreakingFormats({ tags: { add: ["JPR", "US", "BIG", "NEWDESK"] } }, (m) => problems.push(m), [...RESERVED_FILE_WORDS, ...Object.keys(book.codes)]);
    expect([...f.tagWords]).toEqual(["NEWDESK"]);
    expect(problems).toHaveLength(3);
  });
});

describe("MS is a desk code (owner, 1 Dec 2026)", () => {
  it("\"MS_CONTROL\" is the desk, not part of the reporter's name", () => {
    expect(fileTags("BTN_RJ_BREAKING_1002_1dec_MS_CONTROL_rajeev_big.txt", book.codes)).toMatchObject({ desk: "MS", reporter: "RAJEEV" });
  });
});
