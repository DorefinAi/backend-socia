// 1st India's own reporters, keyed on the token in the breaking file name.
//
// THE JOIN KEY IS THE LATIN FILE-NAME TOKEN, not a Devanagari name. filename.ts already pulls the
// reporter slot out of the name (`BTN_RJ_BREAKING_6001_30OCT_US_CONTROL_Rituraj_Meeting_BIG` →
// "RITURAJ"); this file only answers "which reporter, if any, does that token name?".
//
// MEASURED ON THIS DESK'S OWN FILES (6,878 breaking files already ingested, 30 Oct – 10 Nov 2026):
//   64.1% carry a reporter token, across 143 distinct spellings.
// MEASURED ON PUBLISHED OUTPUT (1,002 posts): 339 of 1,250 handle uses were a reporter — 27%, second
// only to district police — and the reporter was the LAST handle in 290 of 339 placements (85.5%).
//
// WHEN IT FIRES: on political, government and other copy, not on incidents. Share of posts that added a
// reporter alongside each role: party 65.7%, govt/dept 63.8%, politician 57.6%, police 14.6%,
// collector 6.0%. That asymmetry lives in handles.ts, not here.
//
// TWO RULES THAT KEEP A WRONG BYLINE OFF A POST:
//
//   1. A TOKEN THE ROSTER DOES NOT CARRY TAGS NOBODY. It is never guessed at, never fuzzy-matched. The
//      token comes back as `unmatchedToken` so the desk can see it and complete the roster — that is the
//      whole point of reading the file-name grammar, and the log it produces is the roster's to-do list.
//   2. A TOKEN TWO REPORTERS CLAIM TAGS NEITHER. Tokens are short and some are bare first names; the
//      moment there are two of them, picking the first means tagging the wrong colleague.
//
// HOW THE ROSTER GROWS: when an editor adds a reporter's handle to a draft by hand, the desk layer
// records the story's file-name token against that handle (handle_directory, source "reporter"), and
// those learned tokens are merged in by `mergeReporterTokens`. The list completes itself from use.

import { fold } from "../fold";
import { HANDLE } from "./syntax";
import { DataFileRejected } from "./post-tags";
import { addHandleType, isPriorHandleType, handleTypeProblem, isHandleType, mergeHandleTypes, type HandleType } from "./handle-types";

/** One entry of reporter-handles.json */
export interface ReporterHandleEntry {
  /** "@omsharma8888" (the @ is optional) */
  handle: string;
  /** For the draft's "why this handle" line. May be empty; the handle is then used. */
  name?: string;
  /**
   * Always "person" for a reporter (handle-types.ts); required like every directory entry's. `unknown` as read from
   * the file (R6, 15 Nov 2026): it is a HandleType only once isHandleType has checked it.
   */
  handle_type: unknown;
  /**
   * EVERY Latin token spelling that appears in a file name, misspellings included. This is the join key.
   * Case, spaces and underscores are ignored. A token missing here means this reporter is never tagged.
   */
  names_en?: string[];
  /** Devanagari spellings. NOT matched against — kept for the library UI and for auditing. */
  names_hi?: string[];
  /** The desk's beat and district labels. Not matched against; used to flag a district mismatch. */
  beats?: string[];
  districts?: string[];
  /**
   * Who said the beats: "desk" (the X team told us) or "observed" (measured from the corpus: @vyaskamalkant's
   * "court", 31 of 43 posts). Only a "desk" beat can offer a declared beat's handles; "observed" is display only.
   */
  beats_source?: "desk" | "observed";
  /** A standing desk rule for this reporter (reporter-prior brief §4). Absent for almost everyone. */
  policy?: {
    district_when_missing?: string;
    /**
     * When the district_when_missing rule leads line 1 (no place written at the start), it leads even a headline opening
     * with that city's name, and the card keeps it (owner, 26 Nov 2026: @ml_vikas's "#Jaipur: जयपुर डिस्कॉम…")
     */
    always?: boolean;
    /** Handles tagged on every Rajasthan post of this reporter, not offered (owner, 26 Nov 2026: @ml_vikas's @RajGovOfficial) */
    handles_always?: string[];
    /**
     * The desk rule applies when the reporter's name is one word of the file name's reporter part, not only all of it
     * (owner, 2 Dec 2026: @rituraj9999's "Rituraj_Tour", "Rituraj_Visitor", "shivendra_Rituraj" files lost their "#Jaipur:")
     */
    any_file_word?: boolean;
  };
  /** A bureau reporter whatever `districts` lists: the file code is never the story's district (ReporterMatch.bureau) */
  bureau?: boolean;
  /** Measured rates for the reporter-routing prior (§3.3): seeded from the corpus, refreshed from the decision log */
  prior?: ReporterPriorData;
  verified: boolean;
  /** X's numeric user id. Handles get renamed and recycled; the id is what identifies the account. */
  xUserId?: string;
  source?: string;
  evidence?: number;
  checkedAt?: string;
  note?: string;
}

/** One reporter's measured rates: handle (no @) or "#Tag" → share of their posts carrying it */
export interface ReporterPriorData {
  computed_at?: string;
  /** Where the numbers came from. Seed values are an UPPER BOUND (brief L2): say so here. */
  source?: string;
  /** The reporter's posts the rates rest on */
  n: number;
  handles?: Record<string, number>;
  hashtags?: Record<string, number>;
}

export interface ReporterHandlesData {
  version: number;
  entries: ReporterHandleEntry[];
  /**
   * Tokens that name more than one reporter ("DINESH": Dangi and Kasana). Never matched, whoever claims them:
   * resolved as "collision", tagging nobody — the wrong colleague is worse than none.
   */
  ambiguous_tokens?: string[];
  /**
   * Names in a file name that are NOBODY on the roster although a word of them is one reporter's alias: "OM PRAKASH"
   * is not Om Sharma (alias "OM"). Read as one unit and skipped, never tagged (owner, 20 Nov 2026).
   */
  not_reporters?: string[];
  /**
   * Owner, 5 Dec 2026: reporters the desk knows by their file-name word whose X handle is not known, with the district they
   * file from ({ "YOUNUS": "Nagaur" }). A file naming one and carrying no district code reads as that district's file
   * (Younus's "BTN_RAJ_BREAKING_1385_5DEC_NDR_younus_BIG" went out #Jaipur from "…जयपुर धरने को नागौर…"). Tags nobody.
   */
  home_districts?: Record<string, string>;
  /** The smoothing and threshold of the prior (§3.4) */
  prior_settings?: { m?: number; min_score?: number; min_n?: number };
  /** The share of ALL posts carrying each handle (no @) or "#Tag": what a small sample is pulled towards */
  prior_base_rates?: Record<string, number>;
}

/** What the prior and the policy know about one reporter, by handle */
export interface ReporterProfile {
  /** Handle without the @ */
  handle: string;
  name: string;
  beats: string[];
  beatsSource: "desk" | "observed" | null;
  /** The district a post with none gets, as a line-1 hashtag only (§4) */
  districtWhenMissing: string | null;
  /** districtWhenMissing leads line 1 even over a headline opening with that city (policy.always) */
  districtAlways: boolean;
  /** Handles without the @, tagged on every Rajasthan post (policy.handles_always) */
  handlesAlways: string[];
  /** The desk rule holds when the name is one word of a longer file-name token (policy.any_file_word) */
  anyFileWord: boolean;
  prior: { n: number; handles: Record<string, number>; hashtags: Record<string, number>; source: string | null } | null;
}

export interface PriorSettings {
  m: number;
  minScore: number;
  minN: number;
  /** Lower-cased handle (no @) or "#tag" → base rate */
  base: ReadonlyMap<string, number>;
}

export const DEFAULT_PRIOR_SETTINGS: Readonly<PriorSettings> = Object.freeze({ m: 20, minScore: 0.25, minN: 20, base: new Map<string, number>() });

export interface ReporterMatch {
  /** Handle without the @ */
  handle: string;
  name: string;
  /** Districts the desk associates with this reporter, for the mismatch warning */
  districts: string[];
  /**
   * A bureau reporter whatever `districts` says (Changes #3 Q2: Dinesh Kasana, a special correspondent listed for
   * Jaipur): the file name's code is where he sits, not where the story is. As for a reporter with no single district,
   * the code is never the story's district, the reporter's district is never offered, and no mismatch is flagged.
   */
  bureau?: boolean;
}

export interface ReporterRules {
  /** Upper-cased Latin token → entry. A token two entries claimed is absent on purpose. */
  byToken: Map<string, ReporterMatch>;
  /** Tokens dropped because more than one reporter claimed them */
  conflicts: Set<string>;
  count: number;
  /** Every handle in the file, verified or not, lower-cased without the @ (the desk-handles guard) */
  handles?: ReadonlySet<string>;
  /**
   * The VERIFIED handles only, lower-cased without the @. This is the set an editor may add by hand and
   * the only set a file-name token may be learned against: an entry the desk has left unverified — one
   * whose handle it has not decided about — must not become taggable because somebody put it on a post.
   */
  verifiedHandles?: ReadonlySet<string>;
  /** Verified reporters' beats, policy and prior, by lower-cased handle without the @ */
  profiles?: ReadonlyMap<string, ReporterProfile>;
  /** The file's ambiguous_tokens, as keys: always "collision" */
  ambiguous?: ReadonlySet<string>;
  /** The file's home_districts, by file-name key ("YOUNUS" → "Nagaur") */
  homeDistricts?: ReadonlyMap<string, string>;
  /** The file's not_reporters, as keys ("OM_PRAKASH"): skipped as one unit, tag nobody */
  notReporters?: ReadonlySet<string>;
  prior?: PriorSettings;
  /** Each entry's handle_type, lower-cased handle without the @; a rejected entry has none */
  types?: ReadonlyMap<string, HandleType>;
}

export const EMPTY_REPORTER_RULES: ReporterRules = { byToken: new Map(), conflicts: new Set(), count: 0 };

/** The profile of a matched reporter, or null */
export const reporterProfile = (rules: ReporterRules, m: ReporterMatch | null | undefined): ReporterProfile | null =>
  (m && rules.profiles?.get(m.handle.toLowerCase())) ?? null;

const rate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
/** A prior's rates, by handle (no @) or "#Tag": a null-prototype record, so "constructor" or "__proto__" is only ever a key */
const rates = (v: unknown, where: string, problem: (m: string) => void): Record<string, number> => {
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  if (v === undefined) return out;
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    problem(`${where}: must be { "Handle": 0.62, ... }`);
    return out;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k.startsWith("_")) continue;
    if (!rate(x)) problem(`${where}.${k}: ${String(x)} is not a share between 0 and 1`);
    else out[k.replace(/^@/, "")] = x;
  }
  return out;
};

/**
 * What a reporter's `prior` may name, beyond being well-formed (parseReporterHandles' `check`). Both lower-cased
 * without the @. A handle outside `directory`, or inside `bound`, rejects that reporter's entry.
 */
export interface ReporterPriorCheck {
  /** Every handle the OTHER directory files carry (this file's own handles are added) */
  directory?: ReadonlySet<string>;
  /** Every police and collector handle, verified or not (HandleRules.bound): a reporter never brings one */
  bound?: ReadonlySet<string>;
  /**
   * The OTHER directory files' handle types (this file's own are added). A prior handle that is not an
   * institution there is DROPPED from the prior and reported, and the entry still loads (R2): a person comes from
   * the copy, a district account from the story's own district. Absent: the composer's filter alone applies.
   */
  types?: ReadonlyMap<string, HandleType>;
}

/**
 * A reporter's profile. A malformed `prior` (no finite sample size, a rate outside 0..1, a handle outside the
 * directory or a police / collector handle) goes to `reject`, which rejects that entry; an unknown beats_source is
 * a warning.
 */
function parseProfile(e: ReporterHandleEntry, handle: string, name: string, where: string, problem: (m: string) => void, reject: (m: string) => void, check: ReporterPriorCheck): ReporterProfile {
  let prior: ReporterProfile["prior"] = null;
  if (e.prior !== undefined) {
    const p = e.prior as Partial<ReporterPriorData> | null;
    if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.n !== "number" || !Number.isFinite(p.n) || p.n < 0) reject(`${where}: "prior" needs a finite sample size "n" of 0 or more`);
    else {
      const handles = rates(p.handles, `${where}.prior.handles`, reject);
      for (const h of Object.keys(handles)) {
        const lc = h.toLowerCase();
        if (check.bound?.has(lc)) reject(`${where}.prior.handles: @${h} is a district police, collector or state police handle — a reporter never brings one (brief §3.5)`);
        else if (check.directory && !check.directory.has(lc)) reject(`${where}.prior.handles: @${h} is in no directory file — a handle is never invented`);
        else if (check.types && !isPriorHandleType(check.types.get(lc))) {
          // R2 / P3: the prior offers institutions only, never a person, police or district account. Dropped, not
          // rejected: the byline and the rest of the prior stand
          problem(`${where}.prior.handles: @${h} is ${check.types.has(lc) ? `a ${check.types.get(lc)} handle` : "of no known handle_type"}, not an institution — dropped from the prior (a person comes from the copy, a police or district account from the story's own class and district)`);
          delete handles[h];
        }
      }
      prior = { n: p.n, handles, hashtags: rates(p.hashtags, `${where}.prior.hashtags`, reject), source: typeof p.source === "string" ? p.source : null };
    }
  }
  if (e.beats_source !== undefined && e.beats_source !== "desk" && e.beats_source !== "observed") {
    problem(`${where}: beats_source "${String(e.beats_source)}" is neither "desk" nor "observed"; its beats offer nothing`);
  }
  const dwm = e.policy?.district_when_missing;
  const districtWhenMissing = typeof dwm === "string" && dwm.trim() ? dwm.trim() : null;
  // "always" needs the district it applies: without one it means nothing, and the file says so
  if (e.policy?.always === true && districtWhenMissing === null) problem(`${where}: policy.always needs a district_when_missing; ignored`);
  const handlesAlways: string[] = [];
  for (const raw of strings(e.policy?.handles_always)) {
    const h = raw.trim().replace(/^@+/, "");
    if (/^\w{1,15}$/.test(h)) handlesAlways.push(h);
    else problem(`${where}: policy.handles_always "${raw}" is not an X handle; skipped`);
  }
  return {
    handle, name, beats: strings(e.beats), beatsSource: e.beats_source === "desk" || e.beats_source === "observed" ? e.beats_source : null,
    districtWhenMissing,
    districtAlways: e.policy?.always === true && districtWhenMissing !== null,
    handlesAlways,
    anyFileWord: e.policy?.any_file_word === true && districtWhenMissing !== null,
    prior,
  };
}

function parsePriorSettings(root: Partial<ReporterHandlesData>, reject: (m: string) => void): PriorSettings {
  const raw: unknown = root.prior_settings;
  if (raw !== undefined && (!raw || typeof raw !== "object" || Array.isArray(raw))) reject(`prior_settings: must be { "m": 20, "min_score": 0.25, "min_n": 20 }`);
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as NonNullable<ReporterHandlesData["prior_settings"]>) : {};
  const num = (v: unknown, d: number, ok: (x: number) => boolean, k: string) => {
    if (v === undefined) return d;
    if (typeof v === "number" && Number.isFinite(v) && ok(v)) return v;
    reject(`prior_settings.${k}: ${String(v)} is not valid`);
    return d;
  };
  const base = new Map<string, number>();
  for (const [k, v] of Object.entries(rates(root.prior_base_rates, "prior_base_rates", reject))) base.set(k.toLowerCase(), v);
  return {
    m: num(s.m, DEFAULT_PRIOR_SETTINGS.m, (x) => x >= 0, "m"),
    minScore: num(s.min_score, DEFAULT_PRIOR_SETTINGS.minScore, rate, "min_score"),
    minN: num(s.min_n, DEFAULT_PRIOR_SETTINGS.minN, (x) => x >= 0, "min_n"),
    base,
  };
}

/**
 * Honorifics the desk types after a name — "ASHOK SIR" (75 files) is the same person as "ASHOK". Dropped
 * so one reporter is not two roster entries.
 */
const HONORIFICS = new Set(["SIR", "MAM", "MADAM", "JI", "JEE"]);

/**
 * The file-name token form: letters, digits and underscores, compared case-insensitively, with a
 * trailing honorific removed. "PK_AGARWAL", "pk agarwal" and "PK-Agarwal" are one key.
 */
export function reporterKey(s: string): string {
  const parts = s
    .normalize("NFC")
    .trim()
    .replace(/[^\w]+/g, "_")
    .toUpperCase()
    .split("_")
    .filter(Boolean);
  while (parts.length > 1 && HONORIFICS.has(parts[parts.length - 1]!)) parts.pop();
  return parts.join("_");
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

/** Adds one token → reporter, refusing (and recording) a token two different reporters claim. */
function claim(rules: ReporterRules, spelling: string, match: ReporterMatch, problem: (m: string) => void, where: string): boolean {
  const key = reporterKey(spelling);
  if (!key) return false;
  if (rules.conflicts.has(key)) return false;
  const clash = rules.byToken.get(key);
  if (clash && clash.handle.toLowerCase() !== match.handle.toLowerCase()) {
    // Two reporters, one token: neither is tagged on it. The desk has to disambiguate the file names.
    rules.byToken.delete(key);
    rules.conflicts.add(key);
    problem(`${where}: the token "${spelling}" is also @${clash.handle} — tagging neither until the desk disambiguates`);
    return false;
  }
  rules.byToken.set(key, match);
  return true;
}

/**
 * Checks a parsed reporter-handles.json. The root must be `{ entries: [...] }`, and ambiguous_tokens a list, or this
 * throws and the worker keeps its last good copy. A malformed entry (its prior included) is skipped and reported
 * through `problem`, naming its handle; bad prior settings switch the measured prior off and say so; an unverified
 * entry is left out silently; a token claimed by two reporters is REMOVED and reported.
 */
export function parseReporterHandles(json: unknown, problem: (message: string) => void = () => undefined, check: ReporterPriorCheck = {}): ReporterRules {
  const root = json as Partial<ReporterHandlesData> | null;
  if (!root || typeof root !== "object" || !Array.isArray(root.entries)) {
    throw new Error("reporter handles: expected { version, entries: [...] }");
  }
  // What a problem takes down (O2, 13 Nov): never quietly skipped or defaulted, but no wider than it has to be.
  //   - ambiguous_tokens malformed: the WHOLE FILE is rejected. It is what keeps a token two colleagues share off
  //     every post; loading without it could put the wrong reporter's byline on one. The worker keeps its last
  //     good copy.
  //   - prior_settings / prior_base_rates malformed: the file loads, the MEASURED PRIOR IS OFF (no profile keeps its
  //     `prior`) and `problem` says so. Defaults would offer what the edit may have meant to hold back; off offers
  //     nothing, and bylines, desk rules and declared beats keep working.
  //   - one entry bad (a malformed prior, a police or invented handle in it, a file-level key inside it, a bad
  //     policy block): THAT ENTRY is rejected, named by its handle, and the rest of the file loads.
  const rejects: string[] = [];
  const reject = (m: string) => rejects.push(m);
  const settingsProblems: string[] = [];
  const handles = new Set<string>();
  const verifiedHandles = new Set<string>();
  const profiles = new Map<string, ReporterProfile>();
  const types = new Map<string, HandleType>();
  if (root.ambiguous_tokens !== undefined && (!Array.isArray(root.ambiguous_tokens) || root.ambiguous_tokens.some((t) => typeof t !== "string" || !t.trim()))) {
    reject(`ambiguous_tokens: must be a list of file-name tokens, ["DINESH", ...]`);
  }
  // Ambiguous tokens are conflicts from the start, so no entry can claim them (§5.1: DINESH is Dangi and Kasana)
  const ambiguous = new Set(strings(root.ambiguous_tokens).map(reporterKey).filter(Boolean));
  if (root.not_reporters !== undefined && (!Array.isArray(root.not_reporters) || root.not_reporters.some((t) => typeof t !== "string" || !t.trim()))) {
    reject(`not_reporters: must be a list of names, ["OM PRAKASH", ...]`);
  }
  const notReporters = new Set(strings(root.not_reporters).map(reporterKey).filter(Boolean));
  const homeDistricts = new Map<string, string>();
  const hd = root.home_districts;
  if (hd !== undefined && (!hd || typeof hd !== "object" || Array.isArray(hd) || Object.values(hd).some((v) => typeof v !== "string" || !v.trim()))) {
    reject(`home_districts: must be { "<FILE-NAME WORD>": "<District>", ... }`);
  } else if (hd) {
    for (const [k, v] of Object.entries(hd)) { const key = reporterKey(k); if (key) homeDistricts.set(key, v.trim()); }
  }
  const rules: ReporterRules = {
    byToken: new Map(), conflicts: new Set(ambiguous), count: 0, handles, verifiedHandles, profiles, ambiguous, notReporters, homeDistricts, prior: parsePriorSettings(root, (m) => settingsProblems.push(m)), types,
  };
  if (rejects.length) throw new DataFileRejected("reporter-handles", rejects);
  // This file's own handles (and their types) are part of the directory a prior may name
  const ownTypes = new Map<string, HandleType>();
  for (const raw of root.entries) {
    const e = raw as Partial<ReporterHandleEntry> | null;
    const h = e?.handle;
    if (typeof h === "string" && HANDLE.test(h.trim())) {
      handles.add(h.trim().replace(/^@/, "").toLowerCase());
      // P4: narrowed by the guard; an entry with a bad type adds none here and is rejected (named) below
      const type = e?.handle_type;
      if (isHandleType(type)) addHandleType(ownTypes, h, type);
    }
  }
  const priorCheck: ReporterPriorCheck = {
    ...(check.bound && { bound: check.bound }),
    ...(check.directory && { directory: new Set([...check.directory, ...handles]) }),
    ...(check.types && { types: mergeHandleTypes(check.types, ownTypes) }),
  };

  root.entries.forEach((raw, i) => {
    const e = raw as Partial<ReporterHandleEntry> | null;
    const where = `entries[${i}]`;
    if (!e || typeof e !== "object") return problem(`${where}: not an object`);
    if (typeof e.handle !== "string" || !HANDLE.test(e.handle.trim())) {
      return problem(`${where}: "${String(e.handle)}" is not an X handle`);
    }
    handles.add(e.handle.trim().replace(/^@/, "").toLowerCase());
    if (typeof e.verified !== "boolean") return problem(`${where} (${e.handle}): "verified" must be true or false`);
    // R2: every directory entry says what kind of account it is; without a valid one THIS entry is rejected
    // P4: the guard is the branch condition, so the type is narrowed, never asserted
    const type = e.handle_type;
    if (!isHandleType(type)) return problem(`${where} (${e.handle}): ${handleTypeProblem(type)} — entry REJECTED${e.verified ? ", this reporter is not loaded (no byline, no desk rule, no prior) until it is fixed" : ""}`);
    addHandleType(types, e.handle, type);
    if (!e.verified) return;

    const handle = e.handle.trim().replace(/^@/, "");
    const name = typeof e.name === "string" && e.name.trim() ? e.name.normalize("NFC").trim() : handle;
    const who = `${where} (@${handle})`;
    // Everything wrong with THIS entry: it alone is rejected, the rest of the file loads (O2)
    const entryProblems: string[] = [];
    for (const k of FILE_LEVEL_KEYS) if (k in e) entryProblems.push(`"${k}" belongs at the top of the file, not inside an entry`);
    const pol = (e as { policy?: unknown }).policy;
    const p = pol as { district_when_missing?: unknown; always?: unknown; handles_always?: unknown; any_file_word?: unknown } | null;
    if (
      pol !== undefined &&
      (!p || typeof p !== "object" || Array.isArray(p) ||
        (p.district_when_missing !== undefined && typeof p.district_when_missing !== "string") ||
        (p.always !== undefined && typeof p.always !== "boolean") ||
        (p.any_file_word !== undefined && typeof p.any_file_word !== "boolean") ||
        (p.handles_always !== undefined && (!Array.isArray(p.handles_always) || p.handles_always.some((h) => typeof h !== "string"))))
    ) {
      entryProblems.push(`"policy" must be { "district_when_missing": "<District>", "always"?: true|false, "handles_always"?: ["@handle"], "any_file_word"?: true|false }`);
    }
    const bureau = (e as { bureau?: unknown }).bureau;
    if (bureau !== undefined && typeof bureau !== "boolean") entryProblems.push(`"bureau" must be true or false`);
    // A bureau reporter may carry a desk rule (owner, 23 Nov 2026: Dinesh Kasana's outside stories go out as #Jaipur).
    // The two do not clash: `bureau` keeps his FILE CODE from ever being the story's district or picking a handle; the
    // desk rule is a line-1 hashtag only, applied when the copy names no place, and never picks a handle either.
    const profile = parseProfile(e as ReporterHandleEntry, handle, name, who, problem, (m) => entryProblems.push(m), priorCheck);
    if (entryProblems.length) {
      return problem(`${who}: entry REJECTED, this reporter is not loaded (no byline, no desk rule, no prior) until it is fixed — ${entryProblems.join("; ")}`);
    }
    verifiedHandles.add(handle.toLowerCase());
    const match: ReporterMatch = { handle, name, districts: strings(e.districts), ...(bureau === true && { bureau: true }) };
    profiles.set(handle.toLowerCase(), profile);
    let added = 0;
    for (const spelling of strings(e.names_en)) {
      if (ambiguous.has(reporterKey(spelling))) {
        problem(`${where} (${e.handle}): "${spelling}" is in ambiguous_tokens, so it tags nobody`);
        continue;
      }
      if (claim(rules, spelling, match, problem, `${where} (${e.handle})`)) added++;
    }
    // Not an error: the handle is real and stays in the file, it simply cannot be matched from a file
    // name until the desk adds a spelling or an editor's own edit teaches us one.
    if (!added) return problem(`${where} (${e.handle}): no names_en token yet, so this reporter is never tagged from a file name`);
    rules.count++;
  });

  // Bad prior settings: the measured prior is switched OFF for everyone rather than run on defaults
  if (settingsProblems.length) {
    for (const [k, p] of profiles) if (p.prior) profiles.set(k, { ...p, prior: null });
    problem(`the measured reporter prior is OFF until prior_settings / prior_base_rates are fixed (bylines, desk rules and declared beats still load) — ${settingsProblems.join("; ")}`);
  }
  return rules;
}

/** Keys of the file's top level: inside an entry they are a misplaced edit, and reject that entry */
const FILE_LEVEL_KEYS = ["prior_settings", "prior_base_rates", "ambiguous_tokens", "not_reporters", "home_districts", "entries", "version"] as const;

/** A token the desk taught us by hand, from handle_directory (source "reporter") */
export interface LearnedReporterToken {
  handle: string;
  token: string;
  name?: string | null;
  districts?: string[] | null;
}

/**
 * The roster plus the tokens editors taught us.
 *
 * THE FILE IS THE LIST OF REPORTERS; the learned rows only add NAMES for handles it already carries. A
 * handle the file no longer verifies is dropped here, so removing or un-verifying someone in
 * reporter-handles.json really does stop their byline — otherwise a row in the database would keep
 * tagging them with no way to take it back from the file.
 *
 * A learned token never overrides the file either: where the two disagree the same collision rule
 * applies and neither is tagged, because a token that means two people is exactly the case where a guess
 * puts the wrong colleague's name on a post.
 */
export function mergeReporterTokens(rules: ReporterRules, allLearned: readonly LearnedReporterToken[], problem: (message: string) => void = () => undefined): ReporterRules {
  const verified = rules.verifiedHandles;
  const learned = verified ? allLearned.filter((l) => verified.has(l.handle.replace(/^@/, "").toLowerCase())) : allLearned;
  if (!learned.length) return rules;
  const merged: ReporterRules = {
    // The file's profiles, ambiguous tokens and prior settings carry over: a learned token adds a NAME only
    ...(rules.profiles && { profiles: rules.profiles }),
    ...(rules.ambiguous && { ambiguous: rules.ambiguous }),
    ...(rules.homeDistricts && { homeDistricts: rules.homeDistricts }),
    ...(rules.prior && { prior: rules.prior }),
    ...(rules.types && { types: rules.types }),
    byToken: new Map(rules.byToken),
    conflicts: new Set(rules.conflicts),
    count: rules.count,
    // A handle learned from an editor's own edit joins both sets: it is a reporter handle the desk uses
    // (so the desk-added-handles rule must leave it and its lookalikes alone) and one an editor vouched
    // for by putting it on a post.
    handles: new Set([...(rules.handles ?? []), ...learned.map((l) => l.handle.replace(/^@/, "").toLowerCase())]),
    verifiedHandles: new Set([...(rules.verifiedHandles ?? []), ...learned.map((l) => l.handle.replace(/^@/, "").toLowerCase())]),
  };
  const known = new Set([...merged.byToken.values()].map((m) => m.handle.toLowerCase()));
  for (const row of learned) {
    const handle = row.handle.trim().replace(/^@/, "");
    if (!HANDLE.test(handle)) continue;
    const existing = [...merged.byToken.values()].find((m) => m.handle.toLowerCase() === handle.toLowerCase());
    const match: ReporterMatch = existing ?? {
      handle,
      name: row.name?.trim() || handle,
      districts: strings(row.districts),
    };
    if (claim(merged, row.token, match, problem, `learned token for @${handle}`) && !known.has(handle.toLowerCase())) {
      known.add(handle.toLowerCase());
      merged.count++;
    }
  }
  return merged;
}

// ─── What the file name said about the reporter, for the decision log (reporter-prior brief §2.2) ──────────

/**
 * Every case is logged, the misses most of all: `unknown_token` is how a missing reporter surfaces,
 * `unknown_bureau_code` how the code table gets confirmed.
 */
export const REPORTER_STATUSES = ["matched", "unknown_token", "collision", "bureau_code", "unknown_bureau_code", "no_slot", "no_filename"] as const;
export type ReporterStatus = (typeof REPORTER_STATUSES)[number];

export interface ReporterResolution {
  status: ReporterStatus;
  /** The slot as the file name spelled it (the reporter token, else the code): post_decisions.slot_raw */
  slotRaw: string | null;
  /** The reporter token, upper-cased, matched or not */
  reporterToken: string | null;
  /** The district code: the places file's (districtCode) or a code-shaped token it does not carry (unknownCode) */
  bureauCode: string | null;
  /** The district the code stands for, when known */
  bureauDistrict: string | null;
  /** The matched roster handle, without the @; null unless `status` is "matched" */
  reporterHandle: string | null;
}

/** The FileTags fields resolveReporterStatus reads (stories.file_tags, or fileTags()) */
export interface ReporterSlotTags {
  reporter: string | null;
  districtCode: string | null;
  district: string | null;
  unknownCode?: string | null;
}

/**
 * The reporter status of one breaking file, from the file name ONLY (never the post's text or handles: brief L1).
 * A reporter token decides the status when there is one (matched / collision / unknown_token); otherwise the
 * district code does (bureau_code / unknown_bureau_code); otherwise no_slot. The bureau fields are filled
 * whenever the name carries a code, whatever the status.
 */
export function resolveReporterStatus(fileName: string | null | undefined, tags: ReporterSlotTags | null | undefined, rules: ReporterRules): ReporterResolution {
  const bureauCode = tags?.districtCode ?? tags?.unknownCode ?? null;
  const bureauDistrict = tags?.districtCode ? (tags.district ?? null) : null;
  const base = { reporterToken: null, reporterHandle: null, bureauCode, bureauDistrict };
  if (!fileName || !fileName.trim()) return { ...base, status: "no_filename", slotRaw: null, bureauCode: null, bureauDistrict: null };
  const token = tags?.reporter ? reporterKey(tags.reporter) || null : null;
  if (token) {
    const slot = { ...base, reporterToken: token, slotRaw: tags!.reporter };
    const hit = rules.byToken.get(token);
    if (hit) return { ...slot, status: "matched", reporterHandle: hit.handle };
    if (rules.conflicts.has(token)) return { ...slot, status: "collision" };
    return { ...slot, status: "unknown_token" };
  }
  if (tags?.districtCode) return { ...base, status: "bureau_code", slotRaw: tags.districtCode };
  if (tags?.unknownCode) return { ...base, status: "unknown_bureau_code", slotRaw: tags.unknownCode };
  return { ...base, status: "no_slot", slotRaw: null };
}

export interface ReporterPick {
  match: ReporterMatch | null;
  /** The token we were given but could not place. Log these: it is how the roster gets completed. */
  unmatchedToken: string | null;
  /** The token names more than one reporter (ambiguous_tokens, or two entries claim it): nobody is tagged */
  collision?: string;
}

/**
 * The reporter for a story, from the file name's token. A token the roster does not carry comes back as
 * `unmatchedToken` rather than silently nothing, and tags nobody: a new reporter's name on a file never
 * guesses at a handle.
 */
export function pickReporter(token: string | null | undefined, rules: ReporterRules): ReporterPick {
  if (!token) return { match: null, unmatchedToken: null };
  const key = reporterKey(token);
  if (!key) return { match: null, unmatchedToken: null };
  const hit = rules.byToken.get(key);
  if (hit) return { match: hit, unmatchedToken: null };
  // A token that names more than one reporter is not missing from the list: it is ambiguous, and tags nobody
  if (rules.conflicts.has(key)) return { match: null, unmatchedToken: null, collision: key };
  return { match: null, unmatchedToken: key };
}

export interface ReportersPick {
  /** Every reporter the token names, in file-name order, each once */
  matches: ReporterMatch[];
  /** The whole token when NO reporter in it was found (the roster's to-do list); null when one was */
  unmatchedToken: string | null;
  /** A name in it that more than one reporter claims: that name tags nobody */
  collision?: string;
}

/**
 * Several reporters on one file (owner, 20 Nov 2026): the desk writes every reporter's name at the end of the file
 * name ("..._CONTROL_NARESH_RITURAJ_BIG", "..._DINESH_DANGI_JPR_KARARI_BIG"), and each one the roster knows is
 * tagged. The whole token decides first, exactly as pickReporter. Otherwise the words are read left to right, the
 * longest run of up to three words the roster carries winning ("DINESH DANGI" before "DINESH"): each run found is a
 * reporter, a word that is nobody's ("KARARI", a show name) is skipped. The same two rules still hold: a name the
 * roster does not carry tags nobody and is never guessed at, and a name two reporters claim tags neither.
 */
export function pickReporters(token: string | null | undefined, rules: ReporterRules): ReportersPick {
  const whole = pickReporter(token, rules);
  if (whole.match) return { matches: [whole.match], unmatchedToken: null };
  if (!token) return { matches: [], unmatchedToken: null };
  const words = reporterKey(token).split("_").filter((w) => w && !HONORIFICS.has(w));
  const matches: ReporterMatch[] = [];
  let collision: string | undefined;
  const nobody = rules.notReporters ?? new Set<string>();
  for (let i = 0; i < words.length; ) {
    // A name that is nobody's ("OM PRAKASH") is skipped whole, before any of its words can name a reporter ("OM")
    const skip = [3, 2, 1].find((n) => i + n <= words.length && nobody.has(words.slice(i, i + n).join("_")));
    if (skip) {
      i += skip;
      continue;
    }
    let step = 1;
    for (let n = Math.min(3, words.length - i); n >= 1; n--) {
      const key = words.slice(i, i + n).join("_");
      const hit = rules.byToken.get(key);
      if (hit) {
        if (!matches.some((m) => m.handle.toLowerCase() === hit.handle.toLowerCase())) matches.push(hit);
        step = n;
        break;
      }
      if (rules.conflicts.has(key)) {
        collision ??= key;
        step = n;
        break;
      }
    }
    i += step;
  }
  if (matches.length) return { matches, unmatchedToken: null, ...(collision && { collision }) };
  return { matches: [], unmatchedToken: whole.unmatchedToken, ...((whole.collision ?? collision) && { collision: whole.collision ?? collision }) };
}

/** Whether a reporter's known districts disagree with the story's. A warning for the draft, never a block. */
export function districtMismatch(m: ReporterMatch, district: string | null): boolean {
  if (!district || !m.districts.length || m.bureau) return false;
  // fold() already lower-cases and drops punctuation; only the spaces have to go, so that "SawaiMadhopur"
  // and "Sawai Madhopur" are one district. Stripping everything non-ASCII instead would collapse every
  // Devanagari district name to "" and compare them all equal.
  const k = (s: string) => fold(s).replace(/\s+/g, "");
  // A district carved out in 2023 is still its parent's beat: @jawaharbedam (Bharatpur) filing from Deeg is
  // not a mismatch
  const parent = CARVED_FROM.get(k(district));
  return !m.districts.some((d) => k(d) === k(district) || (parent !== undefined && k(d) === parent));
}

/**
 * The districts formed in 2023 and the district each was (mostly) carved from, folded and unspaced. Reporters
 * of the parent still cover them.
 */
const CARVED_FROM: ReadonlyMap<string, string> = new Map(
  [
    ["Deeg", "Bharatpur"], ["Didwana-Kuchaman", "Nagaur"], ["DidwanaKuchaman", "Nagaur"], ["Beawar", "Ajmer"], ["Balotra", "Barmer"],
    ["Phalodi", "Jodhpur"], ["Salumber", "Udaipur"], ["Salumbar", "Udaipur"], ["Kotputli-Behror", "Jaipur"], ["KotputliBehror", "Jaipur"],
    ["Khairthal-Tijara", "Alwar"], ["KhairthalTijara", "Alwar"],
  ].map(([c, p]) => [fold(c!).replace(/\s+/g, ""), fold(p!).replace(/\s+/g, "")]),
);

/**
 * The one district a reporter's filing can stand for (§2.8 inference), or null: a reporter listed for two or
 * more districts, or for none (a state bureau such as Navin's ACB beat), says nothing about where a story is.
 * Measured 98.5% (670/680) against posts that do carry a district — and still only ever a suggestion.
 */
export function reporterDistrict(m: ReporterMatch | null | undefined): string | null {
  return m && !m.bureau && m.districts.length === 1 ? m.districts[0]! : null;
}

/**
 * The district a file comes from by its reporter's home district (home_districts), when the file name carries no district
 * code: one word of the reporter part ("BTN_RAJ_BREAKING_1385_5DEC_NDR_younus_BIG" → YOUNUS → Nagaur). Null otherwise.
 */
export function homeDistrictOf(token: string | null | undefined, rules: ReporterRules): string | null {
  if (!token || !rules.homeDistricts?.size) return null;
  const whole = rules.homeDistricts.get(reporterKey(token));
  if (whole) return whole;
  for (const w of reporterKey(token).split("_")) { const d = w && rules.homeDistricts.get(w); if (d) return d; }
  return null;
}
