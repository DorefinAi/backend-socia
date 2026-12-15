// Start the website push. Run:  pnpm --filter @socia/website-push start   (reads .env in this folder)
// Off unless WEBSITE_PUSH_ENABLED=true. A setting that is wrong stops the start with a plain message.
// On SIGTERM or SIGINT the loop takes no new story and finishes the one in flight (see loop.ts).

import { statSync } from "node:fs";
import pino from "pino";
import pg from "pg";
import { S3Storage, LocalStorage, type Storage } from "@socia/providers";
import { ConfigError, describeConfig, loadConfig, type PushConfig } from "./config.js";
import { makeR2Uploader } from "./r2.js";
import { PgDeliveryStore } from "./store.js";
import { pushTick } from "./worker.js";
import { startLoop } from "./loop.js";
import { hideConnectionStrings } from "./client.js";
import type { SendDeps } from "./send.js";

function cardStorage(config: PushConfig): Storage {
  const s = config.cardStorage;
  if (s.kind === "local") {
    // Never created here: a wrong folder would send every story without its image
    if (!statSync(s.dir, { throwIfNoEntry: false })?.isDirectory()) throw new ConfigError("STORAGE_DIR is not an existing folder");
    return new LocalStorage(s.dir, "http://localhost/dev-files");
  }
  return new S3Storage({ endpoint: s.endpoint, bucket: s.bucket, accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey });
}

const reason = (err: unknown) => hideConnectionStrings(err instanceof Error ? err.message : String(err)).slice(0, 300);

async function main(): Promise<void> {
  const log = pino({ base: { service: "website-push" }, level: process.env.LOG_LEVEL ?? "info" });

  let config: PushConfig;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error({ reason: err.message }, "website-push not started: bad settings");
      process.exitCode = 1;
      return;
    }
    throw err;
  }
  if (!config.enabled) {
    log.info({ enabled: false }, "website-push is off (set WEBSITE_PUSH_ENABLED=true to run it)");
    return;
  }
  log.info(describeConfig(config), "website-push starting");

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2, statement_timeout: 30_000, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000, query_timeout: 35_000 });
  pool.on("error", (err) => log.error({ message: reason(err) }, "database connection lost; the pool reconnects"));
  const store = new PgDeliveryStore(pool, config.orgId);
  await store.ensureSchema();

  const storage = cardStorage(config);
  const send: SendDeps = {
    website: { url: config.website.url, apiKey: config.website.apiKey, timeoutMs: config.website.timeoutMs },
    uploader: makeR2Uploader(config.r2),
    // Reads the card from the desk's storage. A missing card goes out as text only (see buildStory).
    readCard: (key) => storage.get(key),
  };

  let stopping = false;
  const loop = startLoop({
    idleMs: config.pollSeconds * 1000,
    tick: async () => {
      const s = await pushTick({
        store,
        send,
        sendDelaySeconds: config.sendDelaySeconds,
        maxAgeSeconds: config.maxAgeSeconds,
        stopping: () => stopping,
        batchSize: config.batchSize,
        leaseSeconds: config.leaseSeconds,
        log,
      });
      return s.claimed > 0;
    },
    onError: (err, failures) => log.error({ err: reason(err), failures }, "push pass failed; waiting longer"),
  });

  const shutdown = async (signal: string) => {
    if (stopping) return; // a second Ctrl+C: already on the way out
    stopping = true;
    log.info({ signal }, "stopping: finishing the story in flight");
    await loop.stop();
    await pool.end();
    log.info({}, "website-push stopped");
    process.exit(0);
  };
  const stop = (signal: string) =>
    shutdown(signal).catch((err: unknown) => {
      log.error({ err: reason(err) }, "stop failed");
      process.exit(1);
    });
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

main().catch((err) => {
  // Never print the error object itself: a driver error can carry the connection string
  console.error(JSON.stringify({ level: "fatal", service: "website-push", message: reason(err) }));
  process.exitCode = 1;
});
