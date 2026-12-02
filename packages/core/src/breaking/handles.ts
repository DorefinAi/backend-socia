// Which official X accounts a breaking post tags. Rebuilt from published output rather than from
// guesses: 1,002 posts from @1stIndiaNews (602 from 9–10 Nov 2026, Diwali week; 400 from 30 Oct 2026, a
// panchayat polling day), every handle and every combination counted.
//
// ─── WHAT THE DESK ACTUALLY DOES ─────────────────────────────────────────────
//
// How many handles per post:            Which roles, and how often alone:
//   0 handles   199   19.9%               police      303 uses, 248 of them the ONLY handle (82%)
//   1 handle    485   48.4%               collector   117 uses, 101 of them the ONLY handle (86%)
//   2 handles   204   20.4%               politician  230 uses, usually with a party and a reporter
//   3 handles   100   10.0%               party       101 uses, never with police or a collector
//   4+          14     1.4%               reporter    339 uses, LAST in 290 of them (85.5%)
//
// Four findings drive the rules below, and each contradicts the implementation before it:
//
//   1. 19.9% OF POSTS TAG NOBODY. Festivals, pujas, obituaries, columns, election machinery and result
//      bulletins. So a fallback that tags @RajGovOfficial whenever nothing else fires is wrong: it would
//      fire on all 199. Across both windows @RajGovOfficial appeared on 83 posts, every one of them
//      state-administration copy — the secretariat, state commissions, government employees, state
//      schemes — and not one a district incident or a festival. It is a beat, not a fallback.
//
//   2. THE CEILING IS 3, NOT 2. 114 posts carried three or more handles, nearly all political. `max = 2`
//      silently dropped the party or the reporter on every one.
//
//   3. POLICE AND THE COLLECTOR ARE EXCLUSIVE. An incident gets the district police and stops; an
//      administration story gets the collector and stops. Our own reporter rode along on only 14.6% and
//      6.0% of those, against 54–67% for political and government copy.
//
//   4. PARTY NEWS TAGS THE PARTY. 99 party tags in two days, every one of which the old PARTY regex
//      dropped. What that guard was protecting is still true and still enforced: no police handle and no
//      collector ever appears beside a party.
//
// ─── THE SAFETY MODEL, UNCHANGED ─────────────────────────────────────────────
//
// Only `verified` handles from the editable data files are ever tagged. A wrong government tag is a
// reputational incident, so every rule still errs towards tagging nobody: a leader's own post tags
// nobody, copy from outside Rajasthan tags no state institution, another district's officer is not ours,
// an unknown reporter tags nobody, and nothing here can invent a handle that is not in a data file.

import { fold } from "../fold";
import { HANDLE } from "./syntax";
import { addHandleType, handleTypeProblem, isHandleType, type HandleType } from "./handle-types";
import type { PlainRuleId, PriorRuleId } from "./proposals";
import { EMPTY_DESK_HANDLE_RULES, fileLookalike, type DeskHandleData, type DeskHandleRules } from "./desk-handles";
import { EMPTY_PARTY_RULES, namedParties, namesAnyParty, pickMlaHandles, pickPartyHandles, type PartyRules } from "./parties";
import { districtMismatch, EMPTY_REPORTER_RULES, pickReporters, type ReporterMatch, type ReporterRules } from "./reporters";
import { classify, type StoryClass } from "./storyclass";
import type { GazetteerMatch } from "../gazetteer";
import { EMPTY_SUBJECT_RULES, subjectEmits, subjectExcluded, type SubjectData, type SubjectRules } from "./subjects";

/** One entry of district-handles.json */
export interface DistrictHandleEntry {
  /** "@CP_Jodhpur" (the @ is optional) */
  handle: string;
  role: "police" | "collector" | "govt" | "cm";
  /** institution / person / district / police (handle-types.ts): every district police and collector is "district", the state police "police" */
  handle_type: HandleType;
  verified: boolean;
  source?: string;
  /** How many published posts corroborated this handle for this district */
  evidence?: number;
  /**
   * A known second account of the same office (Changes #3 Q1, Q4: @DcDmBaran_ beside @DcDmBaran, @pratapgarhpol beside
   * @PratapgrhPolice). Recognised like any handle of the file (`all`, `bound`, `types`: never a desk keyword's, never a
   * reporter's suggestion) but NEVER picked: the preferred entry is the only one Socia chooses.
   */
  alternate?: boolean;
  /**
   * P4 (owner, 25 Nov 2026), police entries of a district with two forces only: the towns (Hindi, any places-file
   * spelling) whose police stations this force holds, and the words that name it ("कोटा ग्रामीण", "पुलिस कमिश्नरेट").
   * Only towns the data can vouch for are listed; a town in neither list leaves the choice to the desk (both offered).
   */
  towns?: string[];
  words?: string[];
  /**
   * P7 (owner, 25 Nov 2026), collector entries only: OFFER this collector on every local story of the district that
   * carries no reporter byline and is not crime (never tagged by this): the desk adds @DmChittorgarh by hand to its
   * local civic stories (17 times on X, 23-24 Nov).
   */
  offer_on_local?: boolean;
}

/** One police force of a district with several, as the force choice reads it (folded) */
export interface PoliceForce {
  handle: string;
  towns: string[];
  words: string[];
}

/** district-handles.json */
export interface HandlesData {
  version: number;
  state: DistrictHandleEntry[];
  /** Keyed by district (English name or tag: "Sawai Madhopur" / "SawaiMadhopur") */
  districts: Record<string, DistrictHandleEntry[]>;
}

/** The verified handles only, by use; handles without the @ */
export interface HandleRules {
  state: { government: string[]; cm: string[]; police: string[] };
  /** Keyed by districtKey() of the district */
  districts: Record<string, { police: string[]; collector: string[]; forces?: PoliceForce[]; offerLocal?: string[] }>;
  /**
   * Every handle in the file, verified or not, lowercase without the @: the desk-added handles rule never
   * tags these or their lookalikes (desk-handles.ts)
   */
  all?: ReadonlySet<string>;
  /**
   * Every police and collector handle in the file, district or state, VERIFIED OR NOT, lowercase without the @.
   * A reporter's suggestions (the measured prior and declared beats) never offer one of these (brief §3.5).
   */
  bound?: ReadonlySet<string>;
  /** Each entry's handle_type (handle-types.ts), lower-cased handle without the @; a rejected entry has none */
  types?: ReadonlyMap<string, HandleType>;
}

export const EMPTY_HANDLE_RULES: HandleRules = { state: { government: [], cm: [], police: [] }, districts: {} };

const ROLES = new Set(["police", "collector", "govt", "cm"]);
/** "Sawai Madhopur", "SawaiMadhopur" and "sawai-madhopur" are one key */
export const districtKey = (name: string) => name.replace(/[^A-Za-z0-9]+/g, "").toLowerCase();

/**
 * Checks a parsed district-handles.json and keeps only verified entries. A malformed file throws with the
 * first problem (the worker then keeps its last good copy); an unverified entry is simply left out. An entry
 * whose handle_type is missing or wrong is REJECTED alone and reported through `problem` (R2): it tags nothing,
 * though its handle stays in `all` and `bound`, so the guards that keep it off a reporter's suggestions still hold.
 */
export function parseHandleRules(json: unknown, problem: (message: string) => void = () => undefined): HandleRules {
  const fail = (msg: string): never => {
    throw new Error(`district handles: ${msg}`);
  };
  const root = json as Partial<HandlesData> | null;
  if (!root || typeof root !== "object") fail("expected { version, state: [...], districts: {...} }");
  const entries = (v: unknown, where: string): DistrictHandleEntry[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) fail(`${where} must be a list`);
    return (v as Partial<DistrictHandleEntry>[]).map((e, i) => {
      if (!e || typeof e.handle !== "string" || !HANDLE.test(e.handle)) fail(`${where}[${i}]: "${String(e?.handle)}" is not an X handle`);
      if (!ROLES.has(String(e!.role))) fail(`${where}[${i}]: role must be police, collector, govt or cm`);
      if (typeof e!.verified !== "boolean") fail(`${where}[${i}]: "verified" must be true or false`);
      if (e!.alternate !== undefined && typeof e!.alternate !== "boolean") fail(`${where}[${i}]: "alternate" must be true or false`);
      for (const k of ["towns", "words"] as const) {
        const v = e![k];
        if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !fold(x)))) fail(`${where}[${i}]: "${k}" must be a list of names`);
        if (v !== undefined && e!.role !== "police") fail(`${where}[${i}]: only a police entry has "${k}"`);
      }
      if (e!.offer_on_local !== undefined && (typeof e!.offer_on_local !== "boolean" || e!.role !== "collector")) fail(`${where}[${i}]: "offer_on_local" is true or false, on a collector entry only`);
      return e as DistrictHandleEntry;
    });
  };
  const bare = (e: DistrictHandleEntry) => e.handle.replace(/^@/, "");
  const all = new Set<string>();
  const bound = new Set<string>();
  const types = new Map<string, HandleType>();
  const rules: HandleRules = { state: { government: [], cm: [], police: [] }, districts: {}, all, bound, types };
  /** Whether the entry's handle_type is valid; a bad one is reported and the entry rejected */
  const typed = (e: DistrictHandleEntry, where: string): boolean => {
    // P4: the guard is the branch condition, so the type is narrowed, never asserted (the file is untrusted JSON)
    const t: unknown = e.handle_type;
    if (!isHandleType(t)) {
      problem(`${where} (${e.handle}): ${handleTypeProblem(t)}, entry rejected`);
      return false;
    }
    addHandleType(types, bare(e), t);
    return true;
  };
  for (const [i, e] of entries(root!.state, "state").entries()) {
    all.add(bare(e).toLowerCase());
    if (e.role === "police" || e.role === "collector") bound.add(bare(e).toLowerCase());
    if (!typed(e, `state[${i}]`)) continue;
    if (!e.verified || e.alternate) continue;
    if (e.role === "govt") rules.state.government.push(bare(e));
    else if (e.role === "cm") rules.state.cm.push(bare(e));
    else if (e.role === "police") rules.state.police.push(bare(e));
  }
  if (root!.districts !== undefined && (typeof root!.districts !== "object" || Array.isArray(root!.districts))) fail("districts must be an object keyed by district");
  // Police forces per district key, across every spelling of the district; pruned once after the loop
  const forcesByKey = new Map<string, PoliceForce[]>();
  for (const [name, list] of Object.entries(root!.districts ?? {})) {
    if (name.startsWith("_")) continue;
    // districtKey strips everything but ASCII letters and digits, so a name written only in Devanagari
    // would key on "" — and then every district whose name does not fold to ASCII would read that one
    // bucket's handles. The file is keyed by English name; say so rather than tag the wrong force.
    const key = districtKey(name);
    if (!key) fail(`districts.${name}: a district must be keyed by its English name`);
    // "Sawai Madhopur" and "SawaiMadhopur" are one district: merge, never let the later spelling
    // silently replace the earlier one's verified handles
    const d: HandleRules["districts"][string] = rules.districts[key] ?? { police: [] as string[], collector: [] as string[] };
    for (const [i, e] of entries(list, `districts.${name}`).entries()) {
      all.add(bare(e).toLowerCase());
      if (e.role === "police" || e.role === "collector") bound.add(bare(e).toLowerCase());
      if (!typed(e, `districts.${name}[${i}]`)) continue;
      if (e.verified && !e.alternate && (e.role === "police" || e.role === "collector") && !d[e.role].includes(bare(e))) {
        d[e.role].push(bare(e));
        if (e.role === "police") forcesByKey.set(key, [...(forcesByKey.get(key) ?? []), { handle: bare(e), towns: (e.towns ?? []).map(fold), words: (e.words ?? []).map(fold) }]);
        if (e.role === "collector" && e.offer_on_local) (d.offerLocal ??= []).push(bare(e));
      }
    }
    rules.districts[key] = d;
  }
  // A force list matters only where a district has two forces and the file says which is which
  for (const [key, forces] of forcesByKey) {
    if (forces.length >= 2 && forces.some((f) => f.towns.length || f.words.length)) rules.districts[key]!.forces = forces;
  }
  return rules;
}

// ─── Acting agents: unchanged, and still needed ─────────────────────────────
//
// The class-driven rules below cover the shapes the desk uses most. This machinery still decides the
// residual: the police on a NON-incident story ("पुलिस ने निकाली तिरंगा यात्रा"), the collector, police
// headquarters, whether a police or department subject is actually acting — and, on an incident, whether
// the officer the copy names belongs to ANOTHER district, which is the one case where a district's own
// police must not be tagged.

type Agent = "police" | "collector";

const folded = (words: string[]) => new Set(words.map(fold));
/** One-word titles of the district police and the collector */
const AGENT_WORDS = new Map<string, Agent>([
  ...[
    "थानाधिकारी", "थानाप्रभारी", "एसएचओ", "SHO", "एसपी", "SP", "एएसपी", "ASP", "डीएसपी", "DSP", "डीसीपी", "DCP", "एडीसीपी", "ADCP", "सीओ", "कोतवाल",
    "सीआई", "CI", "एसआई", "SI", "एएसआई", "ASI", "डीएसटी", "DST",
  ].map((w) => [fold(w), "police"] as [string, Agent]),
  ...["कलेक्टर", "कलक्टर", "जिलाधिकारी", "जिलाधीश", "डीएम", "DM"].map((w) => [fold(w), "collector"] as [string, Agent]),
]);
/** Two-word titles; "पुलिस" alone is the institution (below). The flag: a name may follow (a person's title) */
const AGENT_PAIRS: [string, string, Agent, boolean][] = (
  [
    ["थाना", "प्रभारी", "police", true], ["थाना", "अधिकारी", "police", true], ["पुलिस", "अधीक्षक", "police", true], ["पुलिस", "उपाधीक्षक", "police", true],
    ["पुलिस", "कमिश्नर", "police", true], ["पुलिस", "आयुक्त", "police", true], ["पुलिस", "प्रशासन", "police", false],
    ["जिला", "प्रशासन", "collector", false], ["जिला", "मजिस्ट्रेट", "collector", true],
  ] as [string, string, Agent, boolean][]
).map(([a, b, k, title]) => [fold(a), fold(b), k, title]);
const POLICE = fold("पुलिस");
const ADMINISTRATION = fold("प्रशासन");
/** "पुलिस की टीम ने", "पुलिस टीम ने", "पुलिस के जवानों ने" */
const TEAM = folded(["टीम", "टीमों", "टीमें", "जवानों", "जवान", "जाब्ते", "जाब्ता", "अधिकारियों"]);
const POSSESSIVE = folded(["का", "की", "के"]);
const AND = folded(["व", "और", "एवं", "तथा"]);
/** Words that end a title's name run: postpositions, conjunctions, the agent marker */
const NAME_STOP = folded(["ने", "का", "की", "के", "को", "से", "में", "पर", "द्वारा", "व", "और", "एवं", "तथा", "भी", "ही", "तक", "लिए"]);
/** What an agent does, as a noun after का/की/के: "पुलिस की बड़ी कार्रवाई", "कलेक्टर की अध्यक्षता" */
const ACTION_NOUNS = folded([
  "कार्रवाई", "कार्यवाही", "खुलासा", "सफलता", "कामयाबी", "गिरफ्त", "एक्शन", "सख्ती", "आदेश", "आदेशों", "निर्देश", "निर्देशों", "निर्देशन",
  "अध्यक्षता", "निरीक्षण", "दौरा", "फैसला", "पहल", "नाकाबंदी", "दबिश", "छापा", "छापेमारी", "अभियान", "जांच",
]);
const ADJECTIVES = folded(["बड़ी", "बड़ा", "बड़े", "सख्त", "औचक", "ताबड़तोड़", "त्वरित"]);
const SUCCESS = folded(["सफलता", "कामयाबी"]);
/** Police at work now: "थाना पुलिस कर रही बदमाशों की तलाश", "पुलिस मामले की जांच में जुटी" */
const ONGOING = folded(["जुटी", "जुटे", "जुटा", "जुट"]);
const DOING = folded(["रही", "रहा", "रहे"]);
/** Between "पुलिस" and the verb: the police are the object or the place, not the agent */
const NOT_AGENT = folded(["पर", "को", "से", "थाने", "थाना", "चौकी", "ने"]);
const CLAUSE = /[,،।॥;!?|:\n]+|\s[-–—]\s/u;
/** "सेवानिवृत्त ASP", "पूर्व कलेक्टर": not the office acting now */
const FORMER = folded(["सेवानिवृत्त", "रिटायर्ड", "रिटायर", "पूर्व", "तत्कालीन"]);
const DISTRICT_WORD = folded(["जिला", "जिले"]);
/** "ACB सीआई ने", "जीआरपी पुलिस ने": another force, not the district police */
const OTHER_FORCE = folded([
  "ACB", "एसीबी", "SOG", "एसओजी", "CBI", "सीबीआई", "ED", "ईडी", "NIA", "एनआईए", "ATS", "एटीएस", "NCB", "एनसीबी", "CID", "सीआईडी", "GRP", "जीआरपी",
  "RPF", "आरपीएफ", "BSF", "बीएसएफ", "CISF", "सीआईएसएफ", "CRPF", "सीआरपीएफ", "आर्मी", "सेना",
]);
const POLICE_HQ = /पुलिस\s*मुख्यालय|डीजीपी|\bDGP\b|राजस्थान\s*पुलिस/gu;
const DGP = /डीजीपी|DGP/u;
const CM_SUBJECT = /(?:मुख्यमंत्री|सीएम|CM)\s*(?:श्री\s*)?भजनलाल|भजनलाल\s*शर्मा/u;
/**
 * Owner, 2 Dec 2026: an incident about the district-level election (जिला प्रमुख, उप जिला प्रमुख, a जिला परिषद or पंचायत
 * समिति member: "सदस्य का अपहरण", "नामांकन के दौरान हंगामा"). The desk removed the district police on all 16 such posts of
 * 15 Nov–2 Dec and put the collector on most. Both are offered, neither tagged. Polling-day copy (मतदान, मतगणना, प्रधान
 * चुनाव में हंगामा) is not this: the desk kept the police on all 17 of those. Not a former holder (electionRow)
 */
const ELECTION_ROW = /(?:उप\s*)?जिला\s*प्रमुख|जिला\s*परिषद\s*(?:सदस्य|चुनाव|वार्ड)|पंचायत\s*समिति\s*सदस्य/u;
/** A former holder ("पूर्व उप जिला प्रमुख के बेटे पर हमला", "पूर्व जिला परिषद सदस्य की हत्या"): a crime story, not the election */
const FORMER_ELECTION_HOLDER = /पूर्व\s*(?:उप\s*)?(?:जिला\s*प्रमुख|जिला\s*परिषद\s*सदस्य|पंचायत\s*समिति\s*सदस्य)/gu;
/** Polling or counting day: the desk kept the police on all of these ("जिला प्रमुख चुनाव की मतगणना के दौरान हंगामा") */
const POLLING_DAY = /मतदान|मतगणना|वोटिंग/u;
/** A district-level election story, as ELECTION_ROW and the two guards above read it */
function electionRow(text: string): boolean {
  const t = text.replace(FORMER_ELECTION_HOLDER, " ");
  return ELECTION_ROW.test(t) && !POLLING_DAY.test(text);
}
/** Police HQ in the headline or first point, acting or not ("राजस्थान पुलिस और NSG के बीच समन्वय", "DGP राजीव शर्मा से मुलाकात") */
const STATE_POLICE_NAMED = /राजस्थान\s*पुलिस(?!\s*अकादमी)|पुलिस\s*मुख्यालय|डीजीपी|(?<![A-Za-z])DGP(?![A-Za-z])/u;
/** Another state's or a former DGP ("पंजाब के DGP", "पूर्व डीजीपी"): not Rajasthan Police HQ */
const OTHER_DGP = /(?:पूर्व|रिटायर्ड|सेवानिवृत्त|पंजाब|हरियाणा|गुजरात|मध्यप्रदेश|मध्य\s*प्रदेश|उत्तर\s*प्रदेश|यूपी|एमपी|दिल्ली|बिहार|महाराष्ट्र|हिमाचल|उत्तराखंड|जम्मू|कश्मीर|असम|बंगाल|केरल|कर्नाटक|तमिलनाडु|तेलंगाना|आंध्र|ओडिशा|झारखंड|छत्तीसगढ़|गोवा)\s*(?:के|की|का)?\s*(?:DGP|डीजीपी)/gu;
/**
 * The state government DECIDING: "राज्य सरकार ने", "...का फैसला", "...के आदेश"; never "राज्य सरकार के
 * खिलाफ धरना". Kept as a precise test rather than letting the `government` class tag @RajGovOfficial on
 * its own: the class fires on any departmental word, and the handle's 83 posts were all the secretariat,
 * a state commission, a state scheme or government employees — a beat, not everything with a विभाग in it.
 */
const GOVT_ACTS = String.raw`\s*(?:ने|(?:का|की|के)\s*(?:बड़ा\s*|बड़ी\s*|बड़े\s*|नई\s*|नया\s*)?(?:फैसला|फैसले|निर्णय|आदेश|निर्देश|योजना|घोषणा|मंजूरी|पहल|अधिसूचना))`;
const GOVT = new RegExp(String.raw`(?:राज्य|प्रदेश)\s*सरकार${GOVT_ACTS}|सरकार\s*का\s*(?:बड़ा\s*)?फैसला|सरकार\s*ने\s*(?:जारी|लिया|दी|किया)|कैबिनेट|मंत्रिमंडल|अधिसूचना\s*जारी|आदेश\s*जारी|भजनलाल\s*सरकार`, "u");
const NE = fold("ने");
const BY = fold("द्वारा");
const TO = fold("को");
const GOT = fold("मिली");
const DO = fold("कर");
const CUSTODY = fold("गिरफ्त");

/** The agent starting at tokens[i], how many tokens it spans, and whether a name may follow it */
function agentAt(t: string[], i: number): { kind: Agent; len: number; title: boolean } | null {
  for (const [a, b, kind, title] of AGENT_PAIRS) if (t[i] === a && t[i + 1] === b) return { kind, len: 2, title };
  const one = AGENT_WORDS.get(t[i] ?? "");
  if (one) return { kind: one, len: 1, title: true };
  if (t[i] === POLICE) return { kind: "police", len: 1, title: false };
  return null;
}

/** The action right after an agent run (tokens[j] on): "ने", "द्वारा", "की (बड़ी) कार्रवाई", "को (मिली) सफलता" */
function actsAt(t: string[], j: number, police: boolean): boolean {
  const w = t[j];
  if (w === undefined) return false;
  if (w === NE || w === BY) return true;
  let k = j + 1;
  if (POSSESSIVE.has(w)) {
    while (ADJECTIVES.has(t[k] ?? "")) k++;
    return ACTION_NOUNS.has(t[k] ?? "");
  }
  if (w === TO) {
    if (t[k] === GOT) k++;
    while (ADJECTIVES.has(t[k] ?? "")) k++;
    return SUCCESS.has(t[k] ?? "");
  }
  if (!police) return false;
  if (w === CUSTODY) return true;
  // Work in progress within a few words, with nothing that makes the police the object or the place
  for (let m = j; m < Math.min(t.length, j + 6); m++) {
    if (NOT_AGENT.has(t[m]!)) return false;
    if (ONGOING.has(t[m]!)) return true;
    if (t[m] === DO && DOING.has(t[m + 1] ?? "")) return true;
  }
  return false;
}

/** Agents the text names as acting, split by whether they are this story's district or another's */
export interface ActingAgents {
  /** Ours: the district police / collector of this story */
  ours: Set<Agent>;
  /** Named as acting, but belonging to another district ("बूंदी SP ने" in a Jaipur story) */
  elsewhere: Set<Agent>;
}

/**
 * Which of the district police and the collector the text names as acting, clause by clause. `elsewhere`
 * says a word names another district: "बूंदी SP ने" in a Jaipur story is not Jaipur's police, and it is
 * reported separately so an incident rule can decline to tag our own force.
 */
export function agentsActing(text: string, elsewhere: (word: string) => boolean = () => false): ActingAgents {
  const out: ActingAgents = { ours: new Set<Agent>(), elsewhere: new Set<Agent>() };
  for (const clause of text.normalize("NFC").split(CLAUSE)) {
    const t = fold(clause).split(" ").filter(Boolean);
    for (let i = 0; i < t.length; ) {
      if (!agentAt(t, i)) {
        i++;
        continue;
      }
      const kinds = new Set<Agent>();
      let j = i;
      // An agent run: "थाना पुलिस", "कलेक्टर टीना डाबी", "पुलिस व प्रशासन", "पुलिस की टीम"
      for (;;) {
        const a = agentAt(t, j);
        if (!a) break;
        kinds.add(a.kind);
        j += a.len;
        if (!a.title) {
          if (POSSESSIVE.has(t[j] ?? "") && TEAM.has(t[j + 1] ?? "")) j += 2;
          else if (TEAM.has(t[j] ?? "")) j += 1;
        } else {
          // A name after the title: up to 4 words that are not postpositions or another agent
          for (let n = 0; n < 4 && j < t.length && !NAME_STOP.has(t[j]!) && !agentAt(t, j); n++) j++;
        }
        if (AND.has(t[j] ?? "")) {
          if (agentAt(t, j + 1)) {
            j += 1;
            continue;
          }
          // "पुलिस व प्रशासन ने": the general administration joins the run but tags nobody itself
          if (t[j + 1] === ADMINISTRATION) j += 2;
        }
        break;
      }
      // What stands before the run: "सेवानिवृत्त", another force ("ACB सीआई"), or another district ("बूंदी SP",
      // "सवाई माधोपुर एसपी", "बूंदी जिले के एसपी", "बूंदी जिला पुलिस", "बूंदी के एसपी", "बूंदी की पुलिस").
      //
      // The possessive is stepped over on its own, not only as part of "जिले के". "बूंदी के एसपी ने" is
      // the commonest way the copy names another district's officer, and while this only looked for
      // "[district] [जिला|जिले] [का|की|के]" that sentence tagged OUR district's police — the one error
      // this whole file is built to avoid, and now the likeliest, because an incident tags the district
      // force whether or not the copy names it acting.
      let k = i - 1;
      if (POSSESSIVE.has(t[k] ?? "")) k -= 1;
      if (DISTRICT_WORD.has(t[k] ?? "")) k -= 1;
      const place = (t[k] !== undefined && elsewhere(t[k]!)) || (k >= 1 && elsewhere(`${t[k - 1]} ${t[k]}`));
      const former = FORMER.has(t[i - 1] ?? "") || OTHER_FORCE.has(t[i - 1] ?? "");
      if (actsAt(t, j, kinds.has("police"))) {
        for (const kk of kinds) {
          if (place) out.elsewhere.add(kk);
          else if (!former) out.ours.add(kk);
        }
      }
      i = Math.max(j, i + 1);
    }
  }
  return out;
}

/** The agents of THIS district the text names as acting. */
export function actingAgents(text: string, elsewhere: (word: string) => boolean = () => false): Set<Agent> {
  return agentsActing(text, elsewhere).ours;
}

/**
 * The subjects (by entry id) the text names as acting: the action right after the name ("जयपुर पुलिस ने",
 * "आरपीएससी की बड़ी कार्रवाई"), not a former office or another force before it. "जयपुर पुलिस पर पथराव" is not.
 */
function actingSubjects(text: string, subjects: SubjectRules): Set<string> {
  const out = new Set<string>();
  for (const clause of text.normalize("NFC").split(CLAUSE)) {
    const chars = [...fold(clause)];
    const t = chars.join("").split(" ").filter(Boolean);
    // Token index of a folded character position (fold leaves single spaces between words)
    const tokenAt = (pos: number) => chars.slice(0, pos).filter((c) => c === " ").length;
    for (const m of subjects.gazetteer.find(clause)) {
      const first = tokenAt(m.start);
      if (FORMER.has(t[first - 1] ?? "") || OTHER_FORCE.has(t[first - 1] ?? "")) continue;
      if (actsAt(t, tokenAt(m.end) + 1, m.entry.data.kind === "police")) out.add(m.entry.id);
    }
  }
  return out;
}

/**
 * Police HQ named as acting in the text: "डीजीपी (राजीव शर्मा) ने", "राजस्थान पुलिस की बड़ी कार्रवाई". Not "राजस्थान पुलिस के
 * जवान की मौत" or "पुलिस मुख्यालय पर प्रदर्शन".
 */
function policeHqActs(text: string): boolean {
  for (const clause of text.normalize("NFC").split(CLAUSE)) {
    for (const m of clause.matchAll(POLICE_HQ)) {
      const t = fold(clause.slice(m.index + m[0].length)).split(" ").filter(Boolean);
      let j = 0;
      // A name after the DGP's title; "के जवानों" after the force
      if (DGP.test(m[0])) for (let n = 0; n < 4 && j < t.length && !NAME_STOP.has(t[j]!); n++) j++;
      else if (POSSESSIVE.has(t[0] ?? "") && TEAM.has(t[1] ?? "")) j = 2;
      if (actsAt(t, j, true)) return true;
    }
  }
  return false;
}

/** Whether folded text holds a folded name as whole words */
const namesPhrase = (foldedText: string, name: string): boolean => !!name && ` ${foldedText} `.includes(` ${name} `);

/** P4: which of a district's forces a story belongs to, or none (then every force is offered) */
export interface ForceChoice {
  handle: string | null;
  offer: string[];
  why: string;
}

/**
 * P4 (owner, 25 Nov 2026): the force of a district with two (Jaipur and Jodhpur commissionerate / rural, Kota city /
 * rural, Khairthal / Bhiwadi). First the words that name a force anywhere in the copy ("कोटा ग्रामीण की मंडाना थाना
 * पुलिस", "पुलिस कमिश्नरेट"), then the place-line town or a town the headline or first point names, against each
 * force's own list. Words or towns of two forces, or a town in neither list: unclear, so both are offered and neither
 * tagged. No town at all: the first force (the HQ city), as before. On 23-24 Nov the desk removed @jaipur_police 12
 * times, 8 of them on Jaipur-rural towns.
 */
export function choosePoliceForce(forces: readonly PoliceForce[], copy: { headline: string; points: readonly string[]; town?: string | null }): ForceChoice {
  if (!forces.length) return { handle: null, offer: [], why: "no police force in the data" };
  const all = forces.map((f) => f.handle);
  const text = fold([copy.headline, ...copy.points].join(" "));
  const named = forces.filter((f) => f.words.some((w) => namesPhrase(text, w)));
  if (named.length === 1) return { handle: named[0]!.handle, offer: [], why: "the copy names this force" };
  if (named.length > 1) return { handle: null, offer: all, why: "the copy names more than one force" };
  const head = fold([copy.headline, copy.points[0] ?? ""].join(" "));
  const town = copy.town ? fold(copy.town) : "";
  const inArea = (f: PoliceForce) => f.towns.find((t) => t === town || namesPhrase(head, t));
  const placed = forces.filter((f) => inArea(f) !== undefined);
  if (placed.length === 1) return { handle: placed[0]!.handle, offer: [], why: `${inArea(placed[0]!)!.normalize("NFC")} is in this force's area` };
  if (placed.length > 1) return { handle: null, offer: all, why: "the copy names towns of more than one force" };
  if (town) return { handle: null, offer: all, why: `which force holds ${copy.town} is not in the data` };
  return { handle: forces[0]!.handle, offer: [], why: "no town named: the district HQ's force" };
}

/** "पुलिस कमिश्नरेट", "पुलिस कमिश्नर", "SP", "थाना पुलिस": the headline names a district police force itself */
const FORCE_NAMES: [string, ...string[]][] = [
  ["पुलिस", "कमिश्नरेट"], ["कमिश्नरेट"], ["पुलिस", "कमिश्नर"], ["पुलिस", "आयुक्त"], ["पुलिस", "आयुक्तालय"], ["पुलिस", "अधीक्षक"],
  ["एसपी"], ["sp"], ["थाना", "पुलिस"], ["जिला", "पुलिस"],
].map((w) => w.map(fold) as [string, ...string[]]);

/**
 * P4: a story ABOUT the district's police: its headline names the force (a commissionerate, its commissioner, the SP,
 * a thana's police), not another force ("ACB एसपी"), another district's ("बूंदी SP") or a former officer. Such a story
 * tags the force whatever its class ("जोधपुर पुलिस कमिश्नरेट में कांस्टेबल प्रमोशन…" → @CP_Jodhpur, added by the desk on X).
 */
function namesOwnForce(headline: string, elsewhere: (word: string) => boolean): boolean {
  for (const clause of headline.normalize("NFC").split(CLAUSE)) {
    const t = fold(clause).split(" ").filter(Boolean);
    for (let i = 0; i < t.length; i++) {
      if (!FORCE_NAMES.some((w) => w.every((x, j) => t[i + j] === x))) continue;
      let k = i - 1;
      if (POSSESSIVE.has(t[k] ?? "")) k -= 1;
      if (DISTRICT_WORD.has(t[k] ?? "")) k -= 1;
      if ((t[k] !== undefined && elsewhere(t[k]!)) || (k >= 1 && elsewhere(`${t[k - 1]} ${t[k]}`))) continue;
      if (FORMER.has(t[i - 1] ?? "") || OTHER_FORCE.has(t[i - 1] ?? "")) continue;
      return true;
    }
  }
  return false;
}

/** Police and department subjects are tagged only when acting, as the district police are; people and the rest when named */
const ONLY_ACTING: ReadonlySet<string> = new Set(["police", "department"]);
/** A police or administrative venue: where a protest or a delegation goes (§3.2) */
const VENUE = /(?<![\p{L}\p{M}])(?:(?:पुलिस\s*)?कमिश्नरेट|पुलिस\s*आयुक्तालय|थाने|थाना|पुलिस\s*चौकी|एसपी\s*(?:कार्यालय|ऑफिस)|कलेक्ट्रेट|कलेक्टरेट|कलक्ट्रेट|कलेक्टर\s*(?:कार्यालय|ऑफिस)|जिला\s*मुख्यालय|घेराव)(?![\p{L}\p{M}])/u;
/** Classes where the district force or the collector stands alone: nothing of the desk's joins them */
const EXCLUSIVE: ReadonlySet<StoryClass> = new Set<StoryClass>(["incident", "administration"]);

export interface HandlePickInput {
  headline: string;
  points: string[];
  /**
   * The STATED district (explicit: the copy, or the file code of a reporter tied to one district;
   * composeBreaking passes nothing else). The only district a police, collector or administration handle is
   * ever picked by; it also sets the post's visible hashtag.
   */
  district: string | null;
  rajasthan: boolean;
  leaderPost: boolean;
  /** The file's headline line before its place prefix was taken off ("#BJP #Kota: ..."), when known */
  rawHeadline?: string;
  /**
   * The district the file name's code states (slotFromTags().district). Compared with `district` for a
   * warning only: when it should stand for the story, composeBreaking has already put it in `district` (and
   * left it out for a bureau reporter such as Navin). Measured over 6,878 of this desk's files it fills a gap
   * the copy left 18 times and disagrees with the copy 195 times.
   */
  fileDistrict?: string | null;
  /** The reporter token from the file name (slotFromTags().reporterToken). Never read from the post text. */
  reporterToken?: string | null;
  /** slotFromTags().unknownCode — a code-shaped token the places file does not carry. Surfaced as a warning. */
  unknownBureauCode?: string | null;
  /** Whether a word names a district other than the story's (from the places file); none: never */
  elsewhere?: (word: string) => boolean;
  /** The Hindi town of the place line, when there is one: picks the police force of a district with two (P4) */
  town?: string | null;
}

/** Why a handle is on the draft or offered: shown as the suggestion's entity */
export type HandleReason =
  | "cm" | "police" | "collector" | "government" | "state_police" | "subject" | "desk" | "party" | "reporter"
  /** Offered from the filing reporter's measured rates (reporter-prior brief §3); never tagged */
  | "prior"
  /** Offered from a reporter's desk-declared beat whose keywords the copy matches (§3.3); never tagged */
  | "beat"
  /** Offered for an office named without its holder: "CM ने" (§6); never tagged */
  | "office";

interface HandlePickBase {
  handle: string;
  /** The subject's title, the party's name, the reporter's name, or the directory name (reason "desk") */
  title?: string;
  /** The "why" line for the desk ("rituraj files @RajGovOfficial stories 62% of the time (102 posts)") */
  detail?: string;
  /** P2: the rule chose it, and it was moved off the post to fit X's 280 (offered first instead; reason "length") */
  movedFor?: "length";
}

/** A handle the reporter prior offers: always its rule id, smoothed rate and sample size */
export interface PriorHandlePick extends HandlePickBase {
  reason: "prior";
  source: PriorRuleId;
  /** The smoothed rate, rounded to 2 places */
  score: number;
  /** The reporter's posts the rate rests on */
  n: number;
}

/** Any other handle: never a score */
export interface RuleHandlePick extends HandlePickBase {
  reason: Exclude<HandleReason, "prior">;
  /** The stable rule id (proposals.ts PROPOSAL_SOURCES); absent: derived from `reason` by handleSource */
  source?: PlainRuleId;
  score?: never;
  n?: never;
}

export type HandlePick = PriorHandlePick | RuleHandlePick;

export interface HandleResult {
  handles: HandlePick[];
  /** The story class every rule hung off, for the draft's audit line */
  cls: StoryClass;
  why: string;
  /**
   * Things the desk should see that never block a tag: a reporter token the roster does not carry, a
   * code the places file does not carry, a reporter whose districts disagree with the story's. The
   * unmatched tokens are how the roster gets completed — log them.
   */
  warnings: string[];
  /**
   * The file named a reporter this post would have carried a byline for, and the list does not have
   * them. A field rather than a string in `warnings` so callers can tell this apart from a real problem:
   * it is true of about 45% of files today and will stay common until the list fills in.
   */
  unmatchedReporter: string | null;
  /**
   * Handles OFFERED to the desk, never tagged on their own (one click to add): the district police on party
   * copy at a police or administrative venue (§3.2), an institution political copy names only in passing
   * in its body (§3.3). Only ever handles of the data files.
   */
  suggestions: HandlePick[];
}

export interface PickOptions {
  subjects?: SubjectRules;
  /** Handles the desk added with keywords (the org's handle_directory, source "desk") */
  desk?: DeskHandleRules;
  reporters?: ReporterRules;
  parties?: PartyRules;
  /**
   * The ceiling. 3 is what the desk uses: 114 of 1,002 posts carried 3 or more handles, nearly all
   * political. Raise to 4 only if the political 4-handle shape (two leaders + party + reporter) matters
   * more than the risk of a wider tag.
   */
  max?: number;
  /** When the story came in: a suggest_only subject's emit_window is read against it */
  at?: Date;
  /**
   * The election campaign tag this story belongs to (post-tags.ts electionOf), or none. On Rajasthan copy it replaces
   * the class's handles with the election shape: collector, every named party, reporters (owner, 20 Nov 2026).
   */
  election?: string | null;
  /**
   * Election stories only: the district the composer worked out when the copy states none (the headline's
   * "बीकानेर जिला परिषद", a town's district, the reporter's). Used for the collector and nothing else (owner, 20 Nov
   * 2026: "चुनाव की हर खबर में DM"); the police and every other rule still see only the stated district.
   */
  electionDistrict?: string | null;
}

/** One entry per handle, first occurrence wins */
function dedupe(picks: readonly HandlePick[]): HandlePick[] {
  const out: HandlePick[] = [];
  for (const p of picks) if (!out.some((o) => o.handle.toLowerCase() === p.handle.toLowerCase())) out.push(p);
  return out;
}

/** Every handle the district-handles rules can tag, lowercase */
function ruleHandles(rules: HandleRules): Set<string> {
  const all = [...rules.state.government, ...rules.state.cm, ...rules.state.police, ...Object.values(rules.districts).flatMap((d) => [...d.police, ...d.collector])];
  return new Set(all.map((h) => h.toLowerCase()));
}

/**
 * 0–3 verified handles for the post, with the class they were chosen by.
 *
 * The shape is chosen by story class, because that is what the published output says drives it:
 *
 *   leader_post    → nobody, not even the reporter
 *   soft           → nobody (19.9% of posts: festivals, pujas, obituaries, columns, election bulletins)
 *   incident       → the district police, ALONE (248 of 302 police tags were the only handle)
 *   administration → the district collector, ALONE (101 of 117)
 *   political      → named leaders, then the party, then our reporter (the 3- and 4-handle shape)
 *   government     → the department or the state government, then our reporter
 *   other          → subjects named in the copy, then our reporter; nobody if nothing is named
 *
 * Within a class a handle found in the headline ranks before one found in the body, handles the desk
 * added come after the files' own, and the reporter is always last (290 of 339 placements).
 */
export function pickHandlesExplained(story: HandlePickInput, rules: HandleRules, opts: PickOptions = {}): HandleResult {
  const {
    subjects = EMPTY_SUBJECT_RULES, desk = EMPTY_DESK_HANDLE_RULES, reporters = EMPTY_REPORTER_RULES, parties = EMPTY_PARTY_RULES, max = 3, at, election = null, electionDistrict = null,
  } = opts;
  const warnings: string[] = [];

  // The desk's own tag run is part of the headline for classification: a file whose line 1 is
  // "#BJP #Kota: ..." is party copy even after the parser has taken the prefix off the stored headline.
  const head = (story.rawHeadline?.trim() || story.headline).normalize("NFC");
  const body = story.points.join("\n").normalize("NFC");
  const all = `${head}\n${body}`;

  // The stated district decides, and only it. The file code is not a fallback here: the composer decides whether
  // it stands (not for a bureau reporter: Navin's ACB stories from every district come in as JPR, and a wrong
  // @JaipurPolice tags an uninvolved force on a public post — b6 fix brief P0).
  const district = story.district || null;
  if (story.fileDistrict && story.district && districtKey(story.fileDistrict) !== districtKey(story.district)) {
    warnings.push(`the file name says ${story.fileDistrict}, the copy says ${story.district}; the copy decides (it sets the hashtag)`);
  }
  if (story.unknownBureauCode) {
    warnings.push(`the file name's district code "${story.unknownBureauCode}" is not in the places file; add it there to use it`);
  }
  const local = district ? rules.districts[districtKey(district)] : undefined;

  // Devanagari gives proper nouns no orthographic cue, so a headline that is nothing but "अशोक गहलोत"
  // has no political signal without this hint. Measured: political recall 92.5% with it, 84.4% without.
  const namedPolitical =
    (subjects.count > 0 && subjects.gazetteer.find(head).some((m) => m.entry.data.kind === "person" && !subjectExcluded(m, all))) || namesAnyParty(head, parties);
  const { cls, why } = classify({ headline: head, points: story.points, leaderPost: story.leaderPost, namedPolitical });

  // The reporter, resolved now and appended last. An unresolved name is reported, never guessed at.
  // Every reporter the file name names (pickReporters: one, or several written one after another)
  const rep = pickReporters(story.reporterToken, reporters);
  const byline = (m: ReporterMatch): HandlePick => ({ handle: m.handle, reason: "reporter", title: m.name });
  let unmatchedReporter: string | null = null;
  let noted = false;
  /**
   * Called where a byline slot really exists. A crime story in Rajasthan has none — the district force
   * takes the post — so saying "no byline" there would bury the warnings that do mean something. The
   * name itself is still stored on the draft whatever the class, so an editor's edit can still teach it.
   */
  const noteByline = () => {
    if (noted) return;
    noted = true;
    unmatchedReporter = rep.unmatchedToken;
    if (rep.collision) warnings.push(`the file name's "${rep.collision}" names more than one reporter, so nobody was tagged; the full name in the file name decides`);
    for (const m of rep.matches) {
      if (districtMismatch(m, district)) warnings.push(`@${m.handle} usually files from ${m.districts.join("/")}, not ${district}`);
    }
  };

  const picks: (RuleHandlePick & { inHeadline: boolean })[] = [];
  const add = (handles: string[] | undefined, reason: RuleHandlePick["reason"], inHeadline: boolean, title?: string) => {
    // One handle per use is enough: the first verified one
    const h = handles?.[0];
    if (h) picks.push({ handle: h, reason, inHeadline, ...(title && { title }) });
  };
  const suggested: HandlePick[] = [];
  /**
   * The district's force (P4). Four districts have two verified ones (Jaipur, Jodhpur, Kota, Khairthal-Tijara); the
   * file's towns and words decide which (choosePoliceForce). When they cannot, both are offered and neither tagged, and
   * the draft says so. A district with two forces and no lists keeps the first, with a warning.
   */
  const policeChoice = (): ForceChoice | null => {
    if (!local?.police.length) return null;
    if (local.forces) return choosePoliceForce(local.forces, { headline: head, points: story.points, town: story.town });
    if (local.police.length > 1) {
      warnings.push(`${district} has ${local.police.length} police handles (@${local.police.join(", @")}); @${local.police[0]} was used — check the town`);
    }
    return { handle: local.police[0]!, offer: [], why: "" };
  };
  // A force offered (two forces, unclear) still holds the police slot: the incident shape does not fall through to the
  // body's subjects, so nothing else changes on the post (P4: no side effects beyond the force itself)
  let policeOffered = false;
  const addDistrictPolice = (inHeadline: boolean) => {
    if (picks.some((p) => p.reason === "police")) return;
    const c = policeChoice();
    if (!c) return;
    if (c.handle) {
      picks.push({ handle: c.handle, reason: "police", inHeadline, ...(local?.forces && { detail: `district.police: ${c.why}` }) });
      for (const h of c.offer) suggested.push({ handle: h, reason: "police", detail: `${district} has two police forces: ${c.why}` });
      return;
    }
    policeOffered = true;
    for (const h of c.offer) suggested.push({ handle: h, reason: "police", detail: `${district} has two police forces: ${c.why}` });
    warnings.push(`${district} has two police forces and ${c.why}; both are offered, neither tagged`);
  };
  // P4: the headline names the district's force itself (a commissionerate, the SP, a thana's police)
  const forceNamed = story.rajasthan && namesOwnForce(head, story.elsewhere ?? (() => false));
  /** A subject to the post, or to the suggestions when its entry is suggest_only (seasonal: @CeoRajasthan) */
  const addSubject = (m: GazetteerMatch<SubjectData>, inHeadline: boolean) => {
    const d = m.entry.data;
    if (subjectEmits(d, at)) add([d.handle], "subject", inHeadline, d.title);
    else suggested.push({ handle: d.handle, reason: "subject", title: d.title });
  };
  const namedSubjects = (text: string, inHeadline: boolean) => {
    if (!subjects.count) return;
    const acting = actingSubjects(text, subjects);
    const found = subjects.gazetteer
      .find(text)
      .filter((m) => (!ONLY_ACTING.has(m.entry.data.kind) || acting.has(m.entry.id)) && !subjectExcluded(m, all))
      .sort((a, b) => a.start - b.start);
    for (const m of found) addSubject(m, inHeadline);
  };
  const done = (handles: HandlePick[]): HandleResult => ({
    handles, cls, why, warnings, unmatchedReporter,
    suggestions: dedupe(suggested).filter((s) => !handles.some((h) => h.handle.toLowerCase() === s.handle.toLowerCase())),
  });
  // Copy from outside Rajasthan tags no state institution. Our own reporter still goes on it — the
  // Delhi-datelined posts in the window carried @vyaskamalkant or @ashvinigokul and nothing else.
  const onlyReporter = (): HandleResult => {
    // Outside Rajasthan there is no district force to take the post, so the byline is the whole tag
    noteByline();
    return done(rep.matches.slice(0, max).map((m) => byline(m)));
  };

  // ── a leader's own post: nobody at all, not even the desk's own handle ────
  if (cls === "leader_post") return done([]);



  // A seasonal institution (suggest_only, @CeoRajasthan) named anywhere in Rajasthan copy is offered whatever the
  // class — the collector alone on a roll-publication story is still right for the post, and the desk can add
  // the CEO with a click (b6 fix brief P2). Its exclusions are read against the whole post.
  if (subjects.count && story.rajasthan) {
    for (const m of subjects.gazetteer.find(all)) {
      if (m.entry.data.suggestOnly && !subjectEmits(m.entry.data, at) && !ONLY_ACTING.has(m.entry.data.kind) && !subjectExcluded(m, all)) {
        suggested.push({ handle: m.entry.data.handle, reason: "subject", title: m.entry.data.title });
      }
    }
  }
  // An MLA's own handle (party-handles.json, scope "mla") the copy names is OFFERED whatever the class, never tagged
  // (user decision, 13 Nov 2026). When a verified subject entry tags the same handle, done() drops the offer.
  // No Rajasthan gate (M3: "खर्रा दिल्ली दौरे पर" offers him, as no person handle has a location limit), and no
  // attack or criticism filter (M2): a named MLA is offered on a story attacking them too — the desk tagged
  // @V_S_Kanawat on 13 Nov on a story where villagers attacked him. attackTargets() only ever applies to parties.
  for (const m of pickMlaHandles(all, parties)) suggested.push({ handle: m.handle, reason: "party", title: m.name });

  // P7 (owner, 25 Nov 2026): the desk's regular hand-added handles, OFFERED only, never tagged by these rules.
  // The CM named (भजनलाल शर्मा): the CM's handles, @RajCMO included (the desk added it on X on 7 CM stories, 23-24 Nov)
  if (story.rajasthan && (CM_SUBJECT.test(all) || (subjects.count > 0 && subjects.gazetteer.find(all).some((m) => rules.state.cm.some((h) => h.toLowerCase() === String(m.entry.data.handle).toLowerCase()) && !subjectExcluded(m, all))))) {
    for (const h of rules.state.cm) suggested.push({ handle: h, reason: "cm", detail: "the CM is named in the copy: offered" });
  }
  // Police HQ named in the headline or first point (owner, 2 Dec 2026: the desk typed @PoliceRajasthan by hand on 11 of the
  // 29 such posts of 15 Nov–2 Dec, so it is offered, never tagged by this). A tag from policeHqActs still stands
  if (story.rajasthan && STATE_POLICE_NAMED.test(`${head}
${story.points[0] ?? ""}`.replace(OTHER_DGP, " "))) {
    for (const h of rules.state.police) suggested.push({ handle: h, reason: "state_police", detail: "Rajasthan Police HQ is named: offered" });
  }
  // A collector the file marks offer_on_local (@DmChittorgarh), on the district's local copy with no byline, not crime
  if (story.rajasthan && local?.offerLocal && cls !== "incident" && !rep.matches.length) {
    for (const h of local.offerLocal) suggested.push({ handle: h, reason: "collector", detail: `the desk adds the ${district} collector to its local stories: offered` });
  }

  // Handles the desk added with keywords, computed here because they ride on every class except the two
  // where the district force stands alone. Never a handle of the files (verified or not) nor a lookalike
  // of one: the files' own rules decide when those are tagged.
  //
  // Settings rows (handle fixes F1) differ in three ways: they are only OFFERED until the desk has posted them twice
  // (data.settings.suggestOnly); a promoted one matched by its names is offered, not tagged, on the two classes where
  // the district force stands alone; and police, collector and admin rows are also matched by the story's stated
  // district, tagged (once promoted) only on their own class (police: incident, collector/admin: administration).
  const deskPicks: HandlePick[] = [];
  if (desk.count && story.rajasthan) {
    const governed = new Set([...(rules.all ?? ruleHandles(rules)), ...(subjects.handles ?? []), ...(parties.handles ?? []), ...(reporters.handles ?? [])]);
    const exclusive = EXCLUSIVE.has(cls);
    const take = (d: DeskHandleData, emits: boolean) => {
      if (fileLookalike(d.handle, governed) !== null) return;
      const pick: HandlePick = { handle: d.handle, reason: "desk", title: d.title };
      if (!d.settings) {
        // A learned keyword not yet on two posted stories: offered, on any class
        if (d.suggestOnly) suggested.push(pick);
        else if (!exclusive) deskPicks.push(pick);
      } else if (emits && !d.settings.suggestOnly) deskPicks.push(pick);
      else suggested.push(pick);
    };
    // Headline matches before body matches, as the files' own picks are ordered
    for (const text of [head, body]) {
      for (const m of desk.gazetteer.find(text).sort((a, b) => a.start - b.start)) take(m.entry.data, !exclusive);
    }
    if (district) {
      for (const d of desk.byDistrict?.get(districtKey(district)) ?? []) {
        const own = d.settings?.type === "police" ? cls === "incident" : cls === "administration";
        take(d, own);
      }
    }
  }

  // ── election mode (owner, 20 Nov 2026): the district collector, every party the copy names, the reporters ──
  // What the desk typed by hand on result day: "@BikanerDm @INCRajasthan @BJP4Rajasthan", "@DmJaisalmer
  // @INCRajasthan". It replaces the class's own shape, the soft "result bulletin tags nobody" included, for as long
  // as the election campaign in campaigns.json runs. Four handles at most, a reporter's slot kept.
  if (election && story.rajasthan) {
    noteByline();
    const own: HandlePick[] = [];
    // The stated district's collector, else the one of the district the composer worked out (electionDistrict)
    const dm = local ?? (electionDistrict ? rules.districts[districtKey(electionDistrict)] : undefined);
    if (dm?.collector[0]) own.push({ handle: dm.collector[0], reason: "collector" });
    for (const p of namedParties(all, parties, true)) own.push({ handle: p.handle, reason: "party", title: p.name });
    // A leader or institution the headline names, then the desk's own keyword handles
    namedSubjects(head, true);
    for (const p of picks) own.push({ handle: p.handle, reason: p.reason, ...(p.title && { title: p.title }) });
    own.push(...deskPicks);
    const cap = Math.max(max, 4);
    const bylines = rep.matches.filter((m) => !own.some((o) => o.handle.toLowerCase() === m.handle.toLowerCase())).slice(0, Math.min(2, cap)).map((m) => byline(m));
    const result = done(dedupe(own).slice(0, cap - bylines.length).concat(bylines));
    return { ...result, why: `an election story (#${election}): the collector, the parties named and the reporters` };
  }
  // ── soft: no institution and no byline — the 19.9% the desk tags nobody on ─
  // The desk's own handles are not an institution: the org asked for that keyword, so a fair or a puja
  // still reaches the local handle it was added for.
  // Our reporters on every story they file, whatever its class (owner, 20 Nov 2026: "the handles I mentioned should be
  // tagged"). Before, only political, government, other and court copy carried the byline (desk habit: 290 of 339).
  // A leader's own post still carries nobody (returned above). Two reporters at most, last; a second one only while the
  // story's own first handle keeps its slot.
  const withBylines = (ranked: HandlePick[]): HandleResult => {
    noteByline();
    const mineAll = rep.matches.filter((m) => !ranked.some((o) => o.handle.toLowerCase() === m.handle.toLowerCase()));
    let count = Math.min(mineAll.length, 2, Math.max(0, max));
    if (count === 2 && max - 2 < Math.min(ranked.length, 1)) count = 1;
    const mine = mineAll.slice(0, count);
    const out = ranked.slice(0, Math.max(0, max - mine.length));
    for (const m of mine) out.push(byline(m));
    return done(out);
  };
  if (cls === "soft") {
    // P4: a soft story about the force itself ("पुलिस कमिश्नरेट में दीपोत्सव") still tags that force
    if (forceNamed) addDistrictPolice(true);
    return withBylines(dedupe([...picks.map(({ inHeadline: _drop, ...p }) => p), ...deskPicks]));
  }

  if (cls === "incident") {
    // ── incident: the district police, alone ────────────────────────────────
    if (!story.rajasthan) return onlyReporter();
    // An incident in the district tags its police whether or not the copy names them as the actor —
    // "बेकाबू कार ने मारी टक्कर" names no police and the desk tagged @KotaPolice every time. The one
    // exception is the guard that predates this patch: when the only officer the copy names as acting
    // belongs to ANOTHER district, ours are not the force in the story.
    const acting = agentsActing(all, story.elsewhere);
    const electionStory = electionRow(`${head}
${story.points[0] ?? ""}`);
    if (electionStory) {
      // Offered, never tagged: the force (or both forces) and the collector
      const c = policeChoice();
      for (const h of c ? (c.handle ? [c.handle] : c.offer) : []) suggested.push({ handle: h, reason: "police", detail: "a district-level election story: the district police offered" });
      if (local?.collector[0]) suggested.push({ handle: local.collector[0], reason: "collector", detail: "a district-level election story: the collector offered" });
      policeOffered = true;
    } else if (!(acting.elsewhere.has("police") && !acting.ours.has("police"))) addDistrictPolice(true);
    if (policeHqActs(head.replace(OTHER_DGP, " "))) add(rules.state.police, "state_police", true);
    // A police subject in subject-handles.json that is acting (another force, a railway police unit)
    namedSubjects(head, true);
    if (!picks.length && !policeOffered) namedSubjects(body, false);
  } else if (cls === "administration") {
    // ── administration: the collector, alone ────────────────────────────────
    if (!story.rajasthan) return onlyReporter();
    // The collector is tagged whether or not the copy names them as the actor, for the same reason the
    // police are on an incident: 101 of 117 collector tags were the only handle on the post, and the
    // copy often names only the office ("जिला प्रशासन अलर्ट").
    const acting = agentsActing(all, story.elsewhere);
    if (!(acting.elsewhere.has("collector") && !acting.ours.has("collector"))) {
      add(local?.collector, "collector", acting.ours.has("collector"));
    }
    namedSubjects(head, true);
  } else if (cls === "political") {
    // ── political: leaders, then the party, then the reporter ───────────────
    // The CM is a subject when the headline names him; he is also the most-tagged handle in the windows.
    if (CM_SUBJECT.test(head)) add(rules.state.cm, "cm", true);
    namedSubjects(head, true);
    const named = new Set(picks.map((p) => p.handle.toLowerCase()));
    // Only when the headline names a party or wing literally: there the body's institutions are adjacent to
    // the story, not its subject. Elsewhere ("CM का जैसलमेर दौरा ... BSF") the body's institution is tagged as before.
    const headNamesOrg = namesAnyParty(head, parties);
    if (subjects.count) {
      const acting = actingSubjects(body, subjects);
      for (const m of subjects.gazetteer.find(body).sort((a, b) => a.start - b.start)) {
        if (ONLY_ACTING.has(m.entry.data.kind) && !acting.has(m.entry.id)) continue;
        if (named.has(String(m.entry.data.handle).toLowerCase()) || subjectExcluded(m, all)) continue;
        // A leader the body names rides on political copy; an institution named only in the body of a story
        // whose headline names a party is offered instead — @UniRajOfficial took the first slot of the NSUI
        // story from one mention of "राजस्थान यूनिवर्सिटी" in point 5.
        if (m.entry.data.kind === "person" || !headNamesOrg) addSubject(m, false);
        else suggested.push({ handle: m.entry.data.handle, reason: "subject", title: m.entry.data.title });
      }
    }
    // The party its HEADLINE names goes on the post; one named only in the points, a wing named literally and the
    // headline's party on a clash story are offered; the target of an attack is neither (b6 fix brief P3, P4)
    const party = pickPartyHandles(head, body, parties, story.rajasthan);
    if (party.emit) picks.push({ handle: party.emit.handle, reason: "party", inHeadline: false, title: party.emit.name });
    for (const p of party.suggest) suggested.push({ handle: p.handle, reason: "party", title: p.name });
    // NOTE: no police and no collector TAGGED in this branch, on purpose. Across 1,002 posts no party tag
    // appeared beside a district police handle or a collector except twice, both desk slips.
    //
    // But party copy AT a police or administrative venue (a protest at the commissionerate, a gherao of the
    // collectorate) is different: of 41 such posts the desk tagged the party on 40 and ALSO the police on 27
    // (§3.2). Additive, and a suggestion — the desk is itself inconsistent here — never a reclassification.
    if (story.rajasthan && VENUE.test(all)) {
      const c = policeChoice();
      for (const police of c ? (c.handle ? [c.handle] : c.offer) : []) suggested.push({ handle: police, reason: "police" });
    }
    // P4: a story about the force itself that names no party ("जोधपुर पुलिस कमिश्नरेट में कांस्टेबल प्रमोशन…") tags it
    if (forceNamed && !namesAnyParty(all, parties)) addDistrictPolice(true);
  } else if (cls === "government" || cls === "other") {
    // ── government and other: whatever the copy names, else nobody ──────────
    //
    // One branch, because the difference between "a department story" and "an unclassified story" is not
    // a difference in who gets tagged: both tag the institutions the copy actually names, and both carry
    // our reporter. What separates them from the classes above is that nothing is assumed from the
    // district — an institution is tagged here only when the copy names it, and acting where its own
    // rule says so.
    if (!story.rajasthan) return onlyReporter();
    namedSubjects(head, true);
    if (!picks.length) namedSubjects(body, false);
    const headActs = agentsActing(head, story.elsewhere).ours;
    const bodyActs = agentsActing(body, story.elsewhere).ours;
    // The police acting on a non-incident story: "पुलिस ने निकाली तिरंगा यात्रा"
    if (headActs.has("police") || bodyActs.has("police") || forceNamed) addDistrictPolice(headActs.has("police") || forceNamed);
    if (headActs.has("collector") || bodyActs.has("collector")) add(local?.collector, "collector", headActs.has("collector"));
    // Police headquarters is a state institution: "DGP ने ली अधिकारियों की बैठक" tagged @PoliceRajasthan
    if (policeHqActs(head.replace(OTHER_DGP, " "))) add(rules.state.police, "state_police", true);
    // @RajGovOfficial only where the state government is the one deciding
    if (GOVT.test(head)) add(rules.state.government, "government", true);
    else if (GOVT.test(body)) add(rules.state.government, "government", false);
  } else {
    // A class added to storyclass.ts with no branch here must not fall into the one above and start
    // tagging police and the state government; the compiler stops that from compiling at all.
    const unhandled: never = cls;
    void unhandled;
    return done([]);
  }

  // Headline picks first (stable), then the desk's; one entry per handle
  const ranked = dedupe([
    ...[...picks.filter((p) => p.inHeadline), ...picks.filter((p) => !p.inHeadline)].map(({ inHeadline: _drop, ...p }) => p),
    ...deskPicks,
  ]);

  // The reporter takes the last slot, on the classes the desk puts it on — and on any court story (Logic Update v4
  // B2, as the handle fixes P1/P2 narrowed it: a court word in the headline or the first two lines, and no crime word
  // in the story; the court story is not a class and blocks nothing). A court story carries a roster reporter 56% of the
  // time, like political copy, not 17% like crime; @vyaskamalkant is the only handle on 29 of his 43 posts. Only
  // WHEN the reporter is allowed changes: who it is still comes from the file name alone, and the class (so the
  // police or the collector on an incident or administration story) is untouched.
  return withBylines(ranked);
}

/** The handles only. `pickHandlesExplained` additionally returns the class, the reason and any warnings. */
export function pickHandles(story: HandlePickInput, rules: HandleRules, opts: PickOptions = {}): HandlePick[] {
  return pickHandlesExplained(story, rules, opts).handles;
}
