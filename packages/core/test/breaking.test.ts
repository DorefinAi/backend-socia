// Phase 1: breaking file names, folders, the parser, the composer and the handle rules, on small fixtures
// made from real files (reporter names replaced by placeholders).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CATEGORY_SEED_RULES, EMPTY_HANDLE_RULES, LINKING_WORDS, PlaceBook, actingAgents, assemblePostText, composeBreaking, daysToScan, dayFolderName,
  fileTags, fromNationalDesk, nationalWithoutPlace, hashtagGazetteer, isBreakingFileName, matchDayFolder, matchMonthFolder, parseBreaking, parseHandleRules,
  parsePlacesData, parseSubjectHandles, phaseFeatures, phaseFrom, pickCategoryTags, pickHandles, xLen,
  breakingDots, crispPoints, plainHeadline, BREAKING_BODY_FLOOR, BREAKING_BODY_MAX, BREAKING_BODY_MIN, BREAKING_POST_MAX,
} from "../src";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/breaking/${name}`, import.meta.url), "utf8");
const json = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(json("../../../apps/worker/config/rajasthan-places.json")));
const rules = parseHandleRules(json("../../../apps/worker/config/district-handles.json"));
/** The org's topic rules as the category seed installs them */
const topics = hashtagGazetteer(
  CATEGORY_SEED_RULES.map((r, i) => ({
    id: `seed${i}`, matchType: "entity" as const, name: r.name, aliases: [...r.aliases], hashtagLatin: r.tag, hashtagDevanagari: null,
    priority: r.priority, negativePhrases: [...(r.negativePhrases ?? [])],
  })),
);
const parse = (name: string) => parseBreaking(fixture(name), name, book);
const post = (name: string) => {
  const s = parse(name);
  const d = composeBreaking(s, rules, book, { topics });
  return { s, d, text: assemblePostText(d.bodyText, d.hashtags, d.mentions) };
};

describe("breaking file names", () => {
  it("takes BREAKING .txt files only", () => {
    expect(isBreakingFileName("BTN_RAJ_BREAKING_1300_29OCT_NDR_X_BIG.txt")).toBe(true);
    expect(isBreakingFileName("btn_rj_breaking_29Oct_vks_1501_control_KTA4_big_breaking_full.txt")).toBe(true);
    expect(isBreakingFileName("दbtn_rj_breaking_1_29OCT.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RAJ_SCROLL_1_29OCT_NDR_SET.txt")).toBe(false);
    // The national flash is taken too (owner, 15 Nov 2026)
    expect(isBreakingFileName("nat_flash_rj_breaking_601_bps_29OCT_control_TV_BIG.txt")).toBe(true);
    expect(isBreakingFileName("nat_fash_rj_breaking_602.txt")).toBe(true);
    expect(isBreakingFileName("दnat_flash_rj_breaking_603.txt")).toBe(true);
    expect(isBreakingFileName("nat_flash_rj_scroll_604.txt")).toBe(false);
    // The TV's full-screen BLAST items stay off the desk (owner, 20 Nov 2026); only BLAST as a word of the name
    expect(isBreakingFileName("BTN_RJ_BREAKING_2401_19NOV_VT_CONTROL_PHOTO_BIG_BREAK_FULL_SCREEN_6_30PM_BLAST.txt")).toBe(false);
    expect(isBreakingFileName("btn_rj_breaking_7001_20nov_blast_big.txt")).toBe(false);
    expect(isBreakingFileName("BTN_RJ_BREAKING_2402_19NOV_VT_CONTROL_BLASTER_big.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RAJ_BREAKING_1.odt")).toBe(false);
    expect(isBreakingFileName("BTN_RJ_BRAKING_2001_29OCT.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RJ_BREKING_2001_29OCT.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RJ_BREAK_2001_29OCT.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RJ_BREAK_SCROLL_29OCT.txt")).toBe(false);
    expect(isBreakingFileName("a.txtbtn_rj_breaking_2.txt")).toBe(false);
  });

  it("takes a SCROLL file only when BIG is a word of its name (owner, 29 Nov 2026: BIG Breaking only)", () => {
    // The four of 29 Nov
    for (const n of ["BTN_RJ_SCROLL_1_29NOV_MS_CONTROL_Narpaat_big", "BTN_RJ_SCROLL_2_29NOV_MS_CONTROL_Jagdish_big", "BTN_RJ_SCROLL_3_29NOV_MS_CONTROL_Tok5_big", "BTN_RJ_SCROLL_4_29NOV_MS_CONTROL_SANJAY_big"]) {
      expect(isBreakingFileName(`${n}.txt`), n).toBe(true);
      expect(fileTags(`${n}.txt`, book.codes).big, n).toBe(true);
    }
    expect(isBreakingFileName("btn_rj_scroll_9_29nov_ms_control_big_full.txt")).toBe(true);
    // Plain SCROLL files of the same day stay out
    for (const n of ["BTN_RJ_SCROLL_10_29NOV_MS_CONTROL_ASHISH", "BTN_RJ_SCROLL_7_29NOV_MS_CONTROL_Tok5", "BTN_RJ_SCROLL_15_29NOV_MS_CONTROL_KTA-", "BTN_RJ_SCROLL_mh_29NOV_Control_1_pal12", "btn_rj_scroll_29nov_us_control_marketing"]) {
      expect(isBreakingFileName(`${n}.txt`), n).toBe(false);
    }
    // BIG inside a word is not BIG; BLAST, a double name and a non-.txt file stay out
    expect(isBreakingFileName("BTN_RJ_SCROLL_5_29NOV_MS_CONTROL_BIGHA.txt")).toBe(false);
    expect(isBreakingFileName("BTN_RJ_SCROLL_6_29NOV_MS_CONTROL_BLAST_big.txt")).toBe(false);
    expect(isBreakingFileName("a.txtBTN_RJ_SCROLL_6_29NOV_big.txt")).toBe(false);
    expect(isBreakingFileName("BTN_RJ_SCROLL_6_29NOV_big.odt")).toBe(false);
    // SCROLL is never read as the reporter's name; Tok5 is Tonk
    expect(fileTags("BTN_RJ_SCROLL_3_29NOV_MS_CONTROL_Tok5_big.txt", book.codes)).toMatchObject({ big: true, district: "Tonk", districtCode: "TOK" });
    expect(fileTags("BTN_RJ_SCROLL_2_29NOV_MS_CONTROL_Jagdish_big.txt", book.codes).reporter).not.toMatch(/SCROLL/);
  });

  it("takes the desk's typos of BREAKING and SCROLL (owner, 29 Nov 2026); a SCROLL typo still needs BIG", () => {
    // Real names that were left out: BRENG, BRTEAKING, BREAING
    for (const n of ["btn_rj_breng_603_bps_30JAN_control_RAJ3_BIG", "BTN_RAJ_BRTEAKING_1306_17JULY_NDR_CONTROLL_CM_SHUBHAM_BIG_FULL", "BTN_RJ_BREAING_2210_5JAN_mh_CONTROL_JPR3_BIG"]) {
      expect(isBreakingFileName(`${n}.txt`), n).toBe(true);
      expect(fileTags(`${n}.txt`, book.codes).reporter ?? "", n).not.toMatch(/BRENG|BRTEAKING|BREAING/);
    }
    expect(fileTags("btn_rj_breng_625_bps_30JAN_control_Tok5_CM_BIG.txt", book.codes)).toMatchObject({ big: true, district: "Tonk", desk: "BPS" });
    // "S" for SCROLL straight after BTN_RJ: in with BIG (BIG Breaking), else out
    expect(isBreakingFileName("BTN_RJ_S_1038_23NOV_MS_CONTROL_Hans_big.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RJ_S_1040_23NOV_MS_CONTROL_Hun1_big_FULL.txt")).toBe(true);
    expect(isBreakingFileName("BTN_RJ_S_1045_23NOV_MS_CONTROL_Hans.txt")).toBe(false);
    // SCROLL typos without BIG stay out, as plain SCROLL does
    for (const n of ["btn_rj_scrol_23aug_yn_control_1", "btn_rj_scollset_10feb_us_control_1", "BTN_RAJ_SCRPLL_1_2JAN_NDR_CONTROLL_SET", "BTN_RJ_SCOOL_13JUNE_VT_CONTROL_SET_1", "BTN_RAJ_SROLL_8_18JUN_NDR_SET", "BTN_RJ_SCOLL_2MAY_US_CONTROL_MARKETING"]) {
      expect(isBreakingFileName(`${n}.txt`), n).toBe(false);
    }
    expect(isBreakingFileName("BTN_RJ_SCOLL_3_2MAY_US_CONTROL_big.txt")).toBe(true);
    // An S elsewhere in the name is not SCROLL: a plain BREAKING file stays a breaking file
    expect(isBreakingFileName("BTN_RJ_BREAKING_2001_29NOV_S_CONTROL.txt")).toBe(true);
    // Names that are not stories still stay out
    for (const n of ["v.txt", "KAMAL.txt", "New Text Document.txt", "TV_WEB_DB_BIG_FULL.txt"]) expect(isBreakingFileName(n), n).toBe(false);
  });

  it("reads a BIG SCROLL file like a breaking file", () => {
    const name = "BTN_RJ_SCROLL_3_29NOV_MS_CONTROL_Tok5_big.txt";
    const { s, d, text } = post(name);
    expect(s.headline).toBe("निवाई में मुस्लिम मंसूरी तेली समाज की बैठक हुई");
    expect(s.headline).not.toMatch(/SCROLL|BTN/i);
    expect(s.points.length).toBeGreaterThan(3);
    expect(d.bodyText.split("\n")[0]).toMatch(/^#Tonk\b/);
    expect(text).not.toMatch(/SCROLL|BTN_/i);
  });

  it("drops a \"RAJEEV_BIG\" line typed above the file-name line (owner, 30 Nov 2026)", () => {
    const name = "BTN_RAJ_BREAKING_1345_30NOV_NDR_RAJEEV_BIG.txt";
    const { s, d, text } = post(name);
    expect(s.headline).toBe("सरकारी जमीन पर अतिक्रमण को लेकर हाईकोर्ट का अहम आदेश");
    expect(s.district).toBe("Jodhpur");
    expect(s.points[0]).toBe("डूंगरपुर में सार्वजनिक भूमि पर अवैध कब्जे का मामला");
    expect(s.needsCheck).toEqual([]);
    expect(d.bodyText.split("\n")[0]).toBe("#Jodhpur: सरकारी जमीन पर अतिक्रमण को लेकर हाईकोर्ट का अहम आदेश");
    expect(text).not.toMatch(/RAJEEV_BIG|BTN_/i);
  });

  it("keeps a Latin first line that is not the file name's own words", () => {
    const name = "BTN_RJ_BREAKING_2001_29NOV_mh_CONTROL_Vikas_big_cm_full.txt";
    // An English headline above the file-name line, and a code-like line whose words are not in the file name
    for (const first of ["Run for zero hunger....!", "TIME_ONLY"]) {
      const s = parseBreaking(`${first}\n\n${name.replace(/\.txt$/, "")}\n\nवेदांता पिंकसिटी हाफ मैराथन 2026 में दौड़े हजारों लोग\n`, name, book);
      expect(s.headline).toBe(first);
    }
    // The file name's words, but no file-name line after them: the line stays
    const s = parseBreaking(`Vikas_big\nवेदांता पिंकसिटी हाफ मैराथन 2026 में दौड़े हजारों लोग\n`, name, book);
    expect(s.headline).toBe("Vikas_big");
  });

  it("reads the tags in any order and case", () => {
    expect(fileTags("BTN_RAJ_BREAKING_1303_29OCT_NDR_Reporter_BIG_FULL.txt", book.codes)).toMatchObject({
      big: true, full: true, update: false, desk: "NDR", reporter: "REPORTER", date: "29OCT", districtCode: null,
    });
    expect(fileTags("btn_rj_breaking_29Oct_vks_1501_control_KTA4_big_breaking_full.txt", book.codes)).toMatchObject({ districtCode: "KTA", district: "Kota", desk: "VKS", big: true, full: true });
    expect(fileTags("BTN_RJ_BREAKING_6006_29OCT_US_CONTROLL_Name_dl_big.txt", book.codes)).toMatchObject({ district: "Delhi", desk: "US", reporter: "NAME" });
    expect(fileTags("BTN_RJ_BREAKING_29OCT_2725_AM_CONTROL_PRG5_BIG_UPDATE_.txt", book.codes)).toMatchObject({ district: "Pratapgarh", update: true, desk: "AM" });
    expect(fileTags("x_18SPET_KARARI_EXCLUSIVE_PHOTO_WEB_TV.txt", book.codes)).toMatchObject({ date: "18SPET", exclusive: true, photo: true, web: true, tv: true, other: ["KARARI"] });
  });

  it("treats VIS as an Assembly marker, not part of the reporter token", () => {
    expect(fileTags("BTN_RJ_BREAKING_2090_14DEC_mh_CONTROL_yogesh_vis_big.txt", book.codes)).toMatchObject({
      reporter: "YOGESH", desk: "MH", big: true, vidhanSabha: true,
    });
  });

  it("reads the national flash as national, never as a reporter called NAT FLASH", () => {
    const real = fileTags("nat_flash_rj_breaking_604_bps_01NOV_control_TV_BIG_FULL.txt", book.codes);
    expect(real).toMatchObject({ reporter: null, desk: "BPS", big: true, full: true, tv: true, other: ["NAT", "FLASH"] });
    expect(fileTags("nat_fash_rj_breaking_602.txt", book.codes)).toMatchObject({ reporter: null, other: ["NAT", "FASH"] });
    expect(fromNationalDesk(real)).toBe(true);
    expect(fromNationalDesk(fileTags("BTN_RJ_BREAKING_6810_VG_02NOV_CONTROL_NWS_BIG.txt", book.codes))).toBe(true);
    expect(fromNationalDesk(fileTags("BTN_RAJ_BREAKING_1303_29OCT_NDR_Reporter_BIG.txt", book.codes))).toBe(false);
    expect(fromNationalDesk(null)).toBe(false);
    // A real national flash (01 Nov, Delhi rally): national, so no "no district" check and no Rajasthan brand
    const s = parseBreaking(
      "nat_flash_rj_breaking_604_bps_01NOV_control_TV_BIG_FULL\n\nरामलीला मैदान में INDIA गठबंधन की रैली\nदेश बचाने के लिए लड़ाई लड़नी पड़ रही- तेजस्वी\n",
      "nat_flash_rj_breaking_604_bps_01NOV_control_TV_BIG_FULL.txt",
      book,
    );
    expect(s.headline).toBe("रामलीला मैदान में INDIA गठबंधन की रैली");
    expect(s.needsCheck).not.toContain("no_district");
    expect(s.rajasthan).toBe(false);
  });

  it("rule b (owner 17 Nov): a national flash with a Rajasthan place keeps it and is Rajasthan news, like a BTN file", () => {
    const text = "जयपुर: केंद्रीय मंत्री का दौरा\nकई कार्यक्रमों में शामिल होंगे\n";
    const flash = parseBreaking(text, "nat_flash_rj_breaking_750_bps_15NOV_control_TV_BIG.txt", book);
    expect(flash).toMatchObject({ district: "Jaipur", rajasthan: true });
    const btn = parseBreaking(text, "BTN_RJ_BREAKING_750_15NOV_US_CONTROL_big.txt", book);
    expect(btn).toMatchObject({ district: "Jaipur", rajasthan: true });
    // A non-Rajasthan place (Delhi): national
    expect(parseBreaking("दिल्ली: संसद का सत्र शुरू\nविपक्ष का हंगामा\n", "nat_flash_rj_breaking_751.txt", book)).toMatchObject({ rajasthan: false });
  });

  it("rule b with no place: राजस्थान, then another state, then a Delhi reporter, then no reporter decide; a Rajasthan reporter's flash is Rajasthan", () => {
    const flash = (reporter: string | null) => fileTags(`nat_flash_rj_breaking_9940_yn_16NOV_control_${reporter ?? "TV"}_big.txt`, book.codes);
    const nat = (text: string, reporter: string | null, districts?: string[]) => nationalWithoutPlace(flash(reporter), text, book, districts);
    // A Jaipur reporter's flash with no place (16 Nov: the desk added #Jaipur and #RajasthanWithFirstIndia)
    expect(nat("चाकसू थाना पुलिस की कार्रवाई । मादक पदार्थ तस्कर गिरफ्तार", "satya")).toBe(false);
    // Another state named: national ("हरीश मीणा महाराष्ट्र दौरे पर")
    expect(nat("कांग्रेस सांसद महाराष्ट्र दौरे पर", "naresh")).toBe(true);
    // ...unless it says राजस्थान too (an RCA team playing Gujarat)
    expect(nat("राजस्थान की टीम ने गुजरात को हराया", "dinesh_kasana")).toBe(false);
    // The Delhi correspondent (roster districts ["Delhi"]), no place in the text (COP31): national
    expect(nat("भूपेंद्र यादव ने COP31 में की मुलाकात", "ashvini", ["Delhi"])).toBe(true);
    // A reporter with Jaipur in the roster: Rajasthan
    expect(nat("सियासी गपशप", "yogesh", ["Jaipur"])).toBe(false);
    // No reporter (the TV desk's wire): national, unless it says राजस्थान
    expect(nat("सेना में बड़ा बदलाव", null)).toBe(true);
    expect(nat("15 दिसंबर से शुरू हो सकता 'खेलो राजस्थान'", null)).toBe(false);
    // A flash never asks for a district, and BTN / NWS files are unchanged
    expect(parseBreaking("सियासी गपशप\nकई नेता नाराज\n", "nat_flash_rj_breaking_7963_yn_16NOV_control_yogesh_big.txt", book).needsCheck).not.toContain("no_district");
    expect(nationalWithoutPlace(fileTags("BTN_RJ_BREAKING_6810_VG_02NOV_CONTROL_NWS_BIG.txt", book.codes), "सेना में बड़ा बदलाव", book)).toBe(true);
    expect(nationalWithoutPlace(fileTags("BTN_RAJ_BREAKING_1303_29OCT_NDR_Reporter_BIG.txt", book.codes), "सेना में बड़ा बदलाव", book)).toBe(false);
  });
});

describe("day folders", () => {
  it("finds today's folder by loose rules, in India time", () => {
    const at = new Date("2026-10-30T20:00:00Z"); // 01:30 on the 31st in India
    const { today, yesterday } = daysToScan(at);
    expect(today).toEqual({ year: 2026, month: 10, day: 31 });
    expect(yesterday).toEqual({ year: 2026, month: 10, day: 30 });
    // Yesterday all day: late files land in it (a 28_OCTOBER file saved at 06:54 on the 29th)
    expect(daysToScan(new Date("2026-10-31T06:00:00Z")).yesterday).toEqual({ year: 2026, month: 10, day: 30 });
    expect(dayFolderName(today)).toBe("31_OCTOBER_2026");

    const top = ["2025", "2024", "JANUARAY_2026", "MARCH 2026", "MAY_2026", "OCTOBER_2026", "Thumbs.db"];
    expect(matchMonthFolder(top, { year: 2026, month: 1, day: 5 })).toBe("JANUARAY_2026");
    expect(matchMonthFolder(top, { year: 2026, month: 3, day: 5 })).toBe("MARCH 2026");
    expect(matchMonthFolder(top, { year: 2025, month: 4, day: 5 })).toBeNull(); // never into 2025\APRIL_2025
    expect(matchDayFolder(["01_SEPTEMBER_2026", "02SEPTEMBER_2026", "12_SEPTEMBER_2026"], { year: 2026, month: 9, day: 2 })).toBe("02SEPTEMBER_2026");
    expect(matchDayFolder(["1_JANUARY_2026", "10_JANUARY_2026"], { year: 2026, month: 1, day: 1 })).toBe("1_JANUARY_2026");
    expect(matchDayFolder(["30_OCTOBER_2026"], { year: 2026, month: 10, day: 3 })).toBeNull();
  });
});

describe("parseBreaking", () => {
  it("keeps a byline as the headline, as the desk posts it, and reads its place for the district (owner, 17 Nov 2026)", () => {
    const s = parse("BTN_RJ_BREAKING_29OCT_2702_AM_CONTROL_REPORTER_KRO_BIG_KARARI_.txt");
    expect(s.district).toBe("Karauli");
    expect(s.districtFrom).toBe("place_line");
    expect(s.headline).toBe("करौली से रिपोर्टर नाम की एक्सक्लूसिव रिपोर्ट");
    expect(s.points[0]).toBe("मासलपुर पंचायत समिति की ग्राम पंचायतों में उम्मीदवारों की संख्या ने पोलिंग पार्टी को डाला चिंता में");
    expect(s.points).toHaveLength(4);
    expect(s.needsCheck).not.toContain("text_changed");
  });

  it("reads district and town from 'X के Y से खबर'", () => {
    const s = parse("BTN_RJ_BREAKING_6072_29OCT_US_CONTROL_REPORTER_karari_big.txt");
    expect([s.district, s.town]).toEqual(["Chittorgarh", "निम्बाहेड़ा"]);
    expect(s.headline).toBe("काश, पहले भी जारी हो जाती ऐसी एडवाइजरी !");
  });

  it("joins a line ending in a comma with the next, and flags UPDATE from the name", () => {
    const s = parse("BTN_RAJ_BREAKING_1307_29OCT_NDR_REPORTER_UPDATE_BIG.txt");
    expect([s.district, s.town, s.tags.update, s.tags.desk]).toEqual(["Dausa", "बांदीकुई", true, "NDR"]);
    expect(s.headline).toBe("रेलवे स्टेशन पर यात्रियों की भीड़, स्पेशल ट्रेन चलाने की मांग");
  });

  it("takes out a desk note and flags it", () => {
    const s = parse("BTN_RJ_BREAKING_5101_28OCT_KS_CONTROL_REPORTER_BIG_BREAK_FULL_SCREEN_CM.txt");
    expect(s.deskNote).toContain("फुलस्क्रीन करावें");
    expect(s.needsCheck).toContain("desk_note");
    expect(s.headline).toBe("मुख्यमंत्री भजनलाल शर्मा का आज का प्रस्तावित कार्यक्रम");
    expect(s.needsCheck).not.toContain("no_district"); // state-level news
  });

  it("strips a 'place:' prefix from the headline", () => {
    const s = parse("BTN_RJ_BREAKING_2198_28OCT_mh_CONTROL_AJM3_big.txt");
    expect(s.district).toBe("Beawar");
    expect(s.districtFrom).toBe("headline_prefix");
    expect(s.headline.startsWith("ट्रेन की चपेट")).toBe(true);
  });

  it("finds the district in the text, and marks a leader's post", () => {
    expect(parse("btn_rj_breaking_29Oct_vks_1566_control_Reporter_big_breaking_full.txt")).toMatchObject({ district: "Kota", districtFrom: "text" });
    const leader = parse("btn_rj_breaking_29Oct_vks_1611_control_MJSM.txt");
    expect(leader.leaderPost).toBe(true);
    expect(leader.needsCheck).toEqual([]);
  });

  describe("hashtag place prefix", () => {
    const file = (headline: string, name = "BTN_RJ_BREAKING_29OCT_2702_AM_CONTROL_JPR_BIG.txt") =>
      parseBreaking(["BTN_RJ_BREAKING_x", headline, "पहला बिंदु यहां है", "दूसरा बिंदु"].join("\n"), name, book);

    it("reads '#Jhalawar #डग:' as district and town, and keeps only the text after the colon", () => {
      const s = file("#Jhalawar #डग: विद्युत विभाग की बड़ी लापरवाही, बड़ा हादसा टला");
      expect([s.district, s.town, s.districtFrom]).toEqual(["Jhalawar", "डग", "headline_prefix"]);
      expect(s.headline).toBe("विद्युत विभाग की बड़ी लापरवाही, बड़ा हादसा टला");
      expect(s.points).toEqual(["पहला बिंदु यहां है", "दूसरा बिंदु"]);
    });

    it("lets '#Alwar:' win over the file code and the CM words", () => {
      const s = file("#Alwar: मुख्यमंत्री भजनलाल शर्मा ने किया लोकार्पण");
      expect([s.district, s.town, s.districtFrom]).toEqual(["Alwar", null, "headline_prefix"]);
      expect(s.headline).toBe("मुख्यमंत्री भजनलाल शर्मा ने किया लोकार्पण");
    });

    it("takes a district from a town tag on its own, and an ambiguous town by the district tag", () => {
      const s = file("#डग: विद्युत विभाग की लापरवाही", "x_breaking.txt");
      expect([s.district, s.town, s.headline]).toEqual(["Jhalawar", "डग", "विद्युत विभाग की लापरवाही"]);
      const g = file("#SawaiMadhopur #गंगापुर: सड़क पर जाम", "x_breaking.txt");
      expect([g.district, g.town, g.headline]).toEqual(["Sawai Madhopur", "गंगापुर", "सड़क पर जाम"]);
    });

    it("keeps the prefix in the headline unless every tag is a place: '#Foo:', '#BJP:', '#ब्रेकिंग:'", () => {
      const s = file("#Foo: झालावाड़ में बिजली गुल", "x_breaking.txt");
      expect([s.district, s.town, s.districtFrom, s.headline]).toEqual(["Jhalawar", null, "text", "#Foo: झालावाड़ में बिजली गुल"]);
      const t = file("#Jhalawar #Foo: बिजली गुल", "x_breaking.txt");
      expect(t.headline).toBe("#Jhalawar #Foo: बिजली गुल");
      expect(file("#BJP: कोटा में सभा", "x_breaking.txt")).toMatchObject({ headline: "#BJP: कोटा में सभा", district: "Kota", districtFrom: "text" });
      const b = file("#ब्रेकिंग: झालावाड़: हादसा", "x_breaking.txt");
      expect([b.headline, b.district]).toEqual(["#ब्रेकिंग: झालावाड़: हादसा", "Jhalawar"]);
    });

    it("tags no official on party news under a place tag: '#Congress #Kota:', '#BJP:'", () => {
      for (const headline of ["#Congress #Kota: कोटा में धरना, पुलिस मौजूद", "#BJP: कोटा में धरना, पुलिस मौजूद", "#Kota #भाजपा: कोटा में धरना, पुलिस मौजूद"]) {
        const s = file(headline, "x_breaking.txt");
        expect(s.headline).toBe(headline); // the party tag is not taken off
        expect(s.district).toBe("Kota");
        const d = composeBreaking(s, rules, book, { topics });
        expect(d.mentions).toEqual([]);
        // The desk's own tags are line 1 as written: no "#Kota: " put in front of them
        expect(d.bodyText.split("\n")[0]).toBe(headline);
      }
      // The raw headline line is read too, should a caller pass a headline without its prefix
      const story = { headline: "कोटा में धरना, पुलिस ने संभाला मोर्चा", rawHeadline: "#BJP #Kota: कोटा में धरना, पुलिस ने संभाला मोर्चा", points: ["पुलिस ने की कार्रवाई"], district: "Kota", rajasthan: true, leaderPost: false };
      expect(pickHandles(story, rules)).toEqual([]);
      expect(pickHandles({ ...story, rawHeadline: undefined }, rules)).not.toEqual([]);
    });

    it("keeps a plain party prefix in the headline and tags nobody, with no raw headline passed", () => {
      for (const head of ["भाजपा: कोटा में धरना, पुलिस ने संभाला मोर्चा", "कांग्रेस : कोटा में धरना, पुलिस ने संभाला मोर्चा", "BJP: कोटा में धरना, पुलिस ने संभाला मोर्चा", "Congress: कोटा में धरना, पुलिस ने संभाला मोर्चा", "#BJP: कोटा में धरना, पुलिस ने संभाला मोर्चा"]) {
        const s = file(head, "x_breaking.txt");
        expect([s.headline, s.district, s.town]).toEqual([head, "Kota", null]);
        const { rawHeadline: _raw, ...stored } = s; // as the worker composes: from the stored story, no raw line
        const d = composeBreaking(stored, rules, book, { topics });
        expect(d.mentions).toEqual([]);
        expect(d.bodyText).not.toContain("#भाजपा");
      }
      // A party word on its own line is not a place line either
      expect(parseBreaking(["x_breaking", "भाजपा", "कोटा में धरना", "बिंदु"].join("\n"), "x_breaking.txt", book).town).toBeNull();
    });

    it("keeps one unknown Hindi word before the colon as the town when there is no district: 'झीलपुरा:'", () => {
      const s = file("झीलपुरा: 100 साल पुरानी परंपरा से लगाया नए साल की खुशहाली का अनुमान", "BTN_RAJ_BREAKING_1313_9NOV_NDR_PK_BIG.txt");
      expect([s.district, s.town, s.headline]).toEqual([null, "झीलपुरा", "100 साल पुरानी परंपरा से लगाया नए साल की खुशहाली का अनुमान"]);
      expect(s.needsCheck).toContain("no_district"); // the desk still looks
      expect(composeBreaking(s, rules, book, { topics }).bodyText.split("\n")[0]).toBe("#झीलपुरा: 100 साल पुरानी परंपरा से लगाया नए साल की खुशहाली का अनुमान");
      // A known town still brings its district
      expect(file("डग: बिजली गुल", "x_breaking.txt")).toMatchObject({ district: "Jhalawar", town: "डग", headline: "बिजली गुल" });
      // Not a party, not a generic word, not two words, not with digits
      expect(file("भाजपा: बिजली गुल", "x_breaking.txt")).toMatchObject({ headline: "भाजपा: बिजली गुल", town: null });
      expect(file("ब्रेकिंग: बिजली गुल", "x_breaking.txt")).toMatchObject({ headline: "ब्रेकिंग: बिजली गुल", town: null });
      expect(file("#ब्रेकिंग: बिजली गुल", "x_breaking.txt")).toMatchObject({ headline: "#ब्रेकिंग: बिजली गुल", town: null });
      expect(file("नया गांव: बिजली गुल", "x_breaking.txt").town).toBeNull();
      expect(file("वार्ड15: बिजली गुल", "x_breaking.txt").town).toBeNull();
    });

    it("prefers a Rajasthan district over a national place: '#Delhi #Jaipur:'", () => {
      const s = file("#Delhi #Jaipur: बैठक में फैसला", "x_breaking.txt");
      expect([s.district, s.rajasthan, s.headline]).toEqual(["Jaipur", true, "बैठक में फैसला"]);
      expect(s.needsCheck).not.toContain("place_conflict");
    });

    it("flags tags naming two districts, directly or through a town; the first stands", () => {
      const two = file("#Kota #Jhalawar: बिजली गुल", "x_breaking.txt");
      expect([two.district, two.town, two.headline]).toEqual(["Kota", null, "बिजली गुल"]);
      expect(two.needsCheck).toContain("place_conflict");
      const viaTown = file("#Kota #डग: बिजली गुल", "x_breaking.txt");
      expect([viaTown.district, viaTown.town]).toEqual(["Kota", null]);
      expect(viaTown.needsCheck).toContain("place_conflict");
      expect(file("#Jhalawar #डग: बिजली गुल", "x_breaking.txt").needsCheck).not.toContain("place_conflict");
    });

    it("keeps one unknown one-word Hindi tag after a district as its town: '#Jhalawar #नयागांव:'", () => {
      const s = file("#Jhalawar #नयागांव: सड़क पर जाम", "x_breaking.txt");
      expect([s.district, s.town, s.headline]).toEqual(["Jhalawar", "नयागांव", "सड़क पर जाम"]);
      expect(composeBreaking(s, rules, book, { topics }).bodyText.split("\n")[0]).toBe("#Jhalawar #नयागांव: सड़क पर जाम");
      // Not before the district, not two of them, not a non-place word
      expect(file("#नयागांव #Jhalawar: सड़क पर जाम", "x_breaking.txt").headline).toBe("#नयागांव #Jhalawar: सड़क पर जाम");
      expect(file("#Jhalawar #नयागांव #पुरागांव: जाम", "x_breaking.txt").headline).toBe("#Jhalawar #नयागांव #पुरागांव: जाम");
      expect(file("#Jhalawar #ब्रेकिंग: जाम", "x_breaking.txt").headline).toBe("#Jhalawar #ब्रेकिंग: जाम");
    });

    it("lets the tag win over a place line naming another district, and flags it", () => {
      const s = parseBreaking(["x_breaking", "कोटा", "#Jhalawar: बिजली गुल", "बिंदु"].join("\n"), "x_breaking.txt", book);
      expect([s.district, s.districtFrom, s.headline]).toEqual(["Jhalawar", "headline_prefix", "बिजली गुल"]);
      expect(s.needsCheck).toContain("place_conflict");
      const same = parseBreaking(["x_breaking", "झालावाड़ के डग से खबर", "#Jhalawar: बिजली गुल", "बिंदु"].join("\n"), "x_breaking.txt", book);
      expect([same.district, same.town, same.districtFrom, same.needsCheck]).toEqual(["Jhalawar", "डग", "place_line", []]);
    });

    it("composes line 1 as the desk tagged it, with no repeated or glued tags", () => {
      const line1 = (headline: string) => composeBreaking(file(headline), rules, book, { topics }).bodyText.split("\n")[0];
      expect(line1("#Jhalawar #डग: विद्युत विभाग की बड़ी लापरवाही, बड़ा हादसा टला")).toBe("#Jhalawar #डग: विद्युत विभाग की बड़ी लापरवाही, बड़ा हादसा टला");
      expect(line1("#Alwar: मुख्यमंत्री भजनलाल शर्मा ने किया लोकार्पण")).toBe("#Alwar: मुख्यमंत्री भजनलाल शर्मा ने किया लोकार्पण");
    });

    it("leaves 'Jaipur:' and Hindi 'place:' prefixes as before", () => {
      const s = file("मेड़तासिटी : पंच व सरपंच के चुनाव कल", "x_breaking.txt");
      expect(s.headline).toBe("पंच व सरपंच के चुनाव कल");
      expect(s.town).toBe("मेड़तासिटी"); // one unknown word before the colon: the desk's place, kept as the town
      const r = file("रावतभाटा : परमाणु बिजलीघर में मॉक ड्रिल", "x_breaking.txt");
      expect([r.district, r.districtFrom, r.headline]).toEqual(["Chittorgarh", "headline_prefix", "परमाणु बिजलीघर में मॉक ड्रिल"]);
      const j = file("Jaipur: बिजली गुल", "x_breaking.txt");
      expect(j.headline).toBe("Jaipur: बिजली गुल");
    });
  });

  it("never crashes on empty, Latin-only, precomposed-nukta or very long files", () => {
    expect(parse("BTN_RJ_BREAKING_9999_29OCT_US_CONTROL_EMPTY.txt").needsCheck).toContain("empty");
    expect(parseBreaking("x_breaking\nOnly English text here\nmore", "x_breaking.txt", book).needsCheck).toContain("no_hindi");
    // ZWJ / ZWNJ stay in the text: they decide how a conjunct is drawn
    const zwj = "क्‍ष से जुड़ी हेडलाइन यहां पूरी है";
    expect(parseBreaking(["x_breaking", "जयपुर", zwj, "बिंदु"].join("\n"), "x_breaking.txt", book).headline).toBe(zwj);
    // U+095C (precomposed ड़) is folded like the decomposed form
    expect(parseBreaking("चित्तौड़गढ़\nहेडलाइन यहां है", "x_breaking.txt", book).district).toBe("Chittorgarh");
    const long = Array.from({ length: 40 }, (_, i) => `पंक्ति ${i}`).join("\n");
    expect(parseBreaking(`जयपुर\n${long}`, "x_breaking.txt", book).needsCheck).toContain("very_long");
  });
});

describe("composeBreaking", () => {
  it("writes the house layout; a district only the headline names goes in the tag line, never line 1, and picks no police (b6 P0, b9)", () => {
    const { text, d } = post("btn_rj_breaking_29Oct_vks_1566_control_Reporter_big_breaking_full.txt");
    // No place line, no place prefix: "कोटा में ..." is inferred, so it goes neither in line 1 nor to @KotaPolice
    // (before b7 this file went out "#Kota: ..." with @KotaPolice). b9: every post carries a city, so the inferred
    // district is the tag line's (CITY_FROM_COPY_TEXT) instead of an offer.
    expect(text.startsWith("कोटा में हिस्ट्रीशीटर")).toBe(true);
    expect(d.hashtags).toEqual(["#RajasthanWithFirstIndia", "#Kota"]);
    // D1: the card leads with the city even when it is only in the tag line
    expect(d.headingPlace).toMatchObject({ source: "inferred", placement: "trailing", card: null });
    expect(text.endsWith("\n\n#RajasthanWithFirstIndia #Kota")).toBe(true);
    expect(d.mentions).toEqual([]);
    // "वारदात" still matches #RajasthanPolice — it is offered to the desk, not put on the post
    expect(d.hashtagSuggestions).toContain("#RajasthanPolice");
    expect(text).not.toContain("#RajasthanPolice");
    expect(text).toContain("तलवारे और डंडे लेकर आए बदमाशों ने किया हमला, दादाबाड़ी");
    expect(d.composeVersion).toBe("b10.0");
  });

  it("adds the Hindi town tag and ends line 2 on a whole point, within the desk's 130, with 3 or 4 dots (27 Nov 2026)", () => {
    const { text } = post("BTN_RJ_BREAKING_6072_29OCT_US_CONTROL_REPORTER_karari_big.txt");
    expect(text.split("\n")[0]).toBe("#Chittorgarh #निम्बाहेड़ा: काश, पहले भी जारी हो जाती ऐसी एडवाइजरी !");
    const body = text.split("\n\n")[1]!;
    expect(body).toMatch(/[^.]\.{3,4}$/);
    expect(xLen(body)).toBeLessThanOrEqual(130);
    expect(xLen(text)).toBeLessThanOrEqual(280);
  });

  it("cuts a headline only past the post's limit: X's 280 by default (P2), or the limit a caller sets", () => {
    const long = parseBreaking(`जयपुर\n${"बहुत लंबी हेडलाइन ".repeat(40)}\nबिंदु`, "x_breaking.txt", book);
    const fitted = composeBreaking(long, rules, book, { topics });
    expect(fitted.headlineCut).toBe(true);
    expect(xLen(assemblePostText(fitted.bodyText, fitted.hashtags, fitted.mentions))).toBeLessThanOrEqual(280);
    // Without the X cap (b8), up to the 1,000 sanity limit
    expect(composeBreaking(long, rules, book, { topics, xLimit: BREAKING_POST_MAX }).headlineCut).toBe(false);
    const huge = composeBreaking(parseBreaking(`जयपुर\n${"बहुत लंबी हेडलाइन ".repeat(80)}\nबिंदु`, "x_breaking.txt", book), rules, book, { topics, xLimit: BREAKING_POST_MAX });
    expect(huge.headlineCut).toBe(true);
    expect(xLen(assemblePostText(huge.bodyText, huge.hashtags, huge.mentions))).toBeLessThanOrEqual(BREAKING_POST_MAX);
    const capped = composeBreaking(long, rules, book, { topics, limit: 280 });
    expect(capped.headlineCut).toBe(true);
    expect(xLen(assemblePostText(capped.bodyText, capped.hashtags, capped.mentions))).toBeLessThanOrEqual(280);
  });

  it("uses #FirstIndiaNews outside Rajasthan, only national-safe category tags, and tags nobody there", () => {
    const s = parseBreaking("x\nदिल्ली\nभाजपा मुख्यालय में बैठक\nबिंदु एक", "x_breaking.txt", book);
    const d = composeBreaking(s, rules, book, { topics });
    expect(d.bodyText.startsWith("#Delhi: ")).toBe(true);
    expect([d.hashtags, d.mentions]).toEqual([["#FirstIndiaNews"], []]);
    expect(d.hashtagSuggestions).toEqual(["#BJP"]); // offered, not applied
    const crime = composeBreaking(parseBreaking("x\nदिल्ली\nहत्या का आरोपी गिरफ्तार\nपुलिस ने की कार्रवाई", "x_breaking.txt", book), rules, book, { topics });
    expect([crime.hashtags, crime.mentions]).toEqual([["#FirstIndiaNews"], []]);
    // A national story is never even offered a Rajasthan-only tag
    expect(crime.hashtagSuggestions).toEqual([]);
  });

  it("puts the footer tag on the post and offers the topic tags, headline match first", () => {
    const points = Array.from({ length: 8 }, (_, i) => `सड़क हादसे में ${i} लोग घायल, मानसून की भारी बारिश के बाद ट्रेन रद्द`);
    const s = parseBreaking(`जयपुर\nपुलिस ने हत्या के आरोपी को किया गिरफ्तार\n${points.join("\n")}`, "x_breaking.txt", book);
    const d = composeBreaking(s, rules, book, { topics });
    expect(d.hashtags).toEqual(["#RajasthanWithFirstIndia"]);
    expect(d.hashtagSuggestions).toEqual(["#RajasthanPolice", "#RoadAccident"]); // the headline's tag first
    expect(d.mentions).toEqual(["@jaipur_police"]);
    expect(xLen(assemblePostText(d.bodyText, d.hashtags, d.mentions))).toBeLessThanOrEqual(280);
  });

  it("adds no dots when every point fits, and no category tag without topic rules", () => {
    const d = composeBreaking(parseBreaking("जयपुर\nहत्या के आरोपी से पूछताछ\nपुलिस ने आरोपी से की लंबी पूछताछ\nपरिजनों के बयान भी दर्ज", "x_breaking.txt", book), rules, book);
    expect(d.bodyText).toBe("#Jaipur: हत्या के आरोपी से पूछताछ\n\nपुलिस ने आरोपी से की लंबी पूछताछ, परिजनों के बयान भी दर्ज");
    expect(d.hashtags).toEqual(["#RajasthanWithFirstIndia"]);
  });

  it("never tags another district's police: 'बूंदी SP ने' in a Jaipur story", () => {
    const d = composeBreaking(parseBreaking("जयपुर\nDGP ने ली अधिकारियों की बैठक\nबूंदी SP ने की मुलाकात", "x_breaking.txt", book), rules, book, { topics });
    expect(d.mentions).toEqual(["@PoliceRajasthan"]);
    const own = composeBreaking(parseBreaking("जयपुर\nचोरी का खुलासा\nजयपुर पुलिस ने आरोपी को पकड़ा", "x_breaking.txt", book), rules, book, { topics });
    expect(own.mentions).toEqual(["@jaipur_police"]);
  });

  it("never tags another district's police named in two words or with 'जिले के'", () => {
    const jaipur = (point: string) => composeBreaking(parseBreaking(`जयपुर
चोरी का खुलासा
${point}`, "x_breaking.txt", book), rules, book, { topics }).mentions;
    expect(jaipur("सवाई माधोपुर एसपी ने आरोपी को पकड़ा")).toEqual([]);
    expect(jaipur("बूंदी जिले के एसपी ने आरोपी को पकड़ा")).toEqual([]);
    expect(jaipur("बूंदी जिला पुलिस ने आरोपी को पकड़ा")).toEqual([]);
    expect(jaipur("जयपुर जिले के एसपी ने आरोपी को पकड़ा")).toEqual(["@jaipur_police"]);
  });

  it("tags no district police when the story has no district: 'बूंदी SP ने' fails safe", () => {
    const story = { headline: "बूंदी SP ने की मुलाकात", points: ["बूंदी SP ने आरोपी को पकड़ा"], district: null, rajasthan: true, leaderPost: false };
    expect(pickHandles(story, rules).map((h) => h.reason)).not.toContain("police");
  });
});

describe("line 2 by whole points (owner, 27 Nov 2026)", () => {
  const HMH = ["कांग्रेस ने रामकुमार स्वामी को घोषित किया प्रत्याशी", "भाजपा ने रजनीश कस्वां को बनाया प्रत्याशी", "दोनों दलों के कार्यकर्ताओं में उत्साह, कल होगा नामांकन दाखिल करने का कार्यक्रम"];

  it("Hanumangarh: whole points from the top, then the dots; never a cut inside a point", () => {
    expect(crispPoints(HMH, "...")).toBe("कांग्रेस ने रामकुमार स्वामी को घोषित किया प्रत्याशी, भाजपा ने रजनीश कस्वां को बनाया प्रत्याशी...");
  });

  it("every point fits: all of them, no dots", () => {
    expect(crispPoints(["पुलिस ने हत्या के आरोपी को किया गिरफ्तार", "जांच जारी, परिजनों ने राहत की सांस ली"], "...")).toBe(
      "पुलिस ने हत्या के आरोपी को किया गिरफ्तार, जांच जारी, परिजनों ने राहत की सांस ली",
    );
    // A short line 2 is kept now (the 40-character floor is gone): it is whole points, never a stub
    expect(crispPoints(["पुलिस ने आरोपी को पकड़ा", "जांच जारी"], "....")).toBe("पुलिस ने आरोपी को पकड़ा, जांच जारी");
  });

  it("a first point longer than line 2: shown whole with the dots when the post has room, else no line 2", () => {
    const long = "वित्तीय आस्तियों का प्रतिभूतिकरण व पुनर्गठन एवं प्रतिभूतिहित का प्रवर्तन एक्ट, 2002 से जुड़ा प्रकरण जिसमें अदालत ने सुनवाई के बाद अहम आदेश दिए";
    expect(xLen(long)).toBeGreaterThan(BREAKING_BODY_MAX);
    expect(crispPoints([long, "दूसरा बिंदु"], "....", BREAKING_BODY_MAX, 200)).toBe(`${long}....`);
    expect(crispPoints([long], "....", BREAKING_BODY_MAX, 200)).toBe(long);
    expect(crispPoints([long, "दूसरा बिंदु"], "....", BREAKING_BODY_MAX, 100)).toBe("");
    expect(crispPoints(["अ".repeat(200)], "...")).toBe("");
  });

  it("a list written as one long point: whole comma-separated items, then the dots", () => {
    const list = "बिकासर से अमृतलाल भांभू, सिलवा से लालूदान, रायसर से मेघाराम मेघवाल,बंधडा से मुन्नी, जैसलसर से प्रमिला कंवर शेखावत, बिरमसर से रामलाल, उदासर से गोपालराम, कानासर से भंवरलाल";
    const out = crispPoints([list, "दूसरा बिंदु"], "...");
    expect(out).toBe("बिकासर से अमृतलाल भांभू, सिलवा से लालूदान, रायसर से मेघाराम मेघवाल, बंधडा से मुन्नी, जैसलसर से प्रमिला कंवर शेखावत...");
    expect(xLen(out)).toBeLessThanOrEqual(BREAKING_BODY_MAX);
  });

  it("a comma inside a number is never a list break ('1,50,000 रुपये' stays whole)", () => {
    const long = "शहर के एक व्यापारी से साइबर ठगों ने निवेश के नाम पर 1,50,000 रुपये की ठगी की और फिर फोन बंद कर फरार हो गए जिसके बाद पीड़ित ने थाने पहुंचकर मामला दर्ज करवाया";
    expect(xLen(long)).toBeGreaterThan(BREAKING_BODY_MAX);
    const out = crispPoints([long, "पुलिस जांच में जुटी"], "...", BREAKING_BODY_MAX, 200);
    expect(out).toBe(`${long}...`);
    expect(out).not.toMatch(/1, 50/u);
  });

  it("an end exactly on a point: the dots are counted in the limit", () => {
    const a = "क".repeat(60);
    const b = "ख".repeat(63);
    // a, b = 125; with "...." 129 fits 130; with a third point it does not
    expect(crispPoints([a, b, "ग".repeat(10)], "....")).toBe(`${a}, ${b}....`);
    expect(crispPoints([a, b + "ख".repeat(3), "ग".repeat(10)], "....")).toBe(`${a}....`);
  });

  it("measures Devanagari the way X does and never goes over the limit, ending on a whole point", () => {
    const points = Array.from({ length: 12 }, (_, i) => `क्षेत्र में ${i} श्रद्धालुओं के लिए व्यवस्था की गई और प्रशासन ने निर्देश दिए`);
    for (const max of [90, 130, 200]) {
      const out = crispPoints(points, "...", max);
      expect(xLen(out)).toBeLessThanOrEqual(max);
      expect(points.some((_, i) => out === `${points.slice(0, i + 1).join(", ")}...`)).toBe(true);
    }
    // Room for less than the first point: no line 2, never a part of a point
    expect(crispPoints(points, "...", 50)).toBe("");
  });

  it("stays fast on a 200-point story", () => {
    const big = Array.from({ length: 200 }, (_, i) => `क्षेत्र में ${i} श्रद्धालुओं के लिए व्यवस्था की गई और प्रशासन ने निर्देश दिए`);
    const t = performance.now();
    const out = crispPoints(big, "....");
    expect(performance.now() - t).toBeLessThan(1000);
    expect(xLen(out)).toBeLessThanOrEqual(BREAKING_BODY_MAX);
  });

  it("seeds the dots with the headline without its tags", () => {
    expect(plainHeadline("#Jaipur #डग:  बिजली गुल")).toBe("बिजली गुल");
    expect(plainHeadline("#Chittorgarh #झीलपुरा में पैंथर")).toBe("में पैंथर");
    expect(plainHeadline("कोटा में हादसा")).toBe("कोटा में हादसा");
  });
});

describe("the whole breaking post (b8 decisions §0.2; since P2 it fits X's 280 unless a caller lifts xLimit)", () => {
  const points = Array.from({ length: 6 }, (_, i) => `बैठक में ${i} विभागों के अधिकारियों ने अपनी योजनाओं की प्रगति रिपोर्ट पेश की और लंबित कामों की जानकारी दी`);

  it("keeps line 2 at 100–130 past 280 only when the caller lifts the X cap; by default the post fits 280", () => {
    const head = "जयपुर में राज्य सरकार के मंत्री ने विधानसभा में बजट घोषणाओं की समीक्षा बैठक में अधिकारियों को दिए सख्त निर्देश और समय पर काम पूरा करने को कहा";
    const story = parseBreaking(`जयपुर\n${head}\n${points.join("\n")}`, "x_breaking.txt", book);
    const long = composeBreaking(story, rules, book, { topics, xLimit: BREAKING_POST_MAX });
    const line2 = long.bodyText.split("\n\n")[1]!;
    expect(xLen(line2)).toBeGreaterThanOrEqual(BREAKING_BODY_MIN);
    expect(xLen(line2)).toBeLessThanOrEqual(BREAKING_BODY_MAX);
    expect(xLen(assemblePostText(long.bodyText, long.hashtags, long.mentions))).toBeLessThanOrEqual(BREAKING_POST_MAX);
    // P2: nothing movable on the tag line, so line 2 gives way (shorter, or dropped under the floor), never past 280
    const d = composeBreaking(story, rules, book, { topics });
    expect(xLen(assemblePostText(d.bodyText, d.hashtags, d.mentions))).toBeLessThanOrEqual(280);
    expect(d.bodyText.startsWith(long.bodyText.split("\n\n")[0]!)).toBe(true);
  });

  it("uses the bodyMax option as line 2's ceiling", () => {
    const d = composeBreaking(parseBreaking(`जयपुर\nसमीक्षा बैठक\n${points.join("\n")}`, "x_breaking.txt", book), rules, book, { topics, bodyMax: 80 });
    const line2 = d.bodyText.split("\n\n")[1]!;
    // Whole points within 80, or the whole first point when even it is longer
    expect(xLen(line2) <= 80 || line2.startsWith(points[0]!)).toBe(true);
  });

  it("drops line 2 when a caller's tight limit leaves no room for 40 characters", () => {
    const head = "जयपुर में राज्य सरकार के मंत्री ने विधानसभा में बजट घोषणाओं की समीक्षा बैठक में अधिकारियों को दिए सख्त निर्देश";
    const d = composeBreaking(parseBreaking(`जयपुर\n${head}\n${points.join("\n")}`, "x_breaking.txt", book), rules, book, { topics, limit: xLen(head) + 70 });
    expect(d.bodyText.split("\n\n")[1]).toBeUndefined();
  });
});
describe("category hashtags", () => {
  const footer = ["#RajasthanWithFirstIndia"];
  const tags = (headline: string, points: string[] = [], rajasthan = true) => pickCategoryTags({ headline, points, rajasthan }, topics, footer);

  it("maps the desk's keywords to one tag each, never twice", () => {
    expect(tags("चाकूबाजी की वारदात", ["हत्या के आरोपी गिरफ्तार"])).toEqual(["#RajasthanPolice"]);
    expect(tags("तेज रफ्तार कार की टक्कर से युवक की मौत")).toEqual(["#RoadAccident"]);
    expect(tags("RPSC ने जारी किया परीक्षा कार्यक्रम")).toEqual(["#RajasthanJobs"]);
    expect(tags("IAS अधिकारियों के तबादले")).toEqual(["#RajasthanIAS"]);
    expect(tags("स्कूल को बम से उड़ाने की धमकी")).toEqual(["#BombThreat"]);
    expect(tags("भजनलाल शर्मा ने किया लोकार्पण")).toEqual(["#BhajanlalSharma"]);
    expect(tags("जयपुर में भारी बारिश")).toEqual(["#HeavyRain"]); // not #Monsoon as well: "भारी बारिश" is one match
    expect(tags("बारिश से किसानों के चेहरे खिले")).toEqual(["#Monsoon"]);
  });

  it("ranks headline matches first, then priority, at most 2", () => {
    expect(tags("ट्रेन से कटकर युवक की मौत", ["भाजपा नेता पहुंचे"])).toEqual(["#Train", "#BJP"]);
    expect(tags("भाजपा और कांग्रेस के बीच हाईकोर्ट में बहस", ["हत्या का मामला"])).toHaveLength(2);
    expect(tags("बैठक", ["रेलवे स्टेशन पर भाजपा नेता"])).toEqual(["#BJP", "#Train"]);
  });

  it("gives national stories only national-safe tags", () => {
    expect(tags("हाईकोर्ट ने गिरफ्तार आरोपी को दी जमानत, भाजपा ने उठाए सवाल", [], false)).toEqual(["#BJP"]);
    expect(tags("IAS अफसरों के तबादले, RPSC परीक्षा", [], false)).toEqual([]);
  });

  it("skips the look-alikes: a patient, a close contest, an averted accident, a threat that is not a bomb, other Gehlots", () => {
    expect(tags("घायल युवक को अस्पताल में भर्ती कराया")).toEqual([]);
    expect(tags("दोनों प्रत्याशियों में कांटे की टक्कर")).toEqual([]);
    expect(tags("बड़ा हादसा टल गया")).toEqual([]);
    expect(tags("युवक को जान से मारने की धमकी")).toEqual([]);
    expect(tags("हाईकोर्ट से मुकेश गहलोत को राहत")).toEqual(["#RajasthanHighCourt"]);
    expect(tags("पायलट प्रोजेक्ट शुरू")).toEqual([]);
  });

  it("matches aliases as whole words only: a compound that contains one is not it", () => {
    expect(tags("युवक ने की आत्महत्या")).toEqual([]); // not हत्या
    expect(tags("सीमा पर बमबारी")).toEqual([]); // not बम
    expect(tags("भर्तीकर्ता कंपनी का दफ्तर")).toEqual([]); // not भर्ती
    expect(tags("आत्महत्या के बाद हत्या का केस")).toEqual(["#RajasthanPolice"]); // the whole word still counts
  });

  it("keeps the recruitment tag for a hospital's recruitment, not for a patient admitted", () => {
    expect(tags("RPSC ने अस्पताल में नर्स भर्ती परीक्षा की तारीख घोषित की")).toEqual(["#RajasthanJobs"]);
    expect(tags("घायल को अस्पताल में भर्ती कराया")).toEqual([]);
    expect(tags("मरीज अस्पताल में भर्ती")).toEqual([]);
  });

  it("matches decomposed Devanagari (NFD nukta) the same, and needs topic rules", () => {
    expect(tags("सड़क हादसे में दो की मौत")).toEqual(["#RoadAccident"]);
    expect(pickCategoryTags({ headline: "हत्या", points: [], rajasthan: true }, null)).toEqual([]);
    expect(pickCategoryTags({ headline: "हत्या", points: [], rajasthan: true }, hashtagGazetteer([]))).toEqual([]);
  });
});

describe("handle rules", () => {
  const story = (headline: string, district = "Jaipur", points: string[] = []) => ({ headline, points, district, rajasthan: true, leaderPost: false });
  const acting = (text: string) => [...actingAgents(text)].sort();

  it("tags the district police on any incident, the collector on administration, the government on its decisions", () => {
    // Crime words alone now DO tag the district police: 248 of 302 police tags in the published corpus
    // were the only handle on the post, and "बेकाबू कार ने मारी टक्कर" names no police at all
    expect(pickHandles(story("जयपुर में चोरी का आरोपी गिरफ्तार"), rules).map((h) => h.handle)).toEqual(["jaipur_police"]);
    expect(pickHandles(story("पुलिस ने चोरी के आरोपी को किया गिरफ्तार"), rules).map((h) => h.handle)).toEqual(["jaipur_police"]);
    expect(pickHandles(story("जिला कलेक्टर ने की जनसुनवाई"), rules).map((h) => h.handle)).toEqual(["DcDmJaipur"]);
    expect(pickHandles(story("राज्य सरकार ने जारी किए आदेश"), rules).map((h) => h.handle)).toEqual(["RajGovOfficial"]);
    expect(pickHandles(story("मुख्यमंत्री भजनलाल शर्मा ने किया लोकार्पण"), rules).map((h) => h.handle)).toEqual(["BhajanlalBjp"]);
  });

  it("knows when the police or the collector are the ones acting", () => {
    expect(acting("पुलिस ने आरोपी को पकड़ा")).toEqual(["police"]);
    expect(acting("दादाबाड़ी थाना पुलिस कर रही बदमाशों की तलाश")).toEqual(["police"]);
    expect(acting("पुलिस मामले की जांच में जुटी")).toEqual(["police"]);
    expect(acting("शिप्रापथ थाना पुलिस की बड़ी कार्रवाई")).toEqual(["police"]);
    expect(acting("पुलिस को मिली बड़ी सफलता")).toEqual(["police"]);
    expect(acting("थाना प्रभारी रामलाल मीणा ने बताया")).toEqual(["police"]);
    expect(acting("कलेक्टर टीना डाबी ने किया निरीक्षण")).toEqual(["collector"]);
    expect(acting("जिला प्रशासन ने जारी किए आदेश")).toEqual(["collector"]);
    expect(acting("कलेक्टर की अध्यक्षता में बैठक")).toEqual(["collector"]);
    expect(acting("पुलिस व प्रशासन ने हटाया अतिक्रमण")).toEqual(["police"]);
    expect(acting("पुलिस और कलेक्टर ने किया दौरा")).toEqual(["collector", "police"]);
  });

  it("does not count the police as acting when they are the object, the place, a former officer or another force", () => {
    expect(acting("बदमाशों ने पुलिस पर किया हमला")).toEqual([]);
    expect(acting("पुलिस थाने में हंगामा कर रहे ग्रामीण")).toEqual([]);
    expect(acting("पुलिस की लापरवाही से गई जान")).toEqual([]);
    expect(acting("सेवानिवृत्त ASP विपिन शर्मा ने भी दी जानकारी")).toEqual([]);
    expect(acting("ACB सीआई सुरजीत सिंह ने दिया कार्रवाई को अंजाम")).toEqual([]);
    expect(acting("पुलिसकर्मी के घर चोरी")).toEqual([]);
    expect(acting("SP को सौंपा ज्ञापन")).toEqual([]);
  });

  it("tags the leader on campaign copy and nobody in a leader's own post, never the police beside a party", () => {
    // Campaign copy is political: it tags the leader (and the party, where party rules are loaded) — the
    // old blanket "party news tags nobody" guard dropped 99 party tags across the published corpus
    expect(pickHandles(story("मुख्यमंत्री भजनलाल शर्मा ने भाजपा प्रत्याशी के लिए किया जनसंपर्क"), rules).map((h) => h.handle)).toEqual(["BhajanlalBjp"]);
    // What the old guard was protecting is still enforced: no police handle on political copy
    expect(pickHandles(story("भाजपा प्रत्याशी के समर्थन में जनसंपर्क, पुलिस ने संभाला मोर्चा"), rules).map((h) => h.reason)).not.toContain("police");
    expect(pickHandles({ ...story("पुलिस ने किया गिरफ्तार"), leaderPost: true }, rules)).toEqual([]);
    // An incident tags the district's own verified handle, named as acting or not
    expect(rules.districts.tonk?.police.length).toBeGreaterThan(0);
    expect(pickHandles(story("चोरी का आरोपी गिरफ्तार", "Tonk"), rules).map((h) => h.reason)).toEqual(["police"]);
    expect(pickHandles(story("टोंक पुलिस ने चोरी का आरोपी किया गिरफ्तार", "Tonk"), rules).map((h) => h.reason)).toEqual(["police"]);
  });

  it("skips unverified handles and refuses a malformed file", () => {
    const r = parseHandleRules({
      version: 1,
      state: [{ handle: "@RajGovOfficial", handle_type: "institution", role: "govt", verified: false }],
      districts: { "Sawai Madhopur": [{ handle: "@SwmPolice", handle_type: "district", role: "police", verified: true }, { handle: "@SwmDm", handle_type: "district", role: "collector", verified: false }] },
    });
    expect(r.state.government).toEqual([]);
    expect(pickHandles(story("हत्या का आरोपी पुलिस ने किया गिरफ्तार", "Sawai Madhopur"), r).map((h) => h.handle)).toEqual(["SwmPolice"]);
    expect(pickHandles(story("कलेक्टर ने किया दौरा", "Sawai Madhopur"), r)).toEqual([]);
    expect(() => parseHandleRules({ state: [{ handle: "not a handle!", handle_type: "institution", role: "govt", verified: true }] })).toThrow(/not an X handle/);
    expect(() => parseHandleRules({ state: [{ handle: "@x", handle_type: "institution", role: "mayor", verified: true }] })).toThrow(/role/);
    expect(() => parsePlacesData({ nope: true })).toThrow(/districts/);
    expect(pickHandles(story("पुलिस ने चोरी पकड़ी"), EMPTY_HANDLE_RULES)).toEqual([]);
  });
});

describe("subject handles", () => {
  const problems: string[] = [];
  const subjects = parseSubjectHandles(
    {
      version: 1,
      entries: [
        { handle: "@NWRailways", handle_type: "institution", kind: "department", title: "North Western Railway", names_hi: ["उत्तर पश्चिम रेलवे"], keywords_hi: ["रेलवे"], verified: true },
        { handle: "@INCRajasthan", handle_type: "institution", kind: "party", names_hi: ["राजस्थान कांग्रेस"], verified: true },
        { handle: "@SomeoneX", handle_type: "person", kind: "person", names_hi: ["फलां सिंह"], verified: false },
        { handle: "not a handle!", handle_type: "person", kind: "person", names_hi: ["कोई"], verified: true },
        { handle: "@NoKind", handle_type: "institution", kind: "mayor", names_hi: ["महापौर"], verified: true },
        { handle: "@NoNames", handle_type: "institution", kind: "company", verified: true },
        { handle: "ashokgehlot51", handle_type: "person", kind: "person", names_hi: ["अशोक गहलोत"], names_en: ["Ashok Gehlot"], verified: true, source: "x", checkedAt: "2026-10-31" },
      ],
    },
    (m) => problems.push(m),
  );
  const story = (headline: string, points: string[] = [], rajasthan = true) => ({ headline, points, district: "Jaipur", rajasthan, leaderPost: false });
  const handles = (headline: string, points: string[] = [], rajasthan = true) => pickHandles(story(headline, points, rajasthan), rules, { subjects }).map((h) => h.handle);

  it("keeps only verified, non-party entries and reports malformed ones instead of failing", () => {
    expect(subjects.count).toBe(2);
    expect(problems).toHaveLength(3);
    expect(() => parseSubjectHandles({ version: 1 })).toThrow(/entries/);
    const shipped: string[] = [];
    expect(parseSubjectHandles(json("../../../apps/worker/config/subject-handles.json"), (m) => shipped.push(m)).count).toBeGreaterThan(0); // the shipped file
    expect(shipped).toEqual([]);
    expect(handles("राजस्थान कांग्रेस के नेता बोले")).toEqual([]); // party news: nobody, and never a party handle
  });

  it("tags the subject, headline first, at most 2, matching Hindi and English names", () => {
    expect(handles("रेलवे ने रद्द की ट्रेन, स्टेशन पर पुलिस ने पकड़ा चोर")).toEqual(["NWRailways", "jaipur_police"]);
    expect(handles("रेलवे स्टेशन पर पुलिस ने पकड़ा चोर")).toEqual(["jaipur_police"]); // a department only when it acts
    expect(handles("पुलिस ने पकड़ा चोर", ["उत्तर पश्चिम रेलवे ने जारी की सूचना"])).toEqual(["jaipur_police", "NWRailways"]);
    expect(handles("ASHOK GEHLOT met railway officials")).toEqual(["ashokgehlot51"]);
    expect(handles("मुख्यमंत्री भजनलाल शर्मा और अशोक गहलोत रेलवे स्टेशन पहुंचे")).toEqual(["BhajanlalBjp", "ashokgehlot51"]);
    expect(handles("रेलवे स्टेशन पर भीड़", [], false)).toEqual([]); // national: nobody
    const pick = pickHandles(story("उत्तर पश्चिम रेलवे ने चलाई नई ट्रेन"), rules, { subjects })[0];
    expect(pick).toEqual({ handle: "NWRailways", reason: "subject", title: "North Western Railway" });
  });

  it("with the shipped file, tags no state institution that is not acting, and no person on a common or partial name", () => {
    const shipped = parseSubjectHandles(json("../../../apps/worker/config/subject-handles.json"));
    const real = (headline: string, points: string[] = []) => pickHandles(story(headline, points), rules, { subjects: shipped }).map((h) => h.handle);
    // An incident in the district tags the district's police, whoever the copy makes the actor — the
    // force is still the one in the story when it is the target or the victim
    expect(real("जयपुर पुलिस पर पथराव")).toEqual(["jaipur_police"]);
    expect(real("राजस्थान पुलिस के जवान की हादसे में मौत")).toEqual(["jaipur_police"]);
    expect(real("ट्रेन से कटकर युवक की मौत", ["रेलवे ट्रैक पर मिला शव"])).toEqual(["jaipur_police"]);
    expect(real("खींवसर में सड़क हादसा")).toEqual(["jaipur_police"]); // a town, not the minister
    expect(real("संजय शर्मा नाम के आरोपी को पकड़ा")).toEqual(["jaipur_police"]); // a common name: no subject
    // State institutions are still tagged only when the copy names them acting
    expect(real("DGP से मिले अधिकारी")).toEqual([]);
    expect(real("डीजीपी राजीव शर्मा ने ली बैठक")).toEqual(["PoliceRajasthan"]);
    expect(real("राज्य सरकार के खिलाफ धरना")).toEqual([]);
    expect(real("राज्य सरकार का बड़ा फैसला")).toEqual(["RajGovOfficial"]); // deciding: still the government
    expect(real("शिवराज और हेमंत मीणा पहुंचे")).toEqual([]);
    // Still tagged: a named person, a department acting, the police acting
    expect(real("गजेंद्र सिंह खींवसर ने किया अस्पताल का दौरा")).toEqual(["GajendraKhimsar"]);
    // An exam result is not an election bulletin: bare "परिणाम" only means one in an election's company
    expect(real("आरपीएससी ने जारी किया परिणाम")).toEqual(["RPSC1"]);
    expect(real("जयपुर पुलिस ने पकड़ा चोर")).toEqual(["jaipur_police"]);
  });
});

describe("places data", () => {
  it("skips bad entries and says why, instead of dropping the whole file", () => {
    const problems: string[] = [];
    const data = parsePlacesData(
      {
        version: 1,
        districts: [
          { tag: "Jodhpur", hi: ["जोधपुर"], codes: ["JDR"], towns: [{ hi: "पीपाड़", tag: "पीपाड़" }, { hi: "Pipar" }, { hi: "बिलाड़ा", tag: 5 }] },
          { tag: "Jodhpur", hi: ["जोधपुर"], codes: [], towns: [] },
          { tag: "Kota #", hi: ["कोटा"], codes: [], towns: [] },
          { tag: "Kota", hi: [], codes: [], towns: [] },
          { tag: "Ajmer", hi: ["अजमेर"], codes: ["JDR", "AJM"], towns: [] },
        ],
      },
      (m) => problems.push(m),
    );
    expect(data.districts.map((d) => [d.tag, d.codes, d.towns.length])).toEqual([["Jodhpur", ["JDR"], 1], ["Ajmer", ["AJM"], 0]]);
    expect(problems).toHaveLength(6);
    expect(problems.join(" | ")).toMatch(/twice.*English hashtag.*no Hindi name/s);
  });
});

describe("PHASE", () => {
  it("is 2 unless set to 1, and refuses anything else", () => {
    expect(phaseFrom(undefined)).toBe(2);
    expect(phaseFrom(" 1 ")).toBe(1);
    expect(() => phaseFrom("one")).toThrow(/PHASE/);
    expect(phaseFeatures(1)).toMatchObject({ xApiPosting: false, cardOnDemand: true, samvadia: false, webScraper: true, copyPosted: true });
    expect(phaseFeatures(2)).toMatchObject({ xApiPosting: true, cardOnDemand: false });
  });
});

describe("crispPoints (b8 line 2)", () => {
  const points = [
    "मंडी की एडवाइजरी में भी सियासी सवाल",
    "किसान पहले जाएं या मौसम देखें",
    "फसल खाली जमीन पर नहीं रखने का फरमान",
    "किसानों की मजबूरी पर किसी का ध्यान नहीं",
  ];

  it("shows points that fit whole, with no dots", () => {
    expect(crispPoints(["पुलिस ने हत्या के आरोपी को किया गिरफ्तार", "जांच जारी, परिजनों ने राहत की सांस ली"], "....")).toBe(
      "पुलिस ने हत्या के आरोपी को किया गिरफ्तार, जांच जारी, परिजनों ने राहत की सांस ली",
    );
  });

  it("long points: whole points within 130, then the given dots", () => {
    for (const dots of ["...", "...."]) {
      const body = crispPoints(points, dots);
      expect(body.endsWith(dots)).toBe(true);
      expect(xLen(body)).toBeLessThanOrEqual(BREAKING_BODY_MAX);
      expect(points.some((_, i) => body === points.slice(0, i + 1).join(", ") + dots)).toBe(true);
    }
  });

  it("goes shorter only when it is given less room, and never past it", () => {
    for (const max of [40, 70, 90]) expect(xLen(crispPoints(points, "....", max))).toBeLessThanOrEqual(max);
    expect(crispPoints(points, "...", 0)).toBe("");
    expect(crispPoints([], "...")).toBe("");
  });
});

describe("breakingDots", () => {
  it("is the same for the same headline, and mixes 3 and 4 dots across headlines", () => {
    expect(breakingDots("जयपुर में हादसा")).toBe(breakingDots("जयपुर में हादसा"));
    const seen = new Set(Array.from({ length: 50 }, (_, i) => breakingDots(`खबर ${i}`)));
    expect([...seen].sort()).toEqual(["...", "...."]);
  });

  it("reads composed and decomposed Hindi alike (NFC)", () => {
    const h = "बड़ी ख़बर";
    expect(breakingDots(h.normalize("NFD"))).toBe(breakingDots(h.normalize("NFC")));
  });
});

describe("the shared crispPoints cases (b8 decisions #11)", () => {
  // 200 real cases from the desk's posts; the frontend's Fit test reads the same file and must match every one
  const { cases } = json("./fixtures/crisp-cases.json") as { cases: { points: string[]; dots: string; max: number; expected: string }[] };

  it("matches every case", () => {
    expect(cases.length).toBe(200);
    for (const c of cases) expect(crispPoints(c.points, c.dots, c.max)).toBe(c.expected);
  });
});

describe("a desk note with no colon, the order word before 'फुलस्क्रीन' (11 Dec 2026)", () => {
  it("is taken out of the post, never its first line", () => {
    const name = "BTN_RJ_BREAKING_6200_11DEC_BN_CONTROL_lakshman_big.txt";
    const s = parseBreaking(
      `${name.replace(/\.txt$/, "")}\n\nनोट असाइमेंट पर भेजी केंद्रीय मंत्री भूपेंद्र यादव की फोटो के साथ कराएं फुलस्क्रीन\n\nबीकानेर: लक्षण राघव की रिपोर्ट, UP का चुनावी रण, केंद्रीय मंत्री भूपेंद्र यादव को कमान\n`,
      name, book,
    );
    expect(s.headline).not.toContain("फुलस्क्रीन");
    expect([s.headline, ...s.points].join(" ")).not.toContain("नोट असाइमेंट");
  });
});
