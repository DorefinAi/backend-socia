// X Videos worker settings (apps/xvideos/.env). Its own process: nothing here is read by the X post desk's worker.

export const XV_ROLES = ["watch", "probe", "read", "headline", "rename", "learn"] as const;
export type XvRole = (typeof XV_ROLES)[number];

export interface XvWorkerConfig {
  /**
   * XVIDEOS_SPEECH=on: after the probe, each clip goes to the media service for speech, cuts and stills (the read
   * role). Off by default: a clip is ready on the desk once probed (length, size, poster).
   */
  speech: boolean;
  /**
   * XVIDEOS_HEADLINE (on by default; off to stop): a clip whose file name holds no heading gets one from its screen
   * read (the headline role: the media service and Ollama)
   */
  headline: boolean;
  /**
   * XVIDEOS_RENAME=on: after Copy & Mark Posted the video's file on the share is renamed X_Done_<caption> (the rename
   * role; the API reads the same setting to queue it). Off by default: otherwise the share is only read.
   */
  rename: boolean;
  databaseUrl: string;
  /** XVIDEOS_LIVE_DB=yes: may run on the live database "socia" (only once X Videos is moved over) */
  allowLiveDb: boolean;
  orgId: string;
  roles: XvRole[];
  /** The video share root, only read unless `rename` is on: \\10.1.1.20\fin_data\EXPORT FOR YOUTUBE */
  shareRoot: string;
  /** Local folder for posters, frames and evidence files (never the share) */
  cacheDir: string;
  /** The media service (apps/xvideos/media) and the key it requires; used by the read and headline roles */
  mediaUrl: string;
  mediaKey: string;
  /** Ollama and the model that writes the headline */
  ollamaUrl: string;
  headlineModel: string;
  /** Today's day folder is walked this often */
  scanSeconds: number;
  /** Every day folder of the month is walked this often */
  monthScanSeconds: number;
  ffprobe: string;
  ffmpeg: string;
  /** Python 3 for the learn role's directory build (build.py needs only the standard library) */
  python: string;
}

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set (X Videos worker, apps/xvideos/.env)`);
  return v;
}

function num(name: string, fallback: number, min: number): number {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new Error(`${name} must be a number of at least ${min} (got "${v}")`);
  return n;
}

export function loadXvConfig(): XvWorkerConfig {
  const speech = process.env.XVIDEOS_SPEECH === "on";
  const headline = (process.env.XVIDEOS_HEADLINE ?? "on") !== "off";
  const rename = process.env.XVIDEOS_RENAME === "on";
  const fallback = ["watch", "probe", ...(speech ? ["read"] : []), ...(headline ? ["headline"] : []), ...(rename ? ["rename"] : []), "learn"].join(",");
  const roles = (process.env.XVIDEOS_ROLES ?? fallback).split(",").map((r) => r.trim()).filter(Boolean);
  const bad = roles.filter((r) => !XV_ROLES.includes(r as XvRole));
  if (bad.length || !roles.length) throw new Error(`XVIDEOS_ROLES must list some of: ${XV_ROLES.join(", ")} (got "${roles.join(",")}")`);
  if (roles.includes("read") && !speech) throw new Error("The read role (speech) needs XVIDEOS_SPEECH=on");
  if (roles.includes("headline") && !headline) throw new Error("The headline role needs XVIDEOS_HEADLINE on (it is off)");
  if (roles.includes("rename") && !rename) throw new Error("The rename role writes to the share: it needs XVIDEOS_RENAME=on");
  const databaseUrl = need("DATABASE_URL");
  return {
    // The database's real name is checked on the server at start (main.ts), not read from the URL
    allowLiveDb: process.env.XVIDEOS_LIVE_DB === "yes",
    speech,
    headline,
    rename,
    databaseUrl,
    orgId: need("ORG_ID"),
    roles: roles as XvRole[],
    shareRoot: need("XVIDEOS_SHARE"),
    cacheDir: need("XVIDEOS_CACHE"),
    mediaUrl: (process.env.XVIDEOS_MEDIA_URL ?? "http://127.0.0.1:8300").replace(/\/+$/, ""),
    mediaKey: roles.includes("read") || roles.includes("headline") ? need("XVIDEOS_MEDIA_KEY") : "",
    ollamaUrl: (process.env.XVIDEOS_OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, ""),
    headlineModel: process.env.XVIDEOS_HEADLINE_MODEL?.trim() || "qwen3-xv",
    scanSeconds: num("XVIDEOS_SCAN_SECONDS", 30, 5),
    monthScanSeconds: num("XVIDEOS_MONTH_SCAN_SECONDS", 600, 30),
    ffprobe: process.env.XVIDEOS_FFPROBE ?? "ffprobe",
    ffmpeg: process.env.XVIDEOS_FFMPEG ?? "ffmpeg",
    python: process.env.XVIDEOS_PYTHON?.trim() || "python",
  };
}
