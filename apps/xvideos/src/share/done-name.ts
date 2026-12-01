// X Videos: the name a posted video gets on the share, X_Done_<line 1 of the caption> (owner, 1 Dec 2026). Pure.
//
// Windows takes no \ / : * ? " < > | in a name: a bar is written as two spaces, as the desk types it (so the name reads
// back as the same heading, rules xvHeading), the others as a space. The whole path stays inside what Windows and
// editing programs open, so a long caption is cut at a word.

/** The longest full path to give a file: Windows' old limit is 260 with its ending zero, which editing programs still have */
export const XV_MAX_PATH = 259;
const MAX_NAME = 255;
/** Room kept for " (99)", should the name be taken */
const NUMBER_ROOM = 5;
export const XV_DONE_PREFIX = "X_Done_";

// eslint-disable-next-line no-control-regex
const BANNED = /[\\/:*?"<>\u0000-\u001f]+/g;

const trimEnd = (s: string) => s.replace(/[.\s]+$/, "");

/** `caption` cut to `room` characters, at a word when it has one, never through a character */
function cut(caption: string, room: number): string {
  if (caption.length <= room) return caption;
  const head = caption.slice(0, room + 1);
  const at = head.lastIndexOf(" ");
  if (at > 0) return trimEnd(head.slice(0, at));
  let out = "";
  for (const ch of caption) {
    if (out.length + ch.length > room) break;
    out += ch;
  }
  return trimEnd(out);
}

/**
 * The new name of a video in `folderPath` (its full path) posted with `caption`, keeping `ext` (".mp4"); null when the
 * caption leaves nothing to name it by, or the folder's path leaves no room
 */
export function xvDoneName(caption: string, ext: string, folderPath: string): string | null {
  const body = caption
    .split("|")
    .map((part) => part.replace(BANNED, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("  ");
  const room = Math.min(MAX_NAME, XV_MAX_PATH - folderPath.length - 1) - XV_DONE_PREFIX.length - ext.length - NUMBER_ROOM;
  if (room < 1) return null;
  const kept = trimEnd(cut(trimEnd(body), room)).replace(/^[.\s]+/, "");
  return kept ? `${XV_DONE_PREFIX}${kept}${ext}` : null;
}
