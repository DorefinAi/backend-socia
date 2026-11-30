// The safety rules around the model's headline (src/headline/checks.ts), on cases from the 30 Nov 2026 fact check.

import { describe, expect, it } from "vitest";
import { xvHeadlineChecks, xvWordsNotInInput, xvWriteByHand } from "../src/headline/checks";

describe("videos to write by hand", () => {
  it("a video with no headline bar (greetings, speech only)", () => {
    expect(xvWriteByHand([], ["PCC चीफ"])).toBe("no headline bar on the video: write it by hand");
  });

  it("speed news, however the screen read spells it", () => {
    for (const line of ["SPEED NEWS", "SPeeD News", "speed/news", "SPEEDNEWS"]) {
      expect(xvWriteByHand(["लोकसभा में नया बिल"], [line])).toBe("speed news with several stories: write it by hand");
    }
    expect(xvWriteByHand(["SPEED NEWS"], [])).toMatch(/speed news/);
  });

  it("a bar that is only the misread BREAKING NEWS logo is no bar", () => {
    expect(xvWriteByHand(["RPEAKINC NEAS"], [])).toBe("no headline bar on the video: write it by hand");
    expect(xvWriteByHand(["RPEAKINC NEAS", "विद्युत भवन में कल एकजुट होंगे"], [])).toBeNull();
  });

  it("ends a word at the danda", () => {
    expect(xvWordsNotInInput("बिजली कार्मिक", "बिजली कार्मिक।")).toEqual([]);
  });

  it("not a video with a bar line", () => {
    expect(xvWriteByHand(["विद्युत भवन में कल एकजुट होंगे बिजली कार्मिक"], ["जयपुर"])).toBeNull();
  });
});

describe("what the editor is asked to check", () => {
  const input = "विद्युत भवन में कल एकजुट होंगे बिजली कार्मिक\nबिजली कर्मचारियों का कल जयपुर में शक्ति प्रदर्शन";

  it("points at a word the video does not hold", () => {
    expect(xvWordsNotInInput("बिजली कर्मचारियों का जयपुर में संयुक्त शक्ति प्रदर्शन", input)).toEqual(["संयुक्त"]);
    // English words are listed apart, after the others, so they never push a doubtful word out of the list
    expect(xvHeadlineChecks("Ashok Gehlot का संबोधन", "PCC चीफ")).toEqual([
      "Check these words, not found in the video text: संबोधन",
      "Check these English names and words (the screen may have them in Hindi): Ashok, Gehlot",
    ]);
  });

  it("lets a lost vowel sign pass, as the score's word rule does", () => {
    expect(xvWordsNotInInput("पूर्व सांसद", "पर्व सांसद")).toEqual([]);
  });

  it("always points at a day word, even one that is on the screen", () => {
    expect(xvHeadlineChecks("बिजली कर्मचारियों का आज शक्ति प्रदर्शन", input)).toContain("Check the day: आज");
    expect(xvHeadlineChecks("बिजली कर्मचारियों का कल शक्ति प्रदर्शन", input)).toEqual(["Check the day: कल"]);
  });

  it("names the numbers still unknown, and says nothing when there is nothing to point at", () => {
    expect(xvHeadlineChecks("बिजली कार्मिक", input, ["20"])).toEqual(["Check these numbers, not found in the video text: 20"]);
    expect(xvHeadlineChecks("बिजली कार्मिक", input)).toEqual([]);
  });

  it("cuts a long word list short", () => {
    const [line] = xvHeadlineChecks("alpha bravo charlie delta echo foxtrot golf hotel", "कुछ नहीं");
    expect(line).toBe("Check these English names and words (the screen may have them in Hindi): alpha, bravo, charlie, delta, echo, foxtrot and 2 more");
  });
});
