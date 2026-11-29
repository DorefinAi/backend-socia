// hidePlain (owner, 29 Nov 2026): the desk shows BIG Breaking only, so the plain Breaking files (layout "breaking"
// without BIG in the file name) are left out of the queue's views, their counts and the story search, while the
// Web Scraper's and Samvadia's stories stay. publishedToday stays every post of the day (the X volume). Needs
// TEST_DATABASE_URL.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileTags } from "@socia/core";
import { createDb, orgs, postDrafts, publishedPosts, runMigrations, stories, syncStorySearch, users, type DbHandle } from "@socia/db";
import { LocalStorage } from "@socia/providers";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { hashPassword } from "../src/auth";
import type { ApiConfig } from "../src/config";

const URL_ = process.env.TEST_DATABASE_URL;

const tags = (over: Partial<FileTags>): FileTags => ({
  districtCode: null, district: null, big: false, full: false, update: false, exclusive: false, photo: false, web: false, tv: false,
  desk: null, reporter: null, date: null, other: [], ...over,
});

const istToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

(URL_ ? describe : describe.skip)("hidePlain: the desk without the plain Breaking files", () => {
  let h: DbHandle;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const session = { cookie: "", csrf: "" };
  let orgId = "";

  const base: ApiConfig = {
    databaseUrl: URL_ ?? "", port: 0, corsOrigins: ["http://localhost:3005"], cookieSecure: false, sessionHours: 12, requireTotp: false,
    secretKey: Buffer.alloc(32, 5).toString("base64"), storageDir: null, rewriteMode: "rules", trustProxy: false,
  };

  async function get(url: string) {
    const res = await app.inject({ method: "GET", url, headers: { cookie: session.cookie, "x-csrf": session.csrf } });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  }
  const names = async (url: string) => (await get(url)).body.items.map((i: { headline: string }) => i.headline).sort();

  /** Every headline carries "मंडी" so one search finds them all */
  async function draft(key: string, story: Partial<typeof stories.$inferInsert>, status: "ready" | "rejected" | "published" = "ready") {
    const [s] = await h.db
      .insert(stories)
      .values({ orgId, slug: key, status: "composed", headline: `${key} मंडी`, body: "मंडी में आज", mediaState: "none", ...story })
      .returning();
    const [d] = await h.db
      .insert(postDrafts)
      .values({ orgId, storyId: s!.id, status, bodyText: `${key} मंडी`, cardHeadline: key, hashtags: [], composeVersion: "b1", cardRev: 0 })
      .returning();
    if (status === "published") await h.db.insert(publishedPosts).values({ orgId, draftId: d!.id, platform: "x", text: key, manual: true });
  }

  beforeAll(async () => {
    h = createDb(URL_!, 5);
    await h.db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;`);
    await runMigrations(URL_!);
    const [org] = await h.db
      .insert(orgs)
      .values({ name: "1st India", settings: { hashtagScript: "latin", fixedHashtags: [], maxHashtags: 4, dailyCaps: { x: 800 }, headlineWords: 9 } })
      .returning();
    orgId = org!.id;
    await h.db.insert(users).values({ orgId, name: "Op", email: "op@test", passwordHash: await hashPassword("correct horse battery"), role: "operator" });

    await draft("big", { layout: "breaking", fileTags: tags({ big: true }) });
    await draft("plain", { layout: "breaking", fileTags: tags({}) });
    // A breaking file whose tags were never read (older rows): not BIG, so plain
    await draft("untagged", { layout: "breaking", fileTags: null });
    await draft("scraper", { source: "trend", layout: null });
    await draft("samvadia", { source: "samvadia", externalId: "s1:v1", layout: null });
    await draft("big-rejected", { layout: "breaking", fileTags: tags({ big: true }) }, "rejected");
    await draft("plain-rejected", { layout: "breaking", fileTags: tags({}) }, "rejected");
    await draft("big-posted", { layout: "breaking", fileTags: tags({ big: true }) }, "published");
    await draft("plain-posted", { layout: "breaking", fileTags: tags({}) }, "published");

    const store = new LocalStorage(await mkdtemp(join(tmpdir(), "socia-hideplain-")), "http://localhost/dev-files");
    app = await buildApp({ db: h.db, storage: store, config: { ...base, phase: 1 } }, false);
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "op@test", password: "correct horse battery" } });
    session.cookie = String(res.headers["set-cookie"]).split(";")[0]!;
    session.csrf = JSON.parse(res.body).csrfToken;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await h?.close();
  });

  it("the queue's views leave out the plain Breaking files and keep everything else", async () => {
    expect(await names("/x/queue?hidePlain=true")).toEqual(["big मंडी", "samvadia मंडी", "scraper मंडी"]);
    expect(await names("/x/queue?view=inbox&fields=list&hidePlain=true")).toEqual(["big मंडी", "samvadia मंडी", "scraper मंडी"]);
    expect(await names(`/x/queue?day=${istToday()}&hidePlain=true`)).toEqual(["big मंडी", "samvadia मंडी", "scraper मंडी"]);
    expect(await names("/x/queue?view=rejected&hidePlain=true")).toEqual(["big-rejected मंडी"]);
    expect(await names("/x/queue?view=posted&hidePlain=true")).toEqual(["big-posted मंडी"]);
    expect(await names("/x/queue?view=posted&days=2&hidePlain=true")).toEqual(["big-posted मंडी"]);
    // Without it (or false) nothing changes
    expect(await names("/x/queue")).toEqual(["big मंडी", "plain मंडी", "samvadia मंडी", "scraper मंडी", "untagged मंडी"]);
    expect(await names("/x/queue?hidePlain=false")).toEqual(await names("/x/queue"));
    expect(await names("/x/queue?view=rejected")).toEqual(["big-rejected मंडी", "plain-rejected मंडी"]);
    expect((await get("/x/queue?hidePlain=maybe")).status).toBe(400);
  });

  it("the facets and the counts agree with the lists; publishedToday stays the day's X volume", async () => {
    expect((await get("/x/queue/facets?hidePlain=true")).body).toMatchObject({ total: 3, big: 1 });
    expect((await get("/x/queue/facets?view=posted&hidePlain=true")).body).toMatchObject({ total: 1, big: 1 });
    expect((await get("/x/queue/facets")).body).toMatchObject({ total: 5, big: 1 });
    expect((await get("/x/queue/facets?hidePlain=maybe")).status).toBe(400);

    const narrowed = (await get("/x/counts?hidePlain=true")).body;
    expect(narrowed.byView).toMatchObject({ inbox: 3, rejected: 1, posted: 1 });
    expect(narrowed.publishedToday).toBe(2);
    const all = (await get("/x/counts")).body;
    expect(all.byView).toMatchObject({ inbox: 5, rejected: 2, posted: 2 });
    expect(all.publishedToday).toBe(2);
    expect((await get("/x/counts?hidePlain=maybe")).status).toBe(400);
  });

  it("the story search leaves them out too", async () => {
    await syncStorySearch(h.db);
    const found = async (url: string) => (await get(url)).body.items.map((i: { headline: string }) => i.headline).sort();
    expect(await found("/search/stories?q=मंडी&limit=50&hidePlain=true")).toEqual(["big मंडी", "big-posted मंडी", "big-rejected मंडी", "samvadia मंडी", "scraper मंडी"]);
    expect(await found("/search/stories?q=मंडी&limit=50")).toHaveLength(9);
  });
});
