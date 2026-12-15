// Reads and checks every setting once, at start. A bad setting stops the service before it sends anything.
// Secrets (WEBSITE_API_KEY, R2_SECRET_ACCESS_KEY, S3_SECRET_ACCESS_KEY, DATABASE_URL) come only from the
// environment. They are never written to a file in this folder, never logged, and never returned by this module
// except inside the config object the caller keeps in memory. See SECURITY.md.

import { isAbsolute } from "node:path";

/** The only host we will ever send a story to. Exact match: no subdomains, no other hosts. */
export const ALLOWED_WEBSITE_HOSTS = ["api.firstindianews.com"] as const;

/** The only path a story is posted to */
export const WEBSITE_PATH = "/breaking-news.php";

/** Stories are held this long so an operator can press Undo (COPY_UNDO_SECONDS in @socia/core). Never shorter. */
export const MIN_SEND_DELAY_SECONDS = 310;

/** A key shorter than this is not a real key */
export const MIN_API_KEY_LENGTH = 20;

/** Prefixes that mark a placeholder or a test key. They must never reach the live website. */
const PLACEHOLDER_KEY_PREFIXES = ["dummy", "test-", "changeme", "change_me", "xxxx", "your-"];

export interface WebsiteSettings {
  url: string;
  apiKey: string;
  timeoutMs: number;
}

export interface R2Settings {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
}

/** Where the desk's card images are read from: a local folder in development, S3-compatible storage otherwise */
export type CardStorageSettings =
  | { kind: "local"; dir: string }
  | { kind: "s3"; endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string };

export interface PushConfig {
  enabled: boolean;
  databaseUrl: string;
  website: WebsiteSettings;
  r2: R2Settings;
  cardStorage: CardStorageSettings;
  sendDelaySeconds: number;
  /** A story older than this is never sent (after a pause or an outage it is no longer breaking news) */
  maxAgeSeconds: number;
  /** Only this organisation's posts are sent */
  orgId: string;
  pollSeconds: number;
  batchSize: number;
  /** How long a claimed story is locked for one send attempt; a crash lets another try after this */
  leaseSeconds: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is not set`);
  return value;
}

function optionalInt(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

/** Only https, and only a host we have agreed with the website */
export function checkWebsiteUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("WEBSITE_API_URL is not a valid URL");
  }
  if (url.protocol !== "https:") throw new ConfigError("WEBSITE_API_URL must use https");
  if (url.username || url.password) throw new ConfigError("WEBSITE_API_URL must not contain a username or password");
  if (!(ALLOWED_WEBSITE_HOSTS as readonly string[]).includes(url.hostname)) {
    throw new ConfigError(`WEBSITE_API_URL host ${url.hostname} is not on the allowed list`);
  }
  if (url.port || url.pathname !== WEBSITE_PATH || url.search || url.hash) {
    throw new ConfigError(`WEBSITE_API_URL must be https://${url.hostname}${WEBSITE_PATH}`);
  }
  return url.toString();
}

/** A real key: long enough, and not a placeholder or a dummy test value */
export function checkApiKey(key: string): string {
  // A space or line break makes the HTTP library print the whole header in its error, key included
  if (!/^[\x21-\x7e]+$/.test(key)) throw new ConfigError("WEBSITE_API_KEY has a space, line break or unusual character in it");
  if (key.length < MIN_API_KEY_LENGTH) throw new ConfigError(`WEBSITE_API_KEY is too short to be a real key`);
  const lower = key.toLowerCase();
  if (PLACEHOLDER_KEY_PREFIXES.some((p) => lower.startsWith(p))) {
    throw new ConfigError("WEBSITE_API_KEY looks like a placeholder or dummy key; set the real key from the website team");
  }
  return key;
}

function httpsUrl(raw: string, name: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`${name} must use https`);
  if (url.username || url.password || url.search || url.hash) throw new ConfigError(`${name} must be a plain address, without a password or query`);
  return raw.replace(/\/+$/, "");
}

/** Builds the config from the environment. Throws ConfigError with a plain message when something is wrong. */
export function loadConfig(env: Env): PushConfig {
  const enabled = env.WEBSITE_PUSH_ENABLED?.trim() === "true";

  const sendDelaySeconds = optionalInt(env, "SEND_DELAY_SECONDS", 315, MIN_SEND_DELAY_SECONDS, 3600);

  // At least 15 minutes past the delay, so the retries have room
  const maxAgeSeconds = optionalInt(env, "MAX_STORY_AGE_SECONDS", 7200, sendDelaySeconds + 900, 86_400);
  const orgId = enabled ? required(env, "WEBSITE_PUSH_ORG_ID") : (env.WEBSITE_PUSH_ORG_ID?.trim() ?? "");
  if (enabled && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
    throw new ConfigError("WEBSITE_PUSH_ORG_ID must be the organisation's id (a UUID)");
  }

  // When off, nothing is read or sent, so the storage values are not required yet
  const need = (name: string) => (enabled ? required(env, name) : (env[name]?.trim() ?? ""));
  const storage: CardStorageSettings = env.STORAGE_DIR?.trim()
    ? { kind: "local", dir: env.STORAGE_DIR.trim() }
    : {
        kind: "s3",
        endpoint: need("S3_ENDPOINT"),
        bucket: need("S3_BUCKET"),
        accessKeyId: need("S3_ACCESS_KEY_ID"),
        secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
      };

  if (enabled && storage.kind === "local" && !isAbsolute(storage.dir)) {
    throw new ConfigError("STORAGE_DIR must be a full path: a relative one points somewhere else from this folder");
  }
  if (storage.kind === "s3" && storage.endpoint && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(storage.endpoint)) {
    throw new ConfigError("S3_ENDPOINT must use https");
  }
  const accountId = enabled ? required(env, "R2_ACCOUNT_ID") : (env.R2_ACCOUNT_ID ?? "");
  if (enabled && !/^[0-9a-f]{32}$/i.test(accountId)) throw new ConfigError("R2_ACCOUNT_ID must be the 32-character Cloudflare account id");

  const config: PushConfig = {
    enabled,
    databaseUrl: enabled ? required(env, "DATABASE_URL") : (env.DATABASE_URL ?? ""),
    website: {
      url: checkWebsiteUrl(enabled ? required(env, "WEBSITE_API_URL") : (env.WEBSITE_API_URL ?? "https://api.firstindianews.com/breaking-news.php")),
      apiKey: enabled ? checkApiKey(required(env, "WEBSITE_API_KEY")) : (env.WEBSITE_API_KEY ?? ""),
      timeoutMs: optionalInt(env, "WEBSITE_TIMEOUT_MS", 15_000, 1000, 60_000),
    },
    r2: {
      accountId,
      bucket: env.R2_BUCKET?.trim() || "xpostweb",
      accessKeyId: enabled ? required(env, "R2_ACCESS_KEY_ID") : (env.R2_ACCESS_KEY_ID ?? ""),
      secretAccessKey: enabled ? required(env, "R2_SECRET_ACCESS_KEY") : (env.R2_SECRET_ACCESS_KEY ?? ""),
      publicBaseUrl: httpsUrl(env.R2_PUBLIC_BASE_URL?.trim() || "https://images.sociaai.in", "R2_PUBLIC_BASE_URL"),
    },
    cardStorage: storage,
    sendDelaySeconds,
    maxAgeSeconds,
    orgId,
    pollSeconds: optionalInt(env, "POLL_SECONDS", 5, 1, 300),
    batchSize: optionalInt(env, "BATCH_SIZE", 10, 1, 100),
    leaseSeconds: optionalInt(env, "LEASE_SECONDS", 180, 180, 3600),
  };
  return config;
}

/** What the startup log may say about the config: never a key, a secret or a database address */
export function describeConfig(config: PushConfig): Record<string, unknown> {
  return {
    enabled: config.enabled,
    websiteHost: new URL(config.website.url).hostname,
    websiteKey: config.website.apiKey ? "set" : "missing",
    r2Bucket: config.r2.bucket,
    publicBase: config.r2.publicBaseUrl,
    cardStorage: config.cardStorage.kind,
    sendDelaySeconds: config.sendDelaySeconds,
    maxAgeSeconds: config.maxAgeSeconds,
    orgId: config.orgId,
    pollSeconds: config.pollSeconds,
    batchSize: config.batchSize,
  };
}
