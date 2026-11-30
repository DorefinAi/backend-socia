import { describe, expect, it } from "vitest";
import { xvHeadlineDrop } from "../training/pairs";
import { xvTopicOf } from "../training/topics";
import { xvDayCoverage, xvUsableReport, type XvPostRow } from "../training/usable";

describe("xvTopicOf", () => {
  it("puts panchayat and local elections first, from the headline or its tags", () => {
    expect(xvTopicOf("मनोहरपुर-खेड़ला पंचायत समिति में रागिनी जाटव निर्विरोध बनी प्रधान | Dausa News")).toBe("panchayat");
    expect(xvTopicOf("भाजपा प्रत्याशी नंदू देवी जाट बनी उप प्रधान | Jaipur News")).toBe("panchayat");
    expect(xvTopicOf("कांग्रेस की बड़ी जीत | Rajasthan Panchayat Election Result 2026")).toBe("panchayat");
    expect(xvTopicOf("गौरव चौहान बने छत्तरगढ़ से प्रधान । Rajasthan Pradhan Chunav 2026")).toBe("panchayat");
    expect(xvTopicOf("निकाय चुनाव को लेकर तैयारी तेज")).toBe("panchayat");
  });

  it("does not read a longer word or a name as a panchayat word", () => {
    expect(xvTopicOf("प्रधानमंत्री मोदी का जयपुर दौरा")).toBe("politics");
    expect(xvTopicOf("Dharmendra Pradhan ने किया शिक्षा नीति पर संवाद")).toBe("government");
  });

  it("then crime and accident, politics, government, else other", () => {
    expect(xvTopicOf("अनियंत्रित होकर सर्विस लाइन में जा घुसा ट्रोला, हादसे में 1 की मौत")).toBe("crime");
    expect(xvTopicOf("मानसरोवर थाना इलाके की घटना, पार्टी ने भेज दिए नकली नोट")).toBe("crime");
    expect(xvTopicOf("Ashok Gehlot ने Budget Files में उठाया खेलों का मामला")).toBe("politics");
    expect(xvTopicOf("Rajasthan में कृषि भूमि के गैर-कृषि उपयोग के लिए नए नियम लागू")).toBe("government");
    expect(xvTopicOf("3 दिवसीय ऋषि मेले का आज से आगाज")).toBe("other");
    expect(xvTopicOf("कथा वाचक जया किशोरी पहुंची कोलकाता से जयपुर एयरपोर्ट")).toBe("other");
  });
});

describe("xvHeadlineDrop", () => {
  it("drops as the build does: too short, promo, too long, a left-over News tag", () => {
    expect(xvHeadlineDrop("जयपुर में हादसा")).toBe("tooShort");
    expect(xvHeadlineDrop("देखिए First India पर आज रात की बड़ी खबरें")).toBe("promo");
    expect(xvHeadlineDrop("खबर ".repeat(40).trim())).toBe("tooLong");
    expect(xvHeadlineDrop("सड़क हादसे में दो लोगों की मौत मौके पर Bikaner News")).toBe("newsTail");
    expect(xvHeadlineDrop("सड़क हादसे में दो लोगों की मौत, पुलिस मौके पर")).toBeNull();
  });
});

describe("xvDayCoverage", () => {
  it("is complete when posts start by 10:00, run past 20:00 and never pause over 4 hours", () => {
    expect(xvDayCoverage(["08:00", "11:30", "15:00", "18:30", "21:00"])).toEqual({ first: "08:00", last: "21:00", maxGapH: 3.5, complete: true });
    expect(xvDayCoverage(["11:57", "23:37"]).complete).toBe(false);
    expect(xvDayCoverage(["07:23", "12:33"]).complete).toBe(false);
    expect(xvDayCoverage(["08:00", "13:00", "21:00"])).toMatchObject({ maxGapH: 8, complete: false });
  });

  it("leaves posts before 06:00 (the night before's run) out of the coverage", () => {
    expect(xvDayCoverage(["00:03", "07:30", "10:00", "13:00", "16:00", "19:00", "22:00"])).toMatchObject({ first: "07:30", complete: true });
    expect(xvDayCoverage([])).toMatchObject({ complete: false });
  });
});

describe("xvUsableReport", () => {
  const caption = (title: string) => `${title}\n\n#FINVideo #RajasthanWithFirstIndia`;
  const post = (id: string, at: string, title: string, folder = "a", cap: string | null = null): XvPostRow => ({ post_id: id, posted_ist: at, title, caption: cap ?? caption(title), folder });
  const fullDay = (day: string, n: number, folder = "b"): XvPostRow[] =>
    Array.from({ length: n }, (_, i) => post(`${day}-${i}`, `${day} ${String(8 + Math.floor((i * 14) / Math.max(n - 1, 1))).padStart(2, "0")}:00`, `सड़क हादसे में ${day} को ${i} नंबर वाहन चालक की मौत, पुलिस मौके पर | Jaipur News`, folder));

  const rows: XvPostRow[] = [
    post("1", "2026-08-01 09:00", "पंचायत समिति में रागिनी जाटव निर्विरोध बनी प्रधान | Dausa News"),
    post("1", "2026-08-01 09:00", "पंचायत समिति में रागिनी जाटव निर्विरोध बनी प्रधान | Dausa News", "b"),
    // The same story again, spelt with a nukta and other spaces
    post("2", "2026-08-01 10:00", "पंचायत  समिति में रागिनी जाटव निर्विरोध बनी प्रधान | Dausa News"),
    post("3", "2026-08-01 11:00", "CS V Srinivas inspects Khadya Bhawan | Jaipur News"),
    post("4", "2026-08-01 12:00", "Jagdish Chandra के साथ आज की बड़ी बहस और चर्चा", "a", "Jagdish Chandra #FINVideo"),
    post("5", "2026-08-01 13:00", "मुख्यमंत्री ने की बड़ी घोषणा, किसानों को राहत | Jaipur News", "a", "no tag"),
    post("6", "2026-09-02 13:00", "देखिए First India पर आज रात की बड़ी खबरें और अपडेट"),
    ...fullDay("2026-09-05", 8),
    ...fullDay("2026-09-06", 6),
    ...fullDay("2026-11-21", 8),
  ];

  it("counts the funnel: unique ids, Hindi headline, news, one per story", () => {
    const r = xvUsableReport(rows, { testSize: { min: 10, max: 20 } });
    expect(r.posts).toBe(rows.length);
    expect(r.unique).toBe(rows.length - 1);
    expect(r.dropped).toEqual({ duplicatePostIds: 1, noHindiHeadline: 1, kinds: { jc: 1, "no-fin": 1, promo: 1 }, duplicateHeadlines: 1 });
    expect(r.usable).toBe(1 + 8 + 6 + 8);
    expect(r.folders).toEqual([
      { folder: "a", posts: 6, newPosts: 6 },
      { folder: "b", posts: 23, newPosts: 22 },
    ]);
  });

  it("counts by month and topic", () => {
    const r = xvUsableReport(rows);
    expect(r.byMonth).toEqual({ "2026-08": 1, "2026-09": 14, "2026-11": 8 });
    expect(r.byTopic).toEqual({ panchayat: 1, crime: 22, politics: 0, government: 0, other: 0 });
    expect(r.byMonthTopic["2026-08"]).toMatchObject({ panchayat: 1 });
  });

  it("offers only complete, unused days as test days, and picks enough of them", () => {
    const r = xvUsableReport(rows, { testSize: { min: 10, max: 20 } });
    expect(r.days.find((d) => d.day === "2026-08-01")).toMatchObject({ excluded: true, complete: false });
    expect(r.days.find((d) => d.day === "2026-11-21")).toMatchObject({ excluded: true, complete: true });
    expect(r.candidateDays).toEqual([
      { day: "2026-09-05", usable: 8, posts: 8 },
      { day: "2026-09-06", usable: 6, posts: 6 },
    ]);
    expect(r.suggestedTest).toEqual({ days: ["2026-09-05", "2026-09-06"], usable: 14, enough: true });
    expect(xvUsableReport(rows).suggestedTest).toMatchObject({ usable: 14, enough: false });
  });
});
