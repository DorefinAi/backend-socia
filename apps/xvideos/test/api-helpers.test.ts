// The api's two pure helpers: the gate that keeps a hung share off Node's file threads, and the download header.

import { describe, expect, it } from "vitest";
import { xvAttachment, xvGate } from "../src/api/routes";
import { XvTerms } from "../src/compose/compose";

describe("the share gate", () => {
  it("runs only so many calls at once, and a caller that waits too long never starts one", async () => {
    const gate = xvGate(2, 30);
    let started = 0;
    const hung = () => {
      started += 1;
      return new Promise<number>(() => undefined);
    };
    const all = await Promise.allSettled([gate(hung), gate(hung), gate(hung), gate(hung)]);
    expect(all.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected", "rejected"]);
    expect(started).toBe(2);
  });

  it("hands the place on when a call ends", async () => {
    const gate = xvGate(1, 1000);
    expect(await Promise.all([gate(async () => 1), gate(async () => 2)])).toEqual([1, 2]);
    await expect(gate(async () => Promise.reject(new Error("no such file")))).rejects.toThrow("no such file");
    expect(await gate(async () => 3)).toBe(3);
  });
});

describe("the download header", () => {
  it("keeps a Hindi name, with an ASCII stand-in that cannot break the header", () => {
    const header = xvAttachment('x कोटा "News"\r\n.mp4');
    expect(header).toMatch(/^attachment; filename="x ____ _News___\.mp4"; filename\*=UTF-8''x%20/);
    expect(header).not.toMatch(/[\r\n]/);
  });
});

describe("a place before a danda", () => {
  it("is still a word", () => {
    expect(new XvTerms(["सीकर"]).test("कल सीकर।")).toBe(true);
    expect(new XvTerms(["सीकर"]).test("सीकरी")).toBe(false);
  });
});
