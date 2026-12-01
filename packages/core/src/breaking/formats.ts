// The parts of a breaking file's format the desk can change in a settings file (owner, 1 Dec 2026: "new tags get
// accommodated, we don't have to adjust our backend every time"): the file-name words that are tags, the tags the desk
// never shows, and the lines taken off a story as desk notes. The worker reads them from apps/worker/config/
// breaking-formats.json and reads the file again when it changes, so a new tag or desk note needs no code and no restart.
// The built-in rules (filename.ts, parse.ts) still apply; this file only adds to them.

export interface BreakingFormats {
  /** File-name words that are tags (never a reporter's name), on top of filename.ts's built-in list. Upper case */
  tagWords: ReadonlySet<string>;
  /** Tags the desk never shows (FLASH, BLAST). Upper case */
  hiddenTags: ReadonlySet<string>;
  /** Lines taken off a story as desk notes, never posted (on top of parse.ts's built-in desk-note rules) */
  skipLines: readonly RegExp[];
}

/** Owner, 1 Dec 2026: "Ignore FLASH and BLAST" (FASH is how FLASH is typed in some names) */
export const DEFAULT_HIDDEN_TAGS: readonly string[] = ["FLASH", "FASH", "BLAST"];

export const DEFAULT_FORMATS: BreakingFormats = { tagWords: new Set(), hiddenTags: new Set(DEFAULT_HIDDEN_TAGS), skipLines: [] };

const TAG_WORD = /^[A-Z][A-Z0-9]{1,15}$/;
/** A desk note is short: a pattern may never take off a line longer than this, whatever it matches */
export const SKIP_LINE_MAX_WORDS = 12;
/** ...nor one longer than this many characters (a long line is never a note, and a slow pattern never sees one) */
export const SKIP_LINE_MAX_CHARS = 120;

/**
 * The settings file, checked. A bad entry is reported through `problem` and left out alone; the rest loads.
 * A skip-line pattern must match its own `example` and must not match an empty line, so a typo cannot take every
 * line of every story off.
 */
export function parseBreakingFormats(json: unknown, problem: (msg: string) => void = () => undefined, reserved: Iterable<string> = []): BreakingFormats {
  // Words the file name already reads (desk codes, flags, district codes): never made a tag (review, 1 Dec 2026)
  const taken = new Set([...reserved].map((w) => w.toUpperCase()));
  const root = (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
  const tags = (root.tags && typeof root.tags === "object" ? root.tags : {}) as Record<string, unknown>;
  const words = (key: string): Set<string> => {
    const out = new Set<string>();
    const list = tags[key];
    if (list === undefined) return out;
    if (!Array.isArray(list)) {
      problem(`tags.${key} must be a list of words`);
      return out;
    }
    for (const w of list) {
      const word = typeof w === "string" ? w.trim().toUpperCase() : "";
      if (key === "add" && taken.has(word)) problem(`tags.add: "${word}" already means something in a file name (a desk, flag or district code); left out`);
      else if (TAG_WORD.test(word)) out.add(word);
      else problem(`tags.${key}: "${String(w)}" is not a file-name word (letters and digits, starting with a letter, 2 to 16 long)`);
    }
    return out;
  };
  const tagWords = words("add");
  const hiddenTags = tags.hide === undefined ? new Set(DEFAULT_HIDDEN_TAGS) : words("hide");

  const skipLines: RegExp[] = [];
  const list = root.skipLines;
  if (list !== undefined && !Array.isArray(list)) problem("skipLines must be a list");
  for (const [i, e] of (Array.isArray(list) ? list : []).entries()) {
    const entry = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const { pattern, example } = entry;
    if (typeof pattern !== "string" || !pattern.trim()) {
      problem(`skipLines[${i}]: no pattern`);
      continue;
    }
    let re: RegExp;
    try {
      // The whole line, always: "ONLY" alone must never take off every line that contains the word (review, 1 Dec 2026)
      re = new RegExp(`^(?:${pattern})$`, "iu");
    } catch (err) {
      problem(`skipLines[${i}]: the pattern does not compile (${(err as Error).message})`);
      continue;
    }
    if (re.test("") || re.test(" ")) {
      problem(`skipLines[${i}]: the pattern matches an empty line`);
      continue;
    }
    if (typeof example !== "string" || !re.test(example)) {
      problem(`skipLines[${i}]: the pattern must match its own "example" line`);
      continue;
    }
    skipLines.push(re);
  }
  return { tagWords, hiddenTags, skipLines };
}

/** Whether a settings-file pattern takes `line` off as a desk note */
export function isSkipLine(line: string, formats: BreakingFormats): boolean {
  const l = line.trim();
  if (!formats.skipLines.length || l.length > SKIP_LINE_MAX_CHARS || l.split(/\s+/).filter(Boolean).length > SKIP_LINE_MAX_WORDS) return false;
  return formats.skipLines.some((re) => re.test(l));
}
