// The owner's rules of 1 Dec 2026 on what a file's name means, with names taken from the share (August to December)
import { describe, expect, it } from "vitest";
import { xvHeading, xvMarks, xvNote } from "../src/share/rules";
import { xvNextSteps } from "../src/worker/steps";

describe("done written without the x mark, or in another place", () => {
  it("is done, and the mark never reaches the caption", () => {
    const names: [string, string][] = [
      ["Done---देर रात करीब एक बजे CS V Srinivas रोम दौर से दिल्ली पहुंचे  First India News.mp4", "देर रात करीब एक बजे CS V Srinivas रोम दौर से दिल्ली पहुंचे | First India News"],
      ["....x..done...PM Modi ने संविधान दिवस पर दी देशवासियों को शुभकामनाएं  Constitution Day 2026.mp4", "PM Modi ने संविधान दिवस पर दी देशवासियों को शुभकामनाएं | Constitution Day 2026"],
      ["xx...done भणियाणा में कांग्रेस के बरकत खान निर्विरोध उपप्रधान निर्वाचित  Jaisalmer News .mp4", "भणियाणा में कांग्रेस के बरकत खान निर्विरोध उपप्रधान निर्वाचित | Jaisalmer News"],
      ["xx...doneअनियंत्रित होकर गाड़ी पलटने से सरपंच पुत्र की मौत का मामला.mp4", "अनियंत्रित होकर गाड़ी पलटने से सरपंच पुत्र की मौत का मामला"],
      ["done.....IAS Shikhar Agrawal FIR Case  शिखर अग्रवाल को मिलेगी राहत.mp4", "IAS Shikhar Agrawal FIR Case | शिखर अग्रवाल को मिलेगी राहत"],
    ];
    for (const [name, heading] of names) expect([xvMarks(name).done, xvHeading(name)]).toEqual([true, heading]);
    expect(["Done JC ir.mp4", "DOne X....JAIPURRR.mp4", "X....donw......कूनो.mp4", "done.....CM(0).mp4"].map((n) => xvMarks(n).done)).toEqual([true, true, true, true]);
    expect(xvMarks("DOne X....JAIPURRR.mp4").title).toBe("JAIPURRR");
  });

  it("is not read into words that only look like it", () => {
    for (const n of ["Drone show in Jaipur.mp4", "x...donkey fair.mp4", "Doneshwar mandir.mp4", "पोकरण में स्वदेशी Anti-drone system का सफल ट्रायल.mp4"]) expect([n, xvMarks(n).done]).toEqual([n, false]);
  });
});

describe("the desk's notes at the start of a name", () => {
  it("become two English words of warning and leave the heading", () => {
    const cases: [string, string, string][] = [
      ["htwa di.........संविधान दिवस पर कनोडिया गर्ल्स कॉलेज पहुंचे मुख्य सचिव.mp4", "Marked removed", "संविधान दिवस पर कनोडिया गर्ल्स कॉलेज पहुंचे मुख्य सचिव"],
      ["Hatva di..................---भरतपुर संभाग की बैठक में दो नेताओं में तकरार.mp4", "Marked removed", "भरतपुर संभाग की बैठक में दो नेताओं में तकरार"],
      ["Hata diya..................अवैध वसूली का वीडियो बनाया तो भागते दिखे अधिकारी.mp4", "Marked removed", "अवैध वसूली का वीडियो बनाया तो भागते दिखे अधिकारी"],
      ["galat......ACB Trap उदयपुर में सबसे बड़ा धमाका.mp4", "Marked wrong", "ACB Trap उदयपुर में सबसे बड़ा धमाका"],
      ["x...galat........बंद मकान में मिला शव, जांच शुरू.mp4", "Marked wrong", "बंद मकान में मिला शव, जांच शुरू"],
      ["Ye nhi----21वां पावन वर्षायोग और महापर्व का आयोजन.mp4", "Don't post", "21वां पावन वर्षायोग और महापर्व का आयोजन"],
    ];
    for (const [name, note, heading] of cases) expect([xvNote(name), xvHeading(name)]).toEqual([note, heading]);
    expect(["Nahi lgani hai Ye...........HEMANT MEENA.mp4", "nahi lagani.......vikas.mp4", "pahle lga chuke......jc.mp4", "lgai hui hai.....modi.mp4"].map(xvNote)).toEqual(["Don't post", "Don't post", "Already used", "Already used"]);
    expect(xvMarks("galat..........om birla.mp4").title).toBe("om birla");
  });

  it("is only a note when the desk's dots or dashes set it apart", () => {
    for (const n of ["Galat tareeke se bani sadak.mp4", "गलत इलाज से मरीज की मौत का आरोप, परिजनों का हंगामा.mp4", "Live.............CM कर रहे संवाद.mp4"]) expect([n, xvNote(n)]).toEqual([n, null]);
  });
});

describe("marks that would otherwise leave a posted video showing as not posted", () => {
  it("reads the x and done marks written after a note", () => {
    expect(xvMarks("galat.......X....done...JAIPUR POLICE ACTION ON MAFIA.mp4")).toEqual({ picked: true, done: true, title: "JAIPUR POLICE ACTION ON MAFIA" });
    expect(xvMarks("htwa di....done....ACB action on officer.mp4")).toMatchObject({ done: true, title: "ACB action on officer" });
    expect(xvMarks("galat.......X.....KOTA.mp4")).toEqual({ picked: true, done: false, title: "KOTA" });
    expect(xvNote("galat.......X....done...JAIPUR POLICE.mp4")).toBe("Marked wrong");
  });

  it("reads a done typed straight onto a capital letter after the x mark, and only then", () => {
    const name = "x..donePM मोदी ने सांसद से की मुलाकात.mp4";
    expect([xvMarks(name).done, xvHeading(name)]).toEqual([true, "PM मोदी ने सांसद से की मुलाकात"]);
    expect(["x...donkey fair.mp4", "x..Doneshwar mandir.mp4", "x..doneshwar.mp4", "donePM visit.mp4"].map((n) => xvMarks(n).done)).toEqual([false, false, false, false]);
  });
});

describe("which names are the caption, and which ask the AI", () => {
  const next = xvNextSteps({ speech: true, headline: true });
  const run = (name: string) => {
    const clip = { heading: xvHeading(name) };
    return { caption: clip.heading, after: next.afterProbe(clip) };
  };

  it("takes a name with Hindi over 15 characters as the caption, however few its words, and runs nothing on it", () => {
    expect(run("जयपुर में भीषण आग.mp4")).toEqual({ caption: "जयपुर में भीषण आग", after: null });
    expect(run("Amit Shah का बयान.mp4")).toEqual({ caption: "Amit Shah का बयान", after: null });
  });

  it("takes a long English name as the caption too, as it is, and runs nothing on it", () => {
    const names: [string, string][] = [
      ["HARYANA CM NAYAB IN MURTHAL SONIPAT.mpg", "HARYANA CM NAYAB IN MURTHAL SONIPAT"],
      ["x...amit shah on rahul gandhi.mp4", "amit shah on rahul gandhi"],
      ["Discussion on the book  at Ashok Club.mp4", "Discussion on the book | at Ashok Club"],
      ["WhatsApp Video 2026-11-29 at 21.05.56.mp4", "WhatsApp Video 2026-11-29 at 21.05.56"],
    ];
    for (const [name, heading] of names) expect(run(name)).toEqual({ caption: heading, after: null });
  });

  it("leaves a name of 15 characters or less to be read as before", () => {
    for (const n of ["VENUGOPAL.mp4", "x...om birla.mp4", "जयपुर आग.mp4", "bikaner news.mp4"]) expect(run(n)).toEqual({ caption: null, after: "read" });
    expect(xvNextSteps({ speech: false, headline: true }).afterProbe({ heading: null })).toBe("headline");
  });
});
