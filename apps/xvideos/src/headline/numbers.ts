// The number check (pure): numbers in a model's headline that appear nowhere in what the model was sent (bar lines,
// other screen text, the speech used). 4 of 54 November headlines with numbers had one ("5 दिवसीय", "20 लोगों", "2026"
// with none of them on the screen or in the speech). The model client asks once more when it finds one; the worker
// keeps the numbers that stay unknown with the draft (XvHeadlineResult.unknownNumbers), so the desk can check them.
//
// A number is a run of digits (0-9 or Devanagari ०-९, normalised to 0-9) with "," or "." inside it: "1,500" and
// "1,50,000" lose their commas, "2.5" keeps its point, "02" is "2". A number word in the input ("पांच", "बीस") makes
// its number known too, so "5 दिवसीय" from "पांच दिवसीय" is not flagged; the headline's own words are not read as
// numbers (only digits are checked).

const DEVANAGARI_DIGITS = /[०-९]/g;
const NUMBER = /[0-9](?:[0-9]|[.,](?=[0-9]))*/g;

/** Number words as the desk and the screen write them (spelling variants included) */
const WORDS: Record<string, string> = {
  एक: "1", दो: "2", तीन: "3", चार: "4", पांच: "5", पाँच: "5", छह: "6", छः: "6", छे: "6", सात: "7", आठ: "8", नौ: "9", दस: "10",
  ग्यारह: "11", बारह: "12", तेरह: "13", चौदह: "14", पंद्रह: "15", पन्द्रह: "15", सोलह: "16", सत्रह: "17", अठारह: "18", उन्नीस: "19",
  बीस: "20", पच्चीस: "25", तीस: "30", चालीस: "40", पचास: "50", साठ: "60", सत्तर: "70", अस्सी: "80", नब्बे: "90", सौ: "100",
  हजार: "1000", हज़ार: "1000",
};
// Letters and signs only: the danda (U+0964, U+0965) is inside the block but ends a word
const WORD = /[\u0900-\u0963\u0966-\u097F]+/g;

/** "०५" -> "05" */
const asciiDigits = (s: string) => s.replace(DEVANAGARI_DIGITS, (d) => String(d.charCodeAt(0) - 0x966));

/** One number as compared: commas gone, leading zeros gone ("02" -> "2", "0.5" stays) */
function canonical(raw: string): string {
  const n = raw.replace(/,/g, "");
  const [whole = "", frac] = n.split(".", 2);
  const w = whole.replace(/^0+(?=[0-9])/, "");
  return frac === undefined ? w : `${w}.${frac}`;
}

/** The numbers written in digits in `text`, in order, each once */
export function xvNumbersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of asciiDigits(text.normalize("NFC")).match(NUMBER) ?? []) {
    const n = canonical(m);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Every number the input holds: in digits, and as a number word */
function knownNumbers(input: string): Set<string> {
  const text = input.normalize("NFC");
  const known = new Set(xvNumbersIn(text));
  for (const w of text.match(WORD) ?? []) {
    const n = WORDS[w];
    if (n) known.add(n);
  }
  return known;
}

/** The headline's numbers that appear nowhere in the input the prompt was built from (empty: all are there) */
export function xvUnknownNumbers(headline: string, input: string): string[] {
  const found = xvNumbersIn(headline);
  if (!found.length) return [];
  const known = knownNumbers(input);
  return found.filter((n) => !known.has(n));
}

/** The text the prompt was built from, as the number check reads it: kept bar lines, other screen text, speech used */
export const xvPromptInput = (bar: readonly string[], other: readonly string[], speech: string): string => [...bar, ...other, speech].join("\n");
