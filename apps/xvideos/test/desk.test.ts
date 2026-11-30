// The desk's headline rule (src/headline/desk.ts) on the shared vectors training/judge.py's twin also loads, and the
// trials' word match it carries.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { xvDeskHeadline, xvScoreWords, xvSplitDeskTitle, xvWordCover } from "../src/headline/desk";

const vectors = JSON.parse(readFileSync(new URL("./fixtures/desk-titles.json", import.meta.url), "utf8")) as { full: string; headline: string; tags: string[]; leadingPlace: string }[];

describe("the desk rule", () => {
  it.each(vectors.map((v) => [v.full, v] as const))("splits %s", (full, v) => {
    expect(xvSplitDeskTitle(full)).toEqual({ headline: v.headline, tags: v.tags, leadingPlace: v.leadingPlace });
  });

  it("cuts at the first separator only, so a sentence-ending danda ends the headline too", () => {
    expect(xvSplitDeskTitle("पहली बात हुई। दूसरी बात | Kota News")).toEqual({ headline: "पहली बात हुई", tags: ["दूसरी बात", "Kota News"], leadingPlace: "" });
  });

  it("drops a trailing run of hashtags and handles in Hindi too, not one inside the text", () => {
    expect(xvDeskHeadline("जयपुर में #बारिश का कहर #राजस्थान @FirstIndiaNews")).toBe("जयपुर में #बारिश का कहर");
    expect(xvSplitDeskTitle("#FINVideo")).toEqual({ headline: "", tags: [], leadingPlace: "" });
  });

  it("strips trailing , : ; - but keeps ! ? and quotes", () => {
    expect(xvDeskHeadline("मंत्री बोले 'सब ठीक है' ;- | X")).toBe("मंत्री बोले 'सब ठीक है'");
    expect(xvDeskHeadline("क्या होगा अब? । Jaipur News")).toBe("क्या होगा अब?");
  });

  it("unescapes once: &amp;lt; stays &lt;", () => {
    expect(xvDeskHeadline("A &amp;lt; B &quot;C&quot; &#39;D&#39;")).toBe("A &lt; B \"C\" 'D'");
  });

  it("composes to NFC", () => {
    expect(xvDeskHeadline("क़")).toBe("क़".normalize("NFC"));
  });
});

describe("the trials' word match", () => {
  it("leaves out small words and the nukta, matches words at 0.75 likeness, rounds to 2 places", () => {
    expect(xvScoreWords("जयपुर में बड़ी घटना")).toEqual(["जयपुर", "बडी", "घटना"]);
    expect(xvWordCover("मुख्यमंत्री भजनलाल शर्मा", "मुख्यमंत्री भजनलाल")).toBe(0.67);
    // One OCR slip still counts as the word ("जयपर" ~ "जयपुर")
    expect(xvWordCover("जयपुर हादसा", "जयपर में हादसा")).toBe(1);
    expect(xvWordCover("", "x")).toBe(0);
  });
});
