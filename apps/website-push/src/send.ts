// Sends one story: upload its card (if any), build the JSON, call the website, and say what happens next.
// Dependencies are passed in, so the same code runs in the worker and in the tests.

import { isMissingObject } from "@socia/providers";
import { sendStory, safeText, BLOCKED_WAIT_MS, RETRY_WAITS_MS, type WebsiteConfig } from "./client.js";
import { cleanImage } from "./image.js";
import type { CardUploader } from "./r2.js";
import { toWebsiteStory, type PushImage, type PushInput } from "./mapping.js";

export interface PendingStory extends Omit<PushInput, "image"> {
  /** Our storage key of the card that went out with the post (published_posts.card_key), or null */
  cardKey: string | null;
  /** How many sends were already tried */
  attempts: number;
  /** published_posts.corrected_at: set once the story has been corrected on the desk */
  correctedAt?: Date | null;
}

export interface SendDeps {
  website: WebsiteConfig;
  uploader: CardUploader;
  /** Reads the card bytes from our storage (storage.get) */
  readCard: (key: string) => Promise<Buffer>;
}

export type ImageState = "linked" | "none" | "missing";

export type Outcome =
  | { kind: "sent"; websiteId: string; websiteUrl: string | null; image: ImageState; imageError: string | null }
  | { kind: "retry"; waitMs: number; attempts: number; error: string }
  | { kind: "failed"; attempts: number; error: string };

export const CARD_READ_TIMEOUT_MS = 30_000;
/** A storage or R2 error holds the story while it has had at most this many tries (website tries count too) */
export const IMAGE_RETRIES = 2;

async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

type Card =
  | { state: "none"; image: null; error: null }
  | { state: "linked"; image: PushImage; error: null }
  | { state: "missing"; image: null; error: string; mayPass: boolean };

/** Reads, cleans and uploads the card. `mayPass` says a later try could succeed. */
export async function prepareCard(deps: SendDeps, story: PendingStory): Promise<Card> {
  if (!story.cardKey) return { state: "none", image: null, error: null };
  let read = false;
  try {
    const bytes = await withTimeout(deps.readCard(story.cardKey), CARD_READ_TIMEOUT_MS, "card read");
    read = true;
    const clean = cleanImage(bytes);
    if (!clean) return { state: "missing", image: null, error: "the card is not a readable JPEG or PNG", mayPass: false };
    // A corrected story gets a new image name: the old link is cached for 30 days
    const name = story.correctedAt ? `${story.draftId}-${story.correctedAt.getTime()}` : story.draftId;
    const url = await deps.uploader.upload(name, clean);
    const { extension, contentType, width, height } = clean;
    return { state: "linked", image: { url, extension, contentType, width, height }, error: null };
  } catch (err) {
    const message = safeText(err instanceof Error ? err.message : String(err), deps.website.apiKey);
    return { state: "missing", image: null, error: message, mayPass: read || !isMissingObject(err) };
  }
}

/** One send attempt, and what to do with the result. `attempts` counts this try too. */
export async function sendOnce(deps: SendDeps, story: PendingStory): Promise<Outcome> {
  const attempts = story.attempts + 1;
  const card = await prepareCard(deps, story);
  if (card.state === "missing" && card.mayPass && attempts <= IMAGE_RETRIES) {
    return { kind: "retry", attempts, waitMs: RETRY_WAITS_MS[attempts - 1]!, error: `image: ${card.error}` };
  }

  const result = await sendStory(deps.website, toWebsiteStory({ ...story, image: card.image }));
  if (result.ok) {
    return { kind: "sent", websiteId: result.id, websiteUrl: result.url, image: card.state, imageError: card.error };
  }
  const error = `${result.code}: ${result.message}`;
  if (result.kind === "never") return { kind: "failed", attempts, error };
  if (result.kind === "blocked") return { kind: "retry", attempts: story.attempts, waitMs: BLOCKED_WAIT_MS, error };
  return retryOrGiveUp(attempts, error);
}

/** The next step after a failure that may pass: wait on the schedule, or give up after the last wait */
export function retryOrGiveUp(attempts: number, error: string): Outcome {
  const waitMs = RETRY_WAITS_MS[attempts - 1];
  if (waitMs === undefined) return { kind: "failed", attempts, error: `gave up after ${attempts} tries: ${error}` };
  return { kind: "retry", attempts, waitMs, error };
}
