// The send loop, end to end in memory: a Copy & Mark Posted row goes in, the fake website answers, and we check
// what was sent, when, how often, and what was recorded. DUMMY_KEY is a dummy value on purpose: it is never a
// real key, and the config check would refuse it at start (see config.test.ts).
import { describe, expect, it } from "vitest";
import { FakeStore } from "./fake-store.js";
import { pushTick } from "../src/worker.js";
import { startLoop } from "../src/loop.js";
import { publicUrl, cardKey } from "../src/r2.js";
import type { SendDeps } from "../src/send.js";
import { jpeg } from "./images.js";

const DUMMY_KEY = "dummy-key-for-tests-only-0000";
const START = new Date("2026-12-01T00:00:00Z");
const DRAFT = "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41";
const POST = "11111111-2222-4333-8444-555555555555";
const TEXT = "हेडलाइन\nपहला पैराग्राफ।\n#Nagaur #Rajasthan";

const TIMING = { sendDelaySeconds: 315, maxAgeSeconds: 7200, batchSize: 10, leaseSeconds: 180 };
const quietLog = { info: () => {}, warn: () => {}, error: () => {} };

interface Harness {
  store: FakeStore;
  clock: { now: Date };
  calls: Array<{ url: string; headers: Record<string, string>; body: any; redirect: unknown }>;
  replies: Array<() => Response>;
  uploads: string[];
  run: () => ReturnType<typeof pushTick>;
  deps: SendDeps;
}

function harness(opts: { cardFails?: boolean; uploadFails?: boolean } = {}): Harness {
  const clock = { now: new Date("2026-12-07T10:00:00Z") };
  const store = new FakeStore(START, () => clock.now);
  const calls: Harness["calls"] = [];
  const replies: Harness["replies"] = [];
  const uploads: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string), redirect: init.redirect });
    const reply = replies.shift();
    return reply ? reply() : new Response(JSON.stringify({ id: "web-1", url: "https://firstindianews.com/breaking-news/1" }), { status: 201 });
  }) as typeof fetch;
  const deps: SendDeps = {
    website: { url: "https://api.firstindianews.com/breaking-news.php", apiKey: DUMMY_KEY, timeoutMs: 1000, fetchImpl },
    uploader: {
      upload: async (id: string) => {
        if (opts.uploadFails) throw new Error("R2 down");
        uploads.push(id);
        return publicUrl("https://images.sociaai.in", cardKey(id));
      },
    },
    readCard: async () => {
      if (opts.cardFails) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return jpeg(1080, 1080);
    },
  };
  const run = () => pushTick({ store, send: deps, ...TIMING, log: quietLog, recordWaitsMs: [0] });
  return { store, clock, calls, replies, uploads, run, deps };
}

function posted(h: Harness, minutesAgo: number, extra: Partial<Parameters<FakeStore["addCopyPosted"]>[0]> = {}) {
  h.store.addCopyPosted({
    id: POST,
    draftId: DRAFT,
    text: TEXT,
    cardKey: `cards/local/${DRAFT}.jpg`,
    publishedAt: new Date(h.clock.now.getTime() - minutesAgo * 60_000),
    postedBy: "Operator",
    location: "नागौर",
    ...extra,
  });
}

const seconds = (n: number) => n * 1000;

describe("when a story is sent", () => {
  it("waits out the 5 min 15 s window before sending", async () => {
    const h = harness();
    posted(h, 4); // 4 min old: inside the window, so an Undo is still possible
    expect((await h.run()).sent).toBe(0);
    expect(h.calls).toHaveLength(0);

    h.clock.now = new Date(h.clock.now.getTime() + seconds(315) - 4 * 60_000 + 1); // now past the window
    expect((await h.run()).sent).toBe(1);
    expect(h.calls).toHaveLength(1);
  });

  it("is sent exactly once, however many passes run", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    await h.run();
    await h.run();
    expect(h.calls).toHaveLength(1);
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "sent", websiteId: "web-1", image: "linked" });
  });

  it("sends a corrected story again, with the same id, the new text and a new image link", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    h.clock.now = new Date(h.clock.now.getTime() + seconds(3 * 3600)); // hours later: updates have no posting-age limit
    Object.assign(h.store.posts.get(POST)!, { text: "नई हेडलाइन\nबॉडी", correctedAt: h.clock.now });
    expect((await h.run()).sent).toBe(1);
    await h.run();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.body).toMatchObject({ external_id: DRAFT, headline: "नई हेडलाइन" });
    expect(h.calls[1]!.body.image.url).not.toBe(h.calls[0]!.body.image.url);
  });

  it("sends the card as a public link and the posted text split into headline and body", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    const body = h.calls[0]!.body;
    expect(body.external_id).toBe(DRAFT);
    expect(body.headline).toBe("हेडलाइन");
    expect(body.body).toBe("पहला पैराग्राफ।");
    expect(body.tags).toEqual(["Nagaur", "Rajasthan"]);
    expect(body.image.url).toBe(`https://images.sociaai.in/cards/${DRAFT}.jpg`);
    expect(body.location).toBe("नागौर");
  });

  it("sends a story with no card as text only, without failing", async () => {
    const h = harness();
    posted(h, 10, { cardKey: null });
    await h.run();
    expect(h.calls[0]!.body.image).toBeNull();
    expect(h.store.deliveries.get(POST)!.state).toBe("sent");
  });

  it("sends the story as text when the card cannot be read, and says so in the record", async () => {
    const h = harness({ cardFails: true });
    posted(h, 10);
    await h.run();
    expect(h.calls[0]!.body.image).toBeNull();
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "sent", image: "missing" });
  });

  it("never follows a redirect, so the key cannot be sent to another host", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    expect(h.calls[0]!.redirect).toBe("manual");
  });

  it("sends to the agreed endpoint only, with the key in a header and never in the body", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    expect(h.calls[0]!.url).toBe("https://api.firstindianews.com/breaking-news.php");
    expect(h.calls[0]!.headers["X-Api-Key"]).toBe(DUMMY_KEY);
    expect(JSON.stringify(h.calls[0]!.body)).not.toContain(DUMMY_KEY);
  });
});

describe("when the website or the network fails", () => {
  it("retries a 503 after 5 s and then sends", async () => {
    const h = harness();
    h.replies.push(() => new Response("{}", { status: 503 }));
    posted(h, 10);
    const first = await h.run();
    expect(first).toMatchObject({ retried: 1, sent: 0 });
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "pending", attempts: 1 });

    // Too early: nothing is sent
    expect((await h.run()).claimed).toBe(0);

    h.clock.now = new Date(h.clock.now.getTime() + seconds(5));
    expect((await h.run()).sent).toBe(1);
    expect(h.calls).toHaveLength(2);
  });

  it("gives up after the last retry and marks the story failed", async () => {
    const h = harness();
    posted(h, 10);
    for (let i = 0; i < 5; i++) {
      h.replies.push(() => new Response("{}", { status: 500 }));
    }
    // 4 retries then the 5th try fails: waits are 5 s, 30 s, 2 min, 10 min
    for (const wait of [0, 5, 30, 120, 600]) {
      h.clock.now = new Date(h.clock.now.getTime() + seconds(wait));
      await h.run();
    }
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "failed", attempts: 5 });
    expect(h.calls).toHaveLength(5);
  });

  it("does not retry a 400 (the same story would fail again)", async () => {
    const h = harness();
    h.replies.push(() => new Response(JSON.stringify({ error: { code: "invalid_field", message: "headline" } }), { status: 400 }));
    posted(h, 10);
    expect((await h.run()).failed).toBe(1);
    h.clock.now = new Date(h.clock.now.getTime() + seconds(3600));
    await h.run();
    expect(h.calls).toHaveLength(1);
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "failed", lastError: "invalid_field: headline" });
  });

  it("holds a story while the key is refused, and sends it once the key works", async () => {
    const h = harness();
    h.replies.push(() => new Response(JSON.stringify({ error: { code: "unauthorized", message: "bad key" } }), { status: 401 }));
    posted(h, 10);
    await h.run();
    expect(h.store.deliveries.get(POST)).toMatchObject({ state: "pending", attempts: 0 });
    h.clock.now = new Date(h.clock.now.getTime() + seconds(600));
    expect((await h.run()).sent).toBe(1);
  });

  it("closes a held story once it is too old, instead of sending stale news", async () => {
    const h = harness();
    h.replies.push(() => new Response("{}", { status: 401 }));
    posted(h, 10);
    await h.run();
    h.clock.now = new Date(h.clock.now.getTime() + seconds(7200));
    expect(await h.run()).toMatchObject({ expired: 1, claimed: 0 });
    expect(h.calls).toHaveLength(1);
  });

  it("writes the record again after a database hiccup, without a second send", async () => {
    const h = harness();
    posted(h, 10);
    const real = h.store.markSent.bind(h.store);
    let failures = 1;
    h.store.markSent = async (id, result) => {
      if (failures-- > 0) throw new Error("db hiccup");
      return real(id, result);
    };
    expect((await h.run()).sent).toBe(1);
    expect(h.calls).toHaveLength(1);
  });

  it("never turns a sent story back into a failed one", async () => {
    const h = harness();
    posted(h, 10);
    await h.run();
    await h.store.markFailed(POST, 5, "late answer");
    expect(h.store.deliveries.get(POST)!.state).toBe("sent");
  });

  it("logs and stops the pass when the outcome cannot be written down", async () => {
    const h = harness();
    posted(h, 10);
    h.store.markSent = async () => {
      throw new Error("db down");
    };
    await expect(h.run()).rejects.toThrow("db down");
    expect(h.calls).toHaveLength(1);
  });

  it("schedules a retry when our own code throws", async () => {
    const h = harness();
    posted(h, 10, { publishedAt: new Date(h.clock.now.getTime() - 600_000), text: null as unknown as string });
    expect(await h.run()).toMatchObject({ retried: 1 });
    expect(h.store.deliveries.get(POST)!.lastError).toMatch(/^unexpected:/);
  });

  it("takes no new story once the service is stopping", async () => {
    const h = harness();
    posted(h, 10);
    const summary = await pushTick({ store: h.store, send: h.deps, ...TIMING, log: quietLog, stopping: () => true });
    expect(summary.claimed).toBe(0);
  });
});

describe("which stories are never sent", () => {
  it("never sends a story that was undone (its row is gone)", async () => {
    const h = harness();
    posted(h, 10);
    h.store.undo(POST);
    await h.run();
    expect(h.calls).toHaveLength(0);
  });

  it("never sends a recalled story", async () => {
    const h = harness();
    posted(h, 10, { recalledAt: new Date(h.clock.now.getTime() - 1000) });
    await h.run();
    expect(h.calls).toHaveLength(0);
  });

  it("never sends a story that was posted before the first start", async () => {
    const h = harness();
    posted(h, 10, { publishedAt: new Date(START.getTime() - 60_000) });
    await h.run();
    expect(h.calls).toHaveLength(0);
  });

  it("does not send a story that was posted on X and has a permalink", async () => {
    const h = harness();
    posted(h, 10);
    h.store.posts.get(POST)!.permalink = "https://x.com/i/status/1";
    await h.run();
    expect(h.calls).toHaveLength(0);
  });

  it("does not hand the same story to two passes at once (lease)", async () => {
    const h = harness();
    posted(h, 10);
    await h.store.enqueueDue(315, 7200);
    expect(await h.store.claim(180, 7200)).not.toBeNull();
    expect(await h.store.claim(180, 7200)).toBeNull();
  });

  it("does not send a backlog after a pause", async () => {
    const h = harness();
    posted(h, 180);
    await h.run();
    expect(h.calls).toHaveLength(0);
  });
});

describe("the loop around a pass", () => {
  it("runs again straight away after work, and waits when idle", async () => {
    const times: number[] = [];
    let work = 2;
    const loop = startLoop({
      idleMs: 300,
      tick: async () => {
        times.push(Date.now());
        if (work > 0) {
          work -= 1;
          return true;
        }
        return false;
      },
      onError: () => {},
    });
    await new Promise((r) => setTimeout(r, 150));
    await loop.stop();
    expect(times.length).toBeGreaterThanOrEqual(3);
    // Work passes are back to back; the idle pass waited
    expect(times[1]! - times[0]!).toBeLessThan(150);
  });

  it("keeps running after an error and stop() ends it", async () => {
    let calls = 0;
    const errors: number[] = [];
    const loop = startLoop({
      idleMs: 5,
      tick: async () => {
        calls += 1;
        if (calls === 1) throw new Error("db down");
        return false;
      },
      onError: (_e, failures) => errors.push(failures),
    });
    await new Promise((r) => setTimeout(r, 60));
    await loop.stop();
    const seen = calls;
    await new Promise((r) => setTimeout(r, 40));
    expect(errors).toEqual([1]);
    expect(calls).toBe(seen); // no new pass after stop
  });
});
