// Safety rules around the model's headline (pure), added after the 30 Nov 2026 fact check of 78 videos: the model wrote
// wrong names, titles, days and events, and the number check caught none of them.
//
//   xvWriteByHand     videos the model should not write at all: no headline bar (greetings, speech-only clips) and speed
//                     news (several unrelated stories, which the model joined into one)
//   xvHeadlineChecks  what the editor is asked to check: words of the headline that the screen text and speech do not
//                     hold, and day words. A warning is a prompt to look, and no warning is not proof the headline is right:
//                     a wrong word that IS somewhere on the screen passes.

import { xvScoreWords, XV_WORD_LIKE } from "./desk";
import { xvIsLogoLine, xvSimilarity } from "./lines";

/** "SPEED NEWS" as the screen read gives it (any case, with or without the space or the slash between the words) */
const SPEED_NEWS = /speed\s*\/?\s*news/i;

/** Why the desk offers no headline for a video whatever the model would write, or null */
export function xvWriteByHand(bar: readonly string[], other: readonly string[]): string | null {
  if ([...bar, ...other].some((l) => SPEED_NEWS.test(l))) return "speed news with several stories: write it by hand";
  if (!bar.some((l) => l.trim() && !xvIsLogoLine(l))) return "no headline bar on the video: write it by hand";
  return null;
}

/** Day words the model has swapped ("कल" on the screen written as "आज", 30 Nov): the editor always checks them */
const DAY_WORDS = ["आज", "कल", "परसों"];
/** Words a headline may add without the video holding them: they carry no fact */
const FREE = new Set("बड़ी बड़ा खबर मामला लेकर दौरान तहत वाले वाली होगा होगी होंगे करेंगे किए दिए दी दिया".split(" ").map((w) => w.replaceAll("़", "")));
/** Words listed in one warning; more would not be read */
const MAX_WORDS = 6;

const wordsOf = (s: string): string[] => s.normalize("NFC").replaceAll("़", "").replace(/[।॥]/g, " ").match(/[ऀ-ॿA-Za-z0-9]+/g) ?? [];

/** The headline's words that nothing in `input` is alike to (the score's own word rule, src/headline/desk.ts) */
export function xvWordsNotInInput(headline: string, input: string): string[] {
  const have = [...new Set(wordsOf(input).map((w) => w.toLowerCase()))];
  const missing = xvScoreWords(headline.normalize("NFC")).filter((w) => {
    // Numbers have their own check (numbers.ts)
    if (/\d/.test(w) || FREE.has(w)) return false;
    const lw = w.toLowerCase();
    return !have.some((p) => p === lw || xvSimilarity(lw, p) >= XV_WORD_LIKE);
  });
  return [...new Set(missing)];
}

/** The warnings shown with a suggested headline, in the editor's words; empty when there is nothing to point at */
export function xvHeadlineChecks(headline: string, input: string, unknownNumbers: readonly string[] = []): string[] {
  const out: string[] = [];
  if (unknownNumbers.length) out.push(`Check these numbers, not found in the video text: ${unknownNumbers.join(", ")}`);
  const words = xvWordsNotInInput(headline, input).filter((w) => !DAY_WORDS.includes(w));
  const list = (w: string[]) => `${w.slice(0, MAX_WORDS).join(", ")}${w.length > MAX_WORDS ? ` and ${w.length - MAX_WORDS} more` : ""}`;
  // Hindi first: an English word is often only the model's spelling of a Hindi name on the screen
  const latin = words.filter((w) => /^[A-Za-z]+$/.test(w));
  const other = words.filter((w) => !latin.includes(w));
  if (other.length) out.push(`Check these words, not found in the video text: ${list(other)}`);
  if (latin.length) out.push(`Check these English names and words (the screen may have them in Hindi): ${list(latin)}`);
  const days = DAY_WORDS.filter((d) => wordsOf(headline).includes(d));
  if (days.length) out.push(`Check the day: ${days.join(", ")}`);
  return out;
}
