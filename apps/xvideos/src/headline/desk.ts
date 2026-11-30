// The desk's headline rule (pure), shared by the dataset builder, the model's answer and every score. A desk title on X
// is `HEADLINE <sep> TAG [<sep> TAG ...] [#hashtags @handles]`, sep "|" or "।" with or without spaces (235 of 256 dandas
// in the August + November titles have no space before them: "...दर्शन। Sikar News"). Tags are a place ("Jaipur News"),
// "Exclusive", a person, a topic ("Rajasthan Politics"). Only the part before the first separator is what the model
// writes, and only that part is compared when scoring.
//
// training/judge.py has a Python twin; both must give the same headline for test/fixtures/desk-titles.json. The steps,
// exactly (keep the character classes literal so the twin can copy them; Python's \w misses Devanagari vowel signs):
//   1. &amp; &quot; &#39; &lt; &gt; unescaped in one pass, then NFC
//   2. a trailing run of #tag / @handle tokens removed: (?:(?:^|\s+)[#@][A-Za-z0-9_ऀ-ॿ‌‍]+)+\s*$
//   3. trimmed; a leading "#Place:" removed and its word returned as leadingPlace; a leading "#Word" loses only the "#"
//   4. cut at the first "|" or "।": the headline is the text before, trimmed, trailing , : ; - (and spaces) removed;
//      the tags are the other segments split on "|" / "।", trimmed, empties dropped

import { xvSimilarity } from "./lines";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
const WORD = "[A-Za-z0-9_\\u0900-\\u097F\\u200C\\u200D]";
const TRAILING_TAGS = new RegExp(`(?:(?:^|\\s+)[#@]${WORD}+)+\\s*$`, "u");
const LEADING_PLACE = new RegExp(`^#(${WORD}+)\\s*:\\s*`, "u");
const LEADING_HASH = new RegExp(`^#(?=${WORD})`, "u");
const SEP = /[|।]/;

export interface XvDeskTitle {
  /** What the model is asked to write: the text before the first separator */
  headline: string;
  /** The segments after it ("Jaipur News", "Exclusive", "Rajasthan Politics") */
  tags: string[];
  /** The word of a leading "#Jaipur:", else "" */
  leadingPlace: string;
}

/** A desk title (or a model's headline) split by the desk rule */
export function xvSplitDeskTitle(full: string): XvDeskTitle {
  let s = full.replace(/&(?:amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e]!).normalize("NFC");
  s = s.replace(TRAILING_TAGS, "").trim();
  let leadingPlace = "";
  const place = LEADING_PLACE.exec(s);
  if (place) {
    leadingPlace = place[1]!;
    s = s.slice(place[0].length);
  } else s = s.replace(LEADING_HASH, "");
  const [head = "", ...rest] = s.split(SEP);
  return {
    headline: head.trim().replace(/[\s,:;-]+$/u, ""),
    tags: rest.map((t) => t.trim()).filter(Boolean),
    leadingPlace,
  };
}

/** Just the headline part of a desk title or a model's headline */
export const xvDeskHeadline = (full: string): string => xvSplitDeskTitle(full).headline;

// The trials' word match (scripts/_baseline.mts cover(), mirrored by judge.py): the desk's words, small words left out,
// nukta dropped; a word counts when difflib similarity >= 0.75 with one of the other text's words. The baseline drops
// the nukta before the small-word check while the list spells "बड़ा/बड़ी" with it, so those two always count: kept.
const STOP = new Set("के का की को में पर से ने है हैं और व तक भी इस यह एक किया हुआ हुई गया गई पहुंचे पहुंची बड़ा बड़ी लेकर लिए साथ आज".split(" "));
/** Two words this alike are the same word */
export const XV_WORD_LIKE = 0.75;

/** The words a headline is scored on */
export const xvScoreWords = (s: string): string[] =>
  (s.replaceAll("।", " ").replaceAll("़", "").match(/[ऀ-ॿA-Za-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOP.has(w));

/** Share of `real`'s words found in `got`, 0-1, rounded to 2 places as the baseline rounds each video */
export function xvWordCover(real: string, got: string): number {
  const r = xvScoreWords(real);
  const g = [...new Set(xvScoreWords(got).map((w) => w.toLowerCase()))];
  const found = r.filter((w) => {
    const lw = w.toLowerCase();
    return g.some((p) => p === lw || xvSimilarity(lw, p) >= XV_WORD_LIKE);
  }).length;
  return Math.round((found / Math.max(r.length, 1)) * 100) / 100;
}
