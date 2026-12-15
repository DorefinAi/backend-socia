// Start-up checks. Every value here is a dummy: the keys, the database address and the R2 secrets are made-up
// strings, never real credentials. A real key only ever lives in the environment of the running service.
import { describe, expect, it } from "vitest";
import { ConfigError, checkApiKey, checkWebsiteUrl, describeConfig, loadConfig } from "../src/config.js";

const DUMMY_KEY = "dummy-key-for-tests-only-0000";
const FIXTURE_KEY = "fixture-0123456789abcdefgh"; // shaped like a key, not a real one

const base = {
  WEBSITE_PUSH_ENABLED: "true",
  WEBSITE_PUSH_ORG_ID: "00000000-0000-4000-8000-000000000000",
  DATABASE_URL: "postgres://dummy_user:dummy_pass@localhost:5432/dummy_db",
  WEBSITE_API_URL: "https://api.firstindianews.com/breaking-news.php",
  WEBSITE_API_KEY: FIXTURE_KEY,
  R2_ACCOUNT_ID: "00000000000000000000000000000000",
  R2_BUCKET: "xpostweb",
  R2_ACCESS_KEY_ID: "dummy-access-id",
  R2_SECRET_ACCESS_KEY: "dummy-secret-value",
  R2_PUBLIC_BASE_URL: "https://images.sociaai.in",
  STORAGE_DIR: "C:/dummy/cards",
};

describe("website address", () => {
  it("accepts the agreed https endpoint", () => {
    expect(checkWebsiteUrl("https://api.firstindianews.com/breaking-news.php")).toContain("api.firstindianews.com");
  });

  it("refuses plain http", () => {
    expect(() => checkWebsiteUrl("http://api.firstindianews.com/breaking-news.php")).toThrow(/https/);
  });

  it("refuses any other host, including a look-alike subdomain", () => {
    expect(() => checkWebsiteUrl("https://evil.example.com/breaking-news.php")).toThrow(/not on the allowed list/);
    expect(() => checkWebsiteUrl("https://api.firstindianews.com.evil.example/x")).toThrow(/not on the allowed list/);
    expect(() => checkWebsiteUrl("https://staging.firstindianews.com/x")).toThrow(/not on the allowed list/);
  });

  it("refuses another port, path or query", () => {
    for (const url of ["https://api.firstindianews.com:8443/breaking-news.php", "https://api.firstindianews.com/other.php", "https://api.firstindianews.com/breaking-news.php?a=1"]) {
      expect(() => checkWebsiteUrl(url)).toThrow(/must be https/);
    }
  });

  it("refuses credentials inside the address", () => {
    expect(() => checkWebsiteUrl("https://user:dummy@api.firstindianews.com/x")).toThrow(/username or password/);
  });
});

describe("website key", () => {
  it("refuses a dummy key, so one never reaches the live website", () => {
    expect(() => checkApiKey(DUMMY_KEY)).toThrow(/placeholder or dummy/);
    expect(() => checkApiKey("CHANGE_ME_please_replace_this")).toThrow(/placeholder or dummy/);
  });

  it("refuses a key with a line break or space, without printing it", () => {
    const bad = "fixture-0123456789\nabcdefgh";
    expect(() => checkApiKey(bad)).toThrow(/line break/);
    expect(() => checkApiKey(bad)).not.toThrow(/fixture/);
  });

  it("refuses a short key", () => {
    expect(() => checkApiKey("short")).toThrow(/too short/);
  });

  it("accepts a key of real shape", () => {
    expect(checkApiKey(FIXTURE_KEY)).toBe(FIXTURE_KEY);
  });
});

describe("loadConfig", () => {
  it("is off unless WEBSITE_PUSH_ENABLED is exactly true", () => {
    expect(loadConfig({ ...base, WEBSITE_PUSH_ENABLED: "false" }).enabled).toBe(false);
    expect(loadConfig({ ...base, WEBSITE_PUSH_ENABLED: "yes" }).enabled).toBe(false);
    expect(loadConfig({ ...base }).enabled).toBe(true);
  });

  it("loads when off even with no storage or key set, and refuses missing storage when on", () => {
    const off = { WEBSITE_PUSH_ENABLED: "false" };
    expect(loadConfig(off).enabled).toBe(false);
    const on = { ...base, STORAGE_DIR: undefined };
    expect(() => loadConfig(on)).toThrow("S3_ENDPOINT is not set");
  });

  it("is not turned on by TRUE", () => {
    expect(loadConfig({ ...base, WEBSITE_PUSH_ENABLED: "TRUE" }).enabled).toBe(false);
  });

  it("needs the organisation, and gives stories two hours before they are too old", () => {
    expect(() => loadConfig({ ...base, WEBSITE_PUSH_ORG_ID: "" })).toThrow("WEBSITE_PUSH_ORG_ID is not set");
    expect(loadConfig({ ...base }).maxAgeSeconds).toBe(7200);
    expect(() => loadConfig({ ...base, MAX_STORY_AGE_SECONDS: "600" })).toThrow(/MAX_STORY_AGE_SECONDS/);
  });

  it("refuses a relative card folder, a loose account id, plain http storage and a lease shorter than a send", () => {
    expect(() => loadConfig({ ...base, STORAGE_DIR: "./store" })).toThrow(/full path/);
    expect(() => loadConfig({ ...base, R2_ACCOUNT_ID: "evil.example/#" })).toThrow(/R2_ACCOUNT_ID/);
    expect(() => loadConfig({ ...base, STORAGE_DIR: "", S3_ENDPOINT: "http://files.example", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" })).toThrow(/https/);
    expect(() => loadConfig({ ...base, R2_PUBLIC_BASE_URL: "https://u:p@images.sociaai.in" })).toThrow(/plain address/);
    expect(() => loadConfig({ ...base, LEASE_SECONDS: "60" })).toThrow(/LEASE_SECONDS/);
    expect(() => loadConfig({ ...base, WEBSITE_TIMEOUT_MS: "600000" })).toThrow(/WEBSITE_TIMEOUT_MS/);
  });

  it("refuses a dummy key when enabled", () => {
    expect(() => loadConfig({ ...base, WEBSITE_API_KEY: DUMMY_KEY })).toThrow(ConfigError);
  });

  it("refuses a delay shorter than the undo window", () => {
    expect(() => loadConfig({ ...base, SEND_DELAY_SECONDS: "120" })).toThrow(/SEND_DELAY_SECONDS/);
  });

  it("defaults the delay to 615 s (10 min 15 s)", () => {
    expect(loadConfig({ ...base }).sendDelaySeconds).toBe(615);
  });

  it("names the missing setting and never the value", () => {
    const env = { ...base, DATABASE_URL: "" };
    expect(() => loadConfig(env)).toThrow("DATABASE_URL is not set");
  });

  it("requires the R2 public address to be https", () => {
    expect(() => loadConfig({ ...base, R2_PUBLIC_BASE_URL: "http://images.sociaai.in" })).toThrow(/https/);
  });

  it("describes the config for the start log without any secret", () => {
    const text = JSON.stringify(describeConfig(loadConfig({ ...base })));
    expect(text).not.toContain(FIXTURE_KEY);
    expect(text).not.toContain("dummy-secret-value");
    expect(text).not.toContain("dummy_pass");
    expect(text).toContain("api.firstindianews.com");
  });
});
