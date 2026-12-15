// One call to the website: POST the story with the API key. What happens next is decided here, from the answer:
//   retry    network errors, 408, 429 and 5xx: a few tries on a short schedule
//   blocked  a redirect, 401, 403, 404: our key or the endpoint is wrong, not the story. Held and tried again until it is
//            fixed or the story is too old (this covers the gap while a key is being rotated)
//   never    every other refusal (400, 413, ...): the same request would fail again

import type { WebsiteStory } from "./mapping.js";

export interface WebsiteConfig {
  url: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export type SendResult =
  | { ok: true; created: boolean; id: string; url: string | null }
  | { ok: false; kind: "retry" | "blocked" | "never"; status: number | null; code: string; message: string };

/** Largest answer we read, in bytes. The website's answers are a few hundred; the rest is never downloaded. */
export const MAX_RESPONSE_BYTES = 65_536;
const BLOCKED_STATUSES = new Set([401, 403, 404]);

const MAX_LINK_CHARS = 2_000;

/** Removes a database address (it carries a password) from a message before it is logged */
export function hideConnectionStrings(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database address]");
}

/** Text from outside, made safe for a log line or the record: no key, no control characters, short */
export function safeText(text: string, apiKey: string, max = 200): string {
  let hidden = text;
  // Also as PHP writes it inside JSON, with "\/" for "/"
  if (apiKey.length > 3) for (const form of [apiKey, apiKey.replaceAll("/", "\\/")]) hidden = hidden.split(form).join("[key]");
  return hidden.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, max);
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_RESPONSE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value.subarray(0, MAX_RESPONSE_BYTES - size));
    size += value.length;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString("utf8");
}

export async function sendStory(config: WebsiteConfig, story: WebsiteStory): Promise<SendResult> {
  const doFetch = config.fetchImpl ?? fetch;
  const clean = (text: string) => safeText(text, config.apiKey);
  let status: number;
  let text: string;
  try {
    const res = await doFetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "X-Api-Key": config.apiKey },
      body: JSON.stringify(story),
      // Covers the answer's body too, not only its headers
      signal: AbortSignal.timeout(config.timeoutMs),
      // A redirect would carry the X-Api-Key header to another host. It is never followed: we get the 3xx itself.
      redirect: "manual",
    });
    status = res.status;
    text = await readCapped(res);
  } catch (err) {
    return { ok: false, kind: "retry", status: null, code: "network", message: clean(err instanceof Error ? err.message : String(err)) };
  }

  let parsed: { id?: unknown; url?: unknown; error?: { code?: unknown; message?: unknown } } = {};
  try {
    const json: unknown = JSON.parse(text);
    if (json && typeof json === "object") parsed = json;
  } catch {
    // Not JSON (for example an HTML error page): handled by the status below
  }

  if (status === 201 || status === 200) {
    const id = typeof parsed.id === "number" ? String(parsed.id) : parsed.id;
    if (typeof id !== "string" || !id) {
      return { ok: false, kind: "retry", status, code: "bad_response", message: "success without an id" };
    }
    return { ok: true, created: status === 201, id: safeText(id, config.apiKey, MAX_LINK_CHARS), url: typeof parsed.url === "string" ? safeText(parsed.url, config.apiKey, MAX_LINK_CHARS) : null };
  }

  const code = typeof parsed.error?.code === "string" ? clean(parsed.error.code) : `http_${status}`;
  const message = clean(typeof parsed.error?.message === "string" ? parsed.error.message : text);
  const kind = status === 408 || status === 429 || status >= 500 ? "retry" : BLOCKED_STATUSES.has(status) || (status >= 300 && status < 400) ? "blocked" : "never";
  return { ok: false, kind, status, code, message };
}

/** Wait before the next try: 5 s, 30 s, 2 min, 10 min, then give up (the caller marks the story failed) */
export const RETRY_WAITS_MS = [5_000, 30_000, 120_000, 600_000];

/** Wait while blocked (wrong key or address). It does not use up the story's tries. */
export const BLOCKED_WAIT_MS = 600_000;
