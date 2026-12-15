import { describe, expect, it } from "vitest";
import { cleanImage } from "../src/image.js";
import { cardKey, publicUrl, makeR2Uploader } from "../src/r2.js";
import { sendOnce, type PendingStory, type SendDeps } from "../src/send.js";
import { jpeg, png } from "./images.js";

const story: PendingStory = {
  draftId: "8f3c2a1e-5b7d-4c9e-a2f1-3d6b8e9c0a41",
  postText: "हेडलाइन\nपहला पैराग्राफ।\n#Nagaur",
  postedAt: new Date("2026-12-06T11:50:00Z"),
  location: "नागौर",
  postedBy: "Operator",
  cardKey: "cards/local/8f3c.jpg",
  attempts: 0,
};

const okReply = () => new Response(JSON.stringify({ id: "web-20", url: "https://firstindianews.com/breaking-news/20" }), { status: 201 });

function deps(over: { fetchImpl?: typeof fetch; uploadFails?: boolean; cardError?: Error; card?: Buffer } = {}): SendDeps & { bodies: any[] } {
  const bodies: any[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    return over.fetchImpl ? over.fetchImpl(url, init) : okReply();
  }) as typeof fetch;
  return {
    bodies,
    website: { url: "https://example.test/x", apiKey: "k-dummy", timeoutMs: 1000, fetchImpl },
    uploader: {
      upload: async (id, image) => {
        if (over.uploadFails) throw new Error("R2 down");
        return publicUrl("https://images.sociaai.in", cardKey(id, image.extension));
      },
    },
    readCard: async () => {
      if (over.cardError) throw over.cardError;
      return over.card ?? jpeg();
    },
  };
}

const status = (code: number) => async () => new Response("{}", { status: code });

describe("cleaning a card", () => {
  it("reads a JPEG's real size and removes EXIF, comments and trailing data", () => {
    const out = cleanImage(jpeg(1200, 800, 1))!;
    expect(out).toMatchObject({ contentType: "image/jpeg", width: 1200, height: 800 });
    expect(out.bytes.toString("latin1")).not.toContain("SECRET");
    expect(out.bytes.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(out.bytes.includes(Buffer.from([0x12, 0xff, 0x00, 0xff, 0xd0, 0x34]))).toBe(true);
  });

  it("keeps only the which-way-up mark of a turned photo", () => {
    const out = cleanImage(jpeg(1200, 800, 6))!;
    expect(out).toMatchObject({ width: 800, height: 1200 });
    expect(out.bytes.toString("latin1")).toContain("Exif");
    expect(out.bytes.toString("latin1")).not.toContain("SECRET");
    expect(cleanImage(out.bytes)).toMatchObject({ width: 800, height: 1200 });
  });

  it("reads a PNG's real size and removes its text", () => {
    const out = cleanImage(png(900, 1600))!;
    expect(out).toMatchObject({ extension: "png", contentType: "image/png", width: 900, height: 1600 });
    expect(out.bytes.toString("latin1")).not.toContain("SECRET");
  });

  it("drops thumbnails and unknown parts, keeping a bare JFIF header", () => {
    const seg = (marker: number, text: string) => {
      const data = Buffer.from(text, "latin1");
      return Buffer.concat([Buffer.from([0xff, marker, 0, data.length + 2]), data]);
    };
    const base = jpeg(1200, 800, 6);
    const extra = Buffer.concat([seg(0xe0, "JFIF\0\x01\x02\0\0\x01\0\x01\x01\x01THUMB-SECRET"), seg(0xe0, "JFXX\0\x10THUMB-SECRET"), seg(0xf0, "ODD-SECRET")]);
    const out = cleanImage(Buffer.concat([base.subarray(0, 2), extra, base.subarray(2)]))!;
    expect(out.bytes.toString("latin1")).not.toContain("SECRET");
    expect(out.bytes.subarray(2, 4)).toEqual(Buffer.from([0xff, 0xe0])); // JFIF stays first
    expect(out).toMatchObject({ width: 800, height: 1200 });
  });

  it("is not slowed by EXIF blocks that claim thousands of entries", () => {
    const tiff = Buffer.from("Exif\0\0II*\0\x08\0\0\0\xff\xff", "latin1");
    const one = Buffer.concat([Buffer.from([0xff, 0xe1, 0, tiff.length + 2]), tiff]);
    const base = jpeg();
    const started = Date.now();
    expect(cleanImage(Buffer.concat([base.subarray(0, 2), ...Array(100_000).fill(one), base.subarray(2)]))).not.toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses anything else, and a cut-off file", () => {
    expect(cleanImage(Buffer.from("<html>"))).toBeNull();
    expect(cleanImage(jpeg().subarray(0, 20))).toBeNull();
    expect(cleanImage(png().subarray(0, 30))).toBeNull();
  });
});

describe("image upload", () => {
  it("uploads with the image's own type and returns the link", async () => {
    const sent: unknown[] = [];
    const fakeS3 = { send: async (cmd: { input: unknown }) => { sent.push(cmd.input); return {}; } } as never;
    const up = makeR2Uploader({ accountId: "a", bucket: "xpostweb", accessKeyId: "k", secretAccessKey: "s", publicBaseUrl: "https://images.sociaai.in" }, fakeS3);
    expect(await up.upload("abc", cleanImage(png())!)).toBe("https://images.sociaai.in/cards/abc.png");
    expect(sent[0]).toMatchObject({ Bucket: "xpostweb", Key: "cards/abc.png", ContentType: "image/png" });
  });
});

describe("sending one story", () => {
  it("is sent with its image when the website answers 201", async () => {
    const d = deps();
    expect(await sendOnce(d, story)).toMatchObject({ kind: "sent", websiteId: "web-20", image: "linked", imageError: null });
    expect(d.bodies[0].image).toMatchObject({ width: 1200, height: 800, content_type: "image/jpeg" });
  });

  it("waits and tries again when storage or R2 has a passing error", async () => {
    const d = deps({ uploadFails: true });
    expect(await sendOnce(d, story)).toMatchObject({ kind: "retry", attempts: 1, waitMs: 5_000, error: "image: R2 down" });
    expect(d.bodies).toHaveLength(0);
  });

  it("retries a 404 from the upload (a wrong bucket), unlike a card that is gone", async () => {
    const d = deps();
    d.uploader = { upload: async () => { throw Object.assign(new Error("NoSuchBucket"), { $metadata: { httpStatusCode: 404 } }); } };
    expect(await sendOnce(d, story)).toMatchObject({ kind: "retry" });
  });

  it("goes out as text after the image tries are used up, and says why", async () => {
    const out = await sendOnce(deps({ uploadFails: true }), { ...story, attempts: 2 });
    expect(out).toMatchObject({ kind: "sent", image: "missing", imageError: "R2 down" });
  });

  it("goes out as text at once when the card is gone or is not an image", async () => {
    const gone = Object.assign(new Error("no such file"), { code: "ENOENT" });
    expect(await sendOnce(deps({ cardError: gone }), story)).toMatchObject({ kind: "sent", image: "missing" });
    expect(await sendOnce(deps({ card: Buffer.from("nope") }), story)).toMatchObject({ kind: "sent", image: "missing" });
  });

  it("is text only when the story has no card", async () => {
    expect(await sendOnce(deps(), { ...story, cardKey: null })).toMatchObject({ kind: "sent", image: "none" });
  });

  it("schedules a retry on a 503, fails a 400, and gives up after the last wait", async () => {
    expect(await sendOnce(deps({ fetchImpl: status(503) }), story)).toMatchObject({ kind: "retry", attempts: 1, waitMs: 5_000 });
    expect(await sendOnce(deps({ fetchImpl: status(400) }), story)).toMatchObject({ kind: "failed", attempts: 1 });
    expect(await sendOnce(deps({ fetchImpl: status(500) }), { ...story, attempts: 4 })).toMatchObject({ kind: "failed" });
  });
});
