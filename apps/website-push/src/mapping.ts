// Turns a Copy & Mark Posted story into the JSON the website expects. Pure: no database, no network.
// The posted text (packages/core/src/breaking/compose.ts) is:
//
//   #Jodhpur #रावतभाटा: <headline>
//
//   <body>
//
//   #RajasthanWithFirstIndia #RajasthanPolice @CP_Jodhpur
//
// The website gets plain words: the opening "#a #b:" run is cut from the headline, any other "#" is taken off
// its word, the closing tag line is dropped, and every hashtag of the post is listed in `tags`.

/** A card image as it was uploaded: its public link and what the bytes really are */
export interface PushImage {
  url: string;
  extension: "jpg" | "png";
  contentType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

export interface PushInput {
  /** published_posts.draft_id: our stable id for the story */
  draftId: string;
  /** The posted text exactly as copied (body + hashtags + mentions) */
  postText: string;
  /** stories.body: the full story, line by line, as the card prints it. The posted text only carries a cut of it. */
  storyBody?: string | null;
  /** published_posts.published_at */
  postedAt: Date;
  /** Hindi town, else district */
  location: string | null;
  /** users.name of the operator who posted it */
  postedBy: string | null;
  /** null when the story goes out without an image */
  image: PushImage | null;
}

export interface WebsiteStory {
  external_id: string;
  headline: string;
  body: string;
  language: "hi";
  location: string | null;
  tags: string[];
  posted_at: string;
  posted_by: string | null;
  source: "breaking-desk";
  image: { filename: string; content_type: PushImage["contentType"]; width: number; height: number; url: string } | null;
}

/** A hashtag: Hindi or Latin letters, digits, "_", and the hyphen of a district such as #Kotputli-Behror */
const TAG = String.raw`#[\p{L}\p{M}\p{N}_]+(?:-[\p{L}\p{M}\p{N}_]+)*`;
/** "#Jodhpur #रावतभाटा: " at the start of the headline (sometimes two such runs: "#Jaipur: #BJP: ") */
const LEAD_RUN = new RegExp(String.raw`^(?:(?:${TAG}\s*)+[:：]\s*)+`, "u");
/** The closing line: nothing on it but hashtags and mentions. A sentence that merely starts with "#" is kept. */
const TAG_LINE = /^\s*[#@]\S+(?:\s+[#@]\S+)*\s*$/u;

const plain = (text: string) => text.replace(/#(?=[\p{L}\p{M}\p{N}_])/gu, "");

/** Every hashtag in the post, without "#", each once */
export function hashtagsOf(postText: string): string[] {
  return [...new Set([...postText.matchAll(new RegExp(TAG, "gu"))].map((m) => m[0].slice(1)))];
}

/** Splits the posted text into headline (first line) and body (the rest), both as plain words */
export function splitPostText(postText: string): { headline: string; body: string } {
  const lines = postText.replace(/\r\n/g, "\n").trim().split("\n");
  while (lines.length > 1 && (lines[lines.length - 1]!.trim() === "" || TAG_LINE.test(lines[lines.length - 1]!))) lines.pop();
  const [first = "", ...rest] = lines;
  const line = first.trim();
  // A headline that is only the opening run keeps its words rather than going out empty
  const headline = plain(line.replace(LEAD_RUN, "")).trim() || plain(line).trim();
  return { headline, body: plain(rest.join("\n")).trim() };
}

/** The story's lines run together the way the card prints them: "line one, line two, line three" */
export function cardBody(storyBody: string | null | undefined): string {
  return (storyBody ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => plain(l).trim())
    .filter(Boolean)
    .join(", ");
}

/** The headline as the card prints it: "Tonk: <headline>", the last place of the opening run in front of the words */
export function cardHeadline(postText: string): string {
  const first = (postText.replace(/\r\n/g, "\n").trim().split("\n")[0] ?? "").trim();
  const run = LEAD_RUN.exec(first);
  if (!run) return plain(first).trim();
  const place = [...run[0].matchAll(new RegExp(TAG, "gu"))].map((m) => m[0].slice(1)).at(-1);
  const rest = plain(first.slice(run[0].length)).trim();
  if (!place || !rest) return plain(first).trim();
  // "#रावतभाटा: रावतभाटा की सियासत": the card shows the place once
  return rest.startsWith(place) ? rest : `${place}: ${rest}`;
}

export function toWebsiteStory(input: PushInput): WebsiteStory {
  const split = splitPostText(input.postText);
  // The text the card prints: its headline, and the whole story. Without the story's lines, the posted text's own split.
  const full = cardBody(input.storyBody);
  const headline = full ? cardHeadline(input.postText) || split.headline : split.headline;
  const body = full || split.body;
  const image = input.image;
  return {
    external_id: input.draftId,
    headline,
    // The website wants a body on every story: a headline-only post sends its one line as the body too
    body: body || headline,
    language: "hi",
    location: input.location,
    tags: hashtagsOf(input.postText),
    posted_at: formatIst(input.postedAt),
    posted_by: input.postedBy,
    source: "breaking-desk",
    image: image
      ? { filename: `${input.draftId}.${image.extension}`, content_type: image.contentType, width: image.width, height: image.height, url: image.url }
      : null,
  };
}

/** ISO 8601 with the India offset, e.g. 2026-11-30T10:42:15+05:30 */
export function formatIst(date: Date): string {
  const ist = new Date(date.getTime() + 330 * 60 * 1000);
  const iso = ist.toISOString().slice(0, 19);
  return `${iso}+05:30`;
}
