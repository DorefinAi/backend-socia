// The district check (pure): the model's district_english as one of the directory's canonical Rajasthan district tags
// (apps/worker/config/rajasthan-places.json, loaded by src/compose/compose.ts), or blank. Measured on 71 November dev
// videos with a desk district: 7 wrong (spelling slips "Jhunjunu" for Jhunjhunu, a tehsil "Hindoli" for Bundi) and 5
// blank where the desk wrote Jaipur. The directory has, per district, its tag ("Jhunjhunu", "SawaiMadhopur"), its Hindi
// names and its towns/tehsils in Hindi only ("हिंडोली"), so a Latin town name is matched on the town's romanised Hindi.
//
// In order, the first that answers wins:
//   1. exact      the canonical tag, case, spaces and punctuation ignored ("sawai madhopur" -> SawaiMadhopur), or a
//                 5+ letter part of a two-part tag ("Kotputli" -> KotputliBehror), or the first word ("Jaipur Rural")
//   2. spelling   similarity >= 0.8 (xvSimilarity, difflib's ratio) to one tag or tag part ("Jhunjunu" -> Jhunjhunu)
//   3. town       a Hindi name the directory knows ("हिंडोली"), or a Latin name >= 0.85 like one town's romanised Hindi
//                 name ("Hindoli" -> Bundi); only when every best match is in one district
//   A given name none of these place (Delhi, a typo too far off) stays blank: never guessed from the screen instead.
//   4. place      no district given: the model's place_hindi in the directory
//   5. screen     still none: a place tag (an other-text line of up to 3 words, "निवाई से LIVE") naming exactly one
//                 district by any name the directory knows; else the bar and the longer lines, by district names only,
//                 when all of them together name exactly one district. Measured on the November runs before this was
//                 tightened, reading towns on the bar line by line was right once and wrong three times (a statewide
//                 roundup naming जयपुर on a Bikaner clip, रामगढ़ विषधारी read as Alwar's रामगढ़)
// Steps 4-5 are skipped when the model's state is outside Rajasthan, and a line (or place) naming another state is
// skipped: a story outside Rajasthan stays blank.

import { xvSimilarity } from "./lines";

/** A district as the directory gives it (compose.ts Place): its tag, a matcher on plain text, its Hindi names and towns */
export interface XvDistrictPlace {
  tag: string;
  terms: { test(text: string): boolean };
  /** The district's own Hindi names (rajasthan-places.json hi) */
  names?: readonly string[];
  /** Its towns and tehsils in Hindi (towns[].hi); without names and towns a Latin town name is not placed */
  towns?: readonly string[];
}

export type XvDistrictHow = "exact" | "spelling" | "town" | "place" | "screen" | "outside" | "unknown" | "none";

export interface XvDistrictFix {
  /** A canonical tag, or "" */
  district: string;
  /** Which step answered; "outside" / "unknown" / "none" when blank (state outside, a name not placed, nothing found) */
  how: XvDistrictHow;
}

/** Similarity to a tag (or tag part) that counts as the same name misspelt */
export const XV_DISTRICT_LIKE = 0.8;
/** Similarity to a town's romanised name: higher, there are ~650 towns */
export const XV_TOWN_LIKE = 0.85;

const NUKTA = /़/g;
const DEVA = /[ऀ-ॿ]/;
/** As the directory's matcher compares (compose.ts plain): NFC, nukta left out */
const plain = (s: string) => s.normalize("NFC").replace(NUKTA, "");

/** A Latin name as compared: letters only, lowercased, common spelling variants folded, doubled letters single */
export function xvLatinKey(s: string): string {
  return s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/ph/g, "f")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/q/g, "k")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/ay(?![aeiou])/g, "ai")
    .replace(/au/g, "o")
    .replace(/ai/g, "e")
    .replace(/(.)\1+/g, "$1");
}

const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n", प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", व: "v", श: "sh",
  ष: "sh", स: "s", ह: "h",
};
/** A consonant with a nukta reads differently: ड़ is "r" (गढ़ -> garh) */
const NUKTA_CONSONANTS: Record<string, string> = { ड: "r", ढ: "rh", क: "k", ख: "kh", ग: "g", ज: "j", फ: "f" };
const VOWELS: Record<string, string> = { अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऋ: "ri" };
const SIGNS: Record<string, string> = { "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ृ": "ri" };
const VIRAMA = "्";
const NASAL = /[ँं]/;

/** One romanised unit: a consonant, a vowel, the inherent "a" (schwa) or a nasal */
type Unit = { text: string; kind: "c" | "v" | "schwa" | "nasal" };
const isVowel = (u: Unit | undefined) => !!u && (u.kind === "v" || u.kind === "schwa");
const isConsonant = (u: Unit | undefined) => !!u && (u.kind === "c" || u.kind === "nasal");

/**
 * A Hindi name in Latin letters, close to how the desk spells it in English: the inherent "a" after a consonant unless
 * a vowel sign or virama follows; that "a" (never a written "ा") is dropped at a word's end and, right to left, between
 * a vowel-consonant and a consonant-vowel ("नवलगढ़" -> navalgarh, "किशनगढ़" -> kishangarh); a nasal at a word's end
 * is dropped ("झुंझुनूं" -> jhunjhunu)
 */
export function xvRomanise(hindi: string): string {
  const cs = [...hindi.normalize("NFC")];
  const words: Unit[][] = [[]];
  const push = (u: Unit) => words[words.length - 1]!.push(u);
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]!;
    let base = CONSONANTS[c];
    if (base !== undefined) {
      if (cs[i + 1] === "\u093C") {
        base = NUKTA_CONSONANTS[c] ?? base;
        i++;
      }
      push({ text: base, kind: "c" });
      const next = cs[i + 1];
      if (next === VIRAMA) i++;
      else if (next && SIGNS[next] !== undefined) {
        push({ text: SIGNS[next]!, kind: "v" });
        i++;
      } else push({ text: "a", kind: "schwa" });
      continue;
    }
    if (VOWELS[c] !== undefined) push({ text: VOWELS[c]!, kind: "v" });
    else if (NASAL.test(c)) push({ text: "n", kind: "nasal" });
    else if (c === "\u0903") push({ text: "h", kind: "c" });
    else if (/\s|-/.test(c) && words[words.length - 1]!.length) words.push([]);
  }
  return words
    .map((w) => {
      let u = [...w];
      while (u.length > 2 && (u[u.length - 1]!.kind === "schwa" || u[u.length - 1]!.kind === "nasal")) u.pop();
      for (let i = u.length - 2; i >= 2; i--) {
        if (u[i]!.kind !== "schwa") continue;
        if (isVowel(u[i - 2]) && isConsonant(u[i - 1]) && isConsonant(u[i + 1]) && isVowel(u[i + 2])) u = [...u.slice(0, i), ...u.slice(i + 1)];
      }
      return u.map((x) => x.text).join("");
    })
    .filter(Boolean)
    .join(" ");
}

/** "KotputliBehror" -> ["Kotputli", "Behror"] */
const tagParts = (tag: string) => tag.match(/[A-Z][a-z]+/g) ?? [tag];

interface Index {
  tags: { key: string; tag: string }[];
  towns: { key: string; tag: string }[];
}
const indexes = new WeakMap<readonly XvDistrictPlace[], Index>();

function indexOf(places: readonly XvDistrictPlace[]): Index {
  const hit = indexes.get(places);
  if (hit) return hit;
  const tags: Index["tags"] = [];
  const towns: Index["towns"] = [];
  for (const p of places) {
    tags.push({ key: xvLatinKey(p.tag), tag: p.tag });
    const parts = tagParts(p.tag);
    if (parts.length > 1) for (const part of parts) if (part.length >= 5) tags.push({ key: xvLatinKey(part), tag: p.tag });
    for (const n of [...(p.names ?? []), ...(p.towns ?? [])]) {
      const key = xvLatinKey(xvRomanise(n));
      if (key.length >= 3) towns.push({ key, tag: p.tag });
    }
  }
  const index = { tags, towns };
  indexes.set(places, index);
  return index;
}

/**
 * The single district among the best matches at or above `min`, else null (none, or a tie across districts). A
 * misspelling keeps its first letter: "Raipur" is not "Jaipur" (0.83) although "Jhunjunu" is "Jhunjhunu".
 */
function best(key: string, list: readonly { key: string; tag: string }[], min: number): { tag: string; score: number } | null {
  let top = 0;
  let tags = new Set<string>();
  for (const e of list) {
    if (e.key[0] !== key[0]) continue;
    const s = e.key === key ? 1 : xvSimilarity(key, e.key);
    if (s < min || s < top) continue;
    if (s > top) {
      top = s;
      tags = new Set();
    }
    tags.add(e.tag);
  }
  return tags.size === 1 ? { tag: [...tags][0]!, score: top } : null;
}

/** The districts a piece of Hindi or Latin text names (the directory's matcher: Hindi names, towns, the tag) */
const districtsIn = (text: string, places: readonly XvDistrictPlace[]) => {
  const t = plain(text);
  return [...new Set(places.filter((p) => p.terms.test(t)).map((p) => p.tag))];
};

/**
 * A name as a canonical district tag: exact (case, spaces, parts), then, with `fuzzy`, a misspelling and a town.
 * The desk's own tags are read without fuzzy (xvTarget), the model's with it.
 */
export function xvCanonicalDistrict(name: string, places: readonly XvDistrictPlace[], fuzzy = true): { tag: string; how: "exact" | "spelling" | "town" } | null {
  const raw = name.trim();
  if (!raw) return null;
  if (DEVA.test(raw)) {
    // Hindi: the directory's own matcher (district names and towns); one district only
    const hits = districtsIn(raw, places);
    if (hits.length !== 1) return null;
    const named = places.find((p) => p.tag === hits[0]);
    const t = plain(raw);
    const isDistrictName = (named?.names ?? []).some((n) => t.includes(plain(n)));
    return { tag: hits[0]!, how: isDistrictName ? "exact" : "town" };
  }
  const { tags, towns } = indexOf(places);
  const key = xvLatinKey(raw);
  if (key.length < 3) return null;
  const exact = tags.find((t) => t.key === key) ?? tags.find((t) => t.key === xvLatinKey(raw.split(/[\s,/-]+/)[0] ?? ""));
  if (exact) return { tag: exact.tag, how: "exact" };
  if (!fuzzy) return null;
  // A misspelt district against a town's name: the closer wins ("Bilara" is Jodhpur's बिलाड़ा, not Bhilwara misspelt)
  const spelt = best(key, tags, XV_DISTRICT_LIKE);
  const town = key.length >= 4 ? best(key, towns, XV_TOWN_LIKE) : null;
  if (spelt && (!town || spelt.score >= town.score)) return { tag: spelt.tag, how: "spelling" };
  if (town) return { tag: town.tag, how: "town" };
  return null;
}

/** Few words: a place tag ("कोटा", "निवाई से LIVE"), read before the bar */
const isTagLine = (line: string) => line.trim().split(/\s+/).length <= 3;

const districtNames = new WeakMap<readonly XvDistrictPlace[], { tag: string; re: RegExp | null }[]>();
/** The districts a text names by a district's own name or tag (towns left out), else, without names, by the matcher */
function districtNamesIn(text: string, places: readonly XvDistrictPlace[]): string[] {
  let list = districtNames.get(places);
  if (!list) {
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    list = places.map((p) => {
      const hi = (p.names ?? []).map((n) => esc(plain(n))).filter(Boolean);
      return { tag: p.tag, re: hi.length ? new RegExp(`(?<![\\u0900-\\u097F])(?:${hi.join("|")})(?![\\u0900-\\u097F])|(?<![A-Za-z])${esc(p.tag)}(?![A-Za-z])`, "iu") : null };
    });
    districtNames.set(places, list);
  }
  const t = plain(text);
  return [...new Set(list.filter((d, i) => (d.re ? d.re.test(t) : places[i]!.terms.test(t))).map((d) => d.tag))];
}

/** The model's district, normalised (see the file's head for the steps) */
export function xvNormaliseDistrict(
  answer: { district: string; placeHindi: string; state: string },
  screen: { bar: readonly string[]; other: readonly string[] },
  places: readonly XvDistrictPlace[],
  /** Names of other states (the directory's otherStates): a line or place naming one is not read for a district */
  outside: { test(text: string): boolean } | null = null,
): XvDistrictFix {
  // "Rajasthan" in the district's place is the state written twice: no district claimed
  const given = /^(rajasthan|राजस्थान)$/i.test(answer.district.trim()) ? "" : answer.district.trim();
  if (given) {
    const c = xvCanonicalDistrict(given, places);
    return c ? { district: c.tag, how: c.how } : { district: "", how: "unknown" };
  }
  const state = answer.state.trim();
  if (state && !/^rajasthan$/i.test(xvLatinKey(state)) && !/राजस्थान/.test(state)) return { district: "", how: "outside" };
  const isOutside = (text: string) => !!outside?.test(plain(text));
  const place = answer.placeHindi.trim();
  if (place) {
    if (isOutside(place)) return { district: "", how: "outside" };
    const hits = districtsIn(place, places);
    if (hits.length === 1) return { district: hits[0]!, how: "place" };
  }
  // A place tag: any name the directory knows, town or district, the first tag naming one district
  for (const line of screen.other.filter(isTagLine)) {
    if (isOutside(line)) continue;
    const hits = districtsIn(line, places);
    if (hits.length === 1) return { district: hits[0]!, how: "screen" };
  }
  // The bar and the longer lines: district names only (towns repeat across districts: रामगढ़ is Alwar's in the directory,
  // the bar's "रामगढ़ विषधारी" is Bundi's), and only when all of them together name one district
  const named = new Set<string>();
  for (const line of [...screen.bar, ...screen.other.filter((l) => !isTagLine(l))]) {
    if (isOutside(line)) continue;
    for (const tag of districtNamesIn(line, places)) named.add(tag);
  }
  if (named.size === 1) return { district: [...named][0]!, how: "screen" };
  return { district: "", how: "none" };
}
