import { describe, expect, it } from "vitest";
import { cardHeadline, formatIst, hashtagsOf, splitPostText, toWebsiteStory } from "../src/mapping.js";
import { MAX_RESPONSE_BYTES, sendStory, type WebsiteConfig } from "../src/client.js";
import type { WebsiteStory } from "../src/mapping.js";

const story: WebsiteStory = {
  external_id: "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41",
  headline: "हेडलाइन",
  body: "पहला पैराग्राफ।\nदूसरा पैराग्राफ।",
  language: "hi",
  location: "नागौर",
  tags: ["Nagaur"],
  posted_at: "2026-11-30T10:42:15+05:30",
  posted_by: "Operator",
  source: "breaking-desk",
  image: null,
};

const config = (fetchImpl: typeof fetch): WebsiteConfig => ({ url: "https://example.test/x", apiKey: "k", timeoutMs: 1000, fetchImpl });
const reply = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("mapping", () => {
  it("splits the headline from the body and drops the tag line", () => {
    expect(splitPostText("हेडलाइन\nपहला\nदूसरा\n#Nagaur #Congress")).toEqual({ headline: "हेडलाइन", body: "पहला\nदूसरा" });
  });

  it("keeps a one-line post as headline only", () => {
    expect(splitPostText("सिर्फ हेडलाइन")).toEqual({ headline: "सिर्फ हेडलाइन", body: "" });
  });

  it("sends the headline as the body too when the post has no other lines", () => {
    const sent = toWebsiteStory({ draftId: story.external_id, postText: "सिर्फ हेडलाइन\n#Nagaur", location: null, postedAt: new Date("2026-11-30T05:12:15Z"), postedBy: null, image: null });
    expect(sent.headline).toBe("सिर्फ हेडलाइन");
    expect(sent.body).toBe("सिर्फ हेडलाइन");
  });

  it("sends the text the card prints: place and headline, then the whole story run together", () => {
    const sent = toWebsiteStory({
      draftId: story.external_id,
      postText: "#Tonk: परिसिमन बिल पर बयान\n\nकहा- 'सरकार ने...\n\n#RajasthanWithFirstIndia",
      storyBody: "कहा- 'सरकार ने देरी की'\n'जनता ने तोहफा दिया'\n\nपरिसीमन पर भी बोले-\n",
      location: null,
      postedAt: new Date("2026-11-30T05:12:15Z"),
      postedBy: null,
      image: null,
    });
    expect(sent.headline).toBe("Tonk: परिसिमन बिल पर बयान");
    expect(sent.body).toBe("कहा- 'सरकार ने देरी की', 'जनता ने तोहफा दिया', परिसीमन पर भी बोले-");
  });

  it("shows the place once, takes the last place of a double run, and falls back without the story lines", () => {
    expect(cardHeadline("#Chittorgarh #रावतभाटा: रावतभाटा की सियासत\n\nबात")).toBe("रावतभाटा की सियासत");
    expect(cardHeadline("#Jaipur #सांभर: करंट की चपेट में युवक")).toBe("सांभर: करंट की चपेट में युवक");
    expect(cardHeadline("बिना टैग की हेडलाइन")).toBe("बिना टैग की हेडलाइन");
    const old = toWebsiteStory({ draftId: story.external_id, postText: "#Tonk: खबर\n\nपहला", storyBody: null, location: null, postedAt: new Date(), postedBy: null, image: null });
    expect(old).toMatchObject({ headline: "खबर", body: "पहला" });
  });

  it("formats the time with the India offset", () => {
    expect(formatIst(new Date("2026-11-30T05:12:15Z"))).toBe("2026-11-30T10:42:15+05:30");
  });

  it("takes the desk's opening hashtags out of the headline and keeps them as tags", () => {
    const text = "#Jodhpur #रावतभाटा: बड़ी खबर\n\n#BJP के नेता पहुंचे\n\n#RajasthanWithFirstIndia #RajasthanPolice @CP_Jodhpur";
    expect(splitPostText(text)).toEqual({ headline: "बड़ी खबर", body: "BJP के नेता पहुंचे" });
    expect(hashtagsOf(text)).toEqual(["Jodhpur", "रावतभाटा", "BJP", "RajasthanWithFirstIndia", "RajasthanPolice"]);
  });

  it("keeps the word of a hashtag used inside the headline, and a hyphenated district", () => {
    expect(splitPostText("#Bundi #नैनवां में मंदिर").headline).toBe("Bundi नैनवां में मंदिर");
    expect(splitPostText("#Kotputli-Behror: हादसा").headline).toBe("हादसा");
    expect(splitPostText("#Jaipur: #BJP: बैठक").headline).toBe("बैठक");
  });

  it("does not drop a closing sentence that starts with a hashtag", () => {
    expect(splitPostText("हेडलाइन\n\n#BJP के नेता पहुंचे").body).toBe("BJP के नेता पहुंचे");
  });

  it("reads a long run of # signs at once, with no runaway matching", () => {
    const started = Date.now();
    splitPostText(`हेडलाइन\n${"#".repeat(5000)} x`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("builds the image block from what the image really is", () => {
    const base = { draftId: "d1", postText: "हेडलाइन\nबॉडी", postedAt: new Date("2026-11-30T05:12:15Z"), location: null, postedBy: null };
    expect(toWebsiteStory({ ...base, image: null }).image).toBeNull();
    const image = { url: "https://img.test/cards/d1.png", extension: "png" as const, contentType: "image/png" as const, width: 900, height: 1600 };
    expect(toWebsiteStory({ ...base, image }).image).toEqual({ filename: "d1.png", content_type: "image/png", width: 900, height: 1600, url: image.url });
  });
});

describe("client", () => {
  it("treats 201 as created and returns the website id", async () => {
    const r = await sendStory(config(reply(201, { id: "web-14", external_id: story.external_id, url: "https://x/14", status: "published" })), story);
    expect(r).toEqual({ ok: true, created: true, id: "web-14", url: "https://x/14" });
  });

  it("treats 200 as success without creating a copy", async () => {
    const r = await sendStory(config(reply(200, { id: "web-14" })), story);
    expect(r).toMatchObject({ ok: true, created: false, id: "web-14" });
  });

  it("sorts refusals into retry, blocked and never", async () => {
    const kind = async (status: number) => ((await sendStory(config(reply(status, { error: { code: "x", message: "x" } })), story)) as { kind: string }).kind;
    for (const status of [408, 429, 503]) expect(await kind(status)).toBe("retry");
    for (const status of [301, 307, 401, 403, 404]) expect(await kind(status)).toBe("blocked");
    for (const status of [400, 413, 422]) expect(await kind(status)).toBe("never");
  });

  it("accepts a numeric id and survives a null or broken body", async () => {
    expect(await sendStory(config(reply(201, { id: 14 })), story)).toMatchObject({ ok: true, id: "14" });
    expect(await sendStory(config(reply(201, "null")), story)).toMatchObject({ ok: false, code: "bad_response" });
    const broken = async () => new Response(new ReadableStream({ start: (c) => c.error(new Error("cut")) }), { status: 201 });
    expect(await sendStory(config(broken), story)).toMatchObject({ ok: false, kind: "retry", code: "network" });
  });

  it("keeps the key and control characters out of the error text, and stops reading a huge answer", async () => {
    const echo = await sendStory({ ...config(reply(400, { error: { code: "bad", message: "got secret-key-1\n" } })), apiKey: "secret-key-1" }, story);
    expect(echo).toMatchObject({ message: "got [key] " });
    let pulled = 0;
    const endless = async () => new Response(new ReadableStream({ pull: (c) => { pulled += 1; c.enqueue(new Uint8Array(16_384)); } }), { status: 500 });
    await sendStory(config(endless), story);
    expect(pulled).toBeLessThan(MAX_RESPONSE_BYTES / 16_384 + 3);
  });

  it("retries on a network failure", async () => {
    const failing = async () => { throw new TypeError("fetch failed"); };
    expect(await sendStory(config(failing), story)).toMatchObject({ ok: false, kind: "retry", code: "network" });
  });

  it("does not treat a success without an id as done", async () => {
    expect(await sendStory(config(reply(201, { ok: true })), story)).toMatchObject({ ok: false, kind: "retry" });
  });

  it("sends the API key in the X-Api-Key header and the story as JSON", async () => {
    let seen: { headers: Headers; body: string } | null = null;
    const spy: typeof fetch = async (_url, init) => {
      seen = { headers: new Headers(init?.headers), body: String(init?.body) };
      return new Response(JSON.stringify({ id: "web-15" }), { status: 201 });
    };
    await sendStory(config(spy), story);
    expect(seen!.headers.get("X-Api-Key")).toBe("k");
    expect(JSON.parse(seen!.body).external_id).toBe(story.external_id);
  });
});
