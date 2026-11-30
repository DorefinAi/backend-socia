// The known programme names file (src/worker/programmes.ts): missing or corrupt is no names, a new name or day is
// written atomically, the same day again writes nothing.

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { XvProgrammeStore, xvProgrammeCutoff } from "../src/worker/programmes";

describe("known programme names", () => {
  let dir: string;
  let file: string;
  const log = { warn: vi.fn() };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "xv-programmes-"));
    file = join(dir, "cache", "programmes.json");
    log.warn.mockReset();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts with none when the file is missing, quietly", async () => {
    expect(await new XvProgrammeStore(file, log).known("2026-11-29")).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("records a name and its days, and a new store reads them back", async () => {
    const store = new XvProgrammeStore(file, log);
    await store.record("2026-11-28", [["गाव", "की"]]);
    await store.record("2026-11-27", [["गाव", "की"]]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved).toEqual({ programmes: [{ prefix: ["गाव", "की"], firstSeen: "2026-11-27", lastSeen: "2026-11-28", days: ["2026-11-27", "2026-11-28"] }] });
    expect(readdirSync(join(dir, "cache"))).toEqual(["programmes.json"]);
    expect(await new XvProgrammeStore(file, log).known("2026-11-29")).toEqual([["गाव", "की"]]);
  });

  it("writes nothing for a day it already has", async () => {
    const store = new XvProgrammeStore(file, log);
    await store.record("2026-11-27", [["गाव", "की"]]);
    writeFileSync(file, JSON.stringify({ programmes: [{ prefix: ["गाव", "की"], firstSeen: "2026-11-27", lastSeen: "2026-11-27", days: ["2026-11-27"] }], marker: 1 }));
    const before = statSync(file).mtimeMs;
    await store.record("2026-11-27", [["गाव", "की"]]);
    expect(JSON.parse(readFileSync(file, "utf8")).marker).toBe(1);
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it("tolerates a corrupt file and entries of the wrong shape", async () => {
    mkdirSync(join(dir, "cache"));
    writeFileSync(file, "{ not json");
    expect(await new XvProgrammeStore(file, log).known("2026-11-29")).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    writeFileSync(file, JSON.stringify({ programmes: [{ prefix: [] }, { prefix: ["गाव", "की"], firstSeen: "2026-11-27", lastSeen: "2026-11-27", days: ["2026-11-27"] }, "x"] }));
    expect(await new XvProgrammeStore(file, log).known("2026-11-29")).toEqual([["गाव", "की"]]);
  });

  it("keeps a name in memory when the file cannot be written", async () => {
    // The cache folder is a file: mkdir fails
    writeFileSync(join(dir, "cache"), "");
    const store = new XvProgrammeStore(file, log);
    await store.record("2026-11-27", [["गाव", "की"]]);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ file }), expect.stringMatching(/not saved/));
    expect(await store.known("2026-11-29")).toEqual([["गाव", "की"]]);
  });

  it("counts 30 days back from the clip's day, across months and years", () => {
    expect(xvProgrammeCutoff("2026-12-27")).toBe("2026-11-27");
    expect(xvProgrammeCutoff("2027-01-10")).toBe("2026-12-11");
    expect(xvProgrammeCutoff("2026-03-01")).toBe("2026-01-30");
  });

  it("does not apply a name last found more than 30 days before the clip's day", async () => {
    const store = new XvProgrammeStore(file, log);
    await store.record("2026-11-27", [["गाव", "की"]]);
    expect(await store.known("2026-12-27")).toEqual([["गाव", "की"]]); // exactly 30 days: still on
    expect(await store.known("2026-12-28")).toEqual([]);
    // A catch-up clip of an older day still gets it
    expect(await store.known("2026-11-20")).toEqual([["गाव", "की"]]);
  });

  it("prunes expired names when it writes, keeps the live ones", async () => {
    const store = new XvProgrammeStore(file, log);
    await store.record("2026-10-01", [["आपका", "जिला"]]);
    await store.record("2026-11-20", [["गाव", "की"]]);
    expect(JSON.parse(readFileSync(file, "utf8")).programmes.map((p: { prefix: string[] }) => p.prefix)).toEqual([["गाव", "की"]]);
    // A day already known writes nothing new, but an expired name still goes from the file
    writeFileSync(file, JSON.stringify({ programmes: [{ prefix: ["पुराना", "नाम"], firstSeen: "2026-09-01", lastSeen: "2026-09-01", days: ["2026-09-01"] }, { prefix: ["गाव", "की"], firstSeen: "2026-11-20", lastSeen: "2026-11-20", days: ["2026-11-20"] }] }));
    const fresh = new XvProgrammeStore(file, log);
    await fresh.record("2026-11-20", [["गाव", "की"]]);
    expect(JSON.parse(readFileSync(file, "utf8")).programmes.map((p: { prefix: string[] }) => p.prefix)).toEqual([["गाव", "की"]]);
    expect(await fresh.known("2026-11-20")).toEqual([["गाव", "की"]]);
  });
});
