import { describe, expect, it } from "vitest";
import { xvNumbersIn, xvPromptInput, xvUnknownNumbers } from "../src/headline/numbers";

describe("xvNumbersIn", () => {
  it("reads digit runs, Devanagari digits as 0-9, commas inside dropped, leading zeros dropped", () => {
    expect(xvNumbersIn("जुलाई २०२४ में घोषणा, हर साल 50 करोड़")).toEqual(["2024", "50"]);
    expect(xvNumbersIn("1,500 लोग, 1,50,000 रुपये")).toEqual(["1500", "150000"]);
    expect(xvNumbersIn("केस नंबर 02, 2.5 किलो")).toEqual(["2", "2.5"]);
  });

  it("keeps a sentence's comma or point out of the number, and lists each number once", () => {
    expect(xvNumbersIn("साल 2026. फिर 2026, और 10:30 बजे")).toEqual(["2026", "10", "30"]);
    expect(xvNumbersIn("कोई संख्या नहीं")).toEqual([]);
  });
});

describe("xvUnknownNumbers", () => {
  const input = xvPromptInput(["'खेलो राजस्थान यूथ गेम्स' को लेकर खड़े किए सवाल", "कहा-'जुलाई २०२४ में घोषणा, हर साल 50 करोड़ की'"], ["केस नंबर 02"], "");

  it("finds nothing when every number is in the input, whatever digits or commas it is written in", () => {
    expect(xvUnknownNumbers("जुलाई 2024 में घोषणा, हर साल 50 करोड़ देने का वादा", input)).toEqual([]);
    expect(xvUnknownNumbers("केस नंबर 2 पर सुनवाई", input)).toEqual([]);
    expect(xvUnknownNumbers("1500 लोग पहुंचे", "1,500 लोग पहुंचे")).toEqual([]);
    expect(xvUnknownNumbers("१५०० लोग पहुंचे", "1500 लोग")).toEqual([]);
  });

  it("lists the headline's numbers the input does not hold (the November cases)", () => {
    expect(xvUnknownNumbers("5 दिवसीय मेले का आगाज, 20 लोगों का सम्मान", "मेले का आगाज\nलोगों का सम्मान")).toEqual(["5", "20"]);
    expect(xvUnknownNumbers("फरवरी 2026 में फिर 50 करोड़ की घोषणा", input)).toEqual(["2026"]);
  });

  it("counts a number word in the input as its number", () => {
    expect(xvUnknownNumbers("5 दिवसीय ऋषि मेले का आगाज", "पांच दिवसीय ऋषि मेला")).toEqual([]);
    expect(xvUnknownNumbers("हादसे में 20 घायल", "हादसे में बीस लोग घायल")).toEqual([]);
  });

  it("does not read the headline's own number words: only digits are checked", () => {
    expect(xvUnknownNumbers("दो लोगों की मौत", "हादसा")).toEqual([]);
    expect(xvUnknownNumbers("", input)).toEqual([]);
  });

  it("builds the input from the kept bar lines, other text and the speech used", () => {
    expect(xvPromptInput(["a"], ["b", "c"], "d")).toBe("a\nb\nc\nd");
    expect(xvUnknownNumbers("3 घायल", xvPromptInput([], [], "खबर है कि 3 लोग घायल"))).toEqual([]);
  });
});
