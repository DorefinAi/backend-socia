import type { XvClipRow, XvEvidence } from "../src/db/schema";
import { describe, expect, it } from "vitest";
import { xvGroupDays } from "../src/api/routes";
import { XV_HOLD_MS, xvWireClip } from "../src/api/view";

const clip = (over: Partial<XvClipRow> = {}): XvClipRow => ({
  id: "11111111-1111-4111-8111-111111111111",
  orgId: "o",
  folder: ["2026", "NOVEMBER 2026", "24-11-2026", "Convert 3 pm to"],
  fileName: "x...done......Kota News.mp4",
  size: 1000,
  mtime: new Date("2026-11-24T10:00:00Z"),
  fingerprint: "1000:1",
  picked: true,
  done: true,
  title: "Kota News",
  day: "2026-11-24",
  heading: null,
  status: "new",
  progress: null,
  settledAt: new Date(),
  durationS: 93.5,
  width: 1280,
  height: 720,
  videoCodec: "h264",
  hasAudio: true,
  posterKey: "posters/x.jpg",
  error: null,
  firstSeenAt: new Date(),
  lastSeenAt: new Date(),
  goneAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

const evidence: XvEvidence = {
  mediaVersion: "xvm-1/large-v3",
  language: "hi",
  tookS: 5,
  transcript: [{ at: 0, end: 2, text: "नमस्कार" }],
  cutTimes: [9.4],
  frames: [0, 2, 4, 6, 8].map((at, i) => ({ at, key: `frames/c/f_000${i + 1}.jpg` })),
  contactSheetKey: "frames/c/sheet.jpg",
};

describe("xvGroupDays", () => {
  it("groups days by month, newest first, with today in its place even with no videos yet", () => {
    const d = (day: string, clips = 1) => ({ day, clips, picked: 0, done: 0 });
    expect(xvGroupDays("2026-12-01", [d("2026-11-30"), d("2026-11-29")])).toEqual([
      { month: "2026-12", days: [d("2026-12-01", 0)] },
      { month: "2026-11", days: [d("2026-11-30"), d("2026-11-29")] },
    ]);
    // A mistyped future day folder does not split today's month in two
    expect(xvGroupDays("2026-11-27", [d("2026-12-28"), d("2026-11-26")]).map((m) => m.month)).toEqual(["2026-12", "2026-11"]);
  });
});

/** A bare clip as the list gives it (no screen read, draft or decision) */
const W = (c: ReturnType<typeof clip>, ev: Parameters<typeof xvWireClip>[1], withTranscript: boolean) => xvWireClip({ clip: c, screenHeadline: null }, ev, withTranscript);

describe("xvWireClip", () => {
  it("gives the desk's fields: folder under the month, API media paths, done = posted", () => {
    const w = W(clip(), null, false);
    expect(w.folder).toEqual(["24-11-2026", "Convert 3 pm to"]);
    expect(w.src).toBe("/xvideos/clips/11111111-1111-4111-8111-111111111111/video");
    expect(w.poster).toBe("/xvideos/clips/11111111-1111-4111-8111-111111111111/poster");
    expect(w.status).toBe("posted");
    expect(w.duration).toBe(93.5);
    expect(w.readingProgress).toBeUndefined();
    expect(w.suggestedHeadline).toBeNull();
    expect(w.headlineSource).toBeNull();
  });

  it("gives the day, the inner folders, the x / done marks, and the heading from the file name", () => {
    const w = W(
      clip({ folder: ["2026", "NOVEMBER 2026", "24-11-2026", "Convert 3 pm to", "New folder"], picked: false, done: false, heading: "हत्या का खुलासा, दो गिरफ्तार | Kota News" }),
      null,
      false,
    );
    expect(w).toMatchObject({ day: "2026-11-24", innerFolder: "Convert 3 pm to / New folder", picked: false, done: false, gone: false });
    expect(w.suggestedHeadline).toBe("हत्या का खुलासा, दो गिरफ्तार | Kota News");
    expect(w.headlineSource).toBe("file_name");
    expect(W(clip({ folder: ["2026", "NOVEMBER 2026", "24-11-2026"], status: "gone" }), null, false)).toMatchObject({ innerFolder: "", gone: true });
  });

  it("shows progress while reading and the reason when failed", () => {
    expect(W(clip({ status: "reading", progress: 20, done: false }), null, false)).toMatchObject({ readingProgress: 20, status: "new" });
    expect(W(clip({ status: "failed", error: "probe: no video" }), null, false).error).toBe("probe: no video");
  });

  it("adds the transcript only when asked, and the first, middle and last stills", () => {
    expect(W(clip(), evidence, false).transcript).toEqual([]);
    const w = W(clip(), evidence, true);
    expect(w.transcript).toEqual([{ at: 0, text: "नमस्कार" }]);
    expect(w.frames?.map((f) => [f.where, f.at])).toEqual([["first", 0], ["mid", 4], ["last", 8]]);
    expect(w.frames?.[0]?.src).toMatch(/\/frames\/f_0001\.jpg$/);
    expect(w.contactSheet).toMatch(/\/frames\/sheet\.jpg$/);
  });

  it("the desk's decision wins over the share's done mark; a hold and a saved draft come through", () => {
    const at = new Date("2026-11-27T10:00:00Z");
    const posted = xvWireClip({ clip: clip({ done: false }), screenHeadline: null, decision: { id: 41, action: "posted", text: "हेडलाइन | Kota News #Kota", reason: null, byName: "Asha", at }, desk: null }, null, false);
    expect(posted).toMatchObject({ status: "posted", postId: 41, postedAt: at.toISOString(), postedText: "हेडलाइन | Kota News #Kota", postedBy: "Asha" });
    const rejected = xvWireClip({ clip: clip({ done: true }), screenHeadline: null, decision: { id: 42, action: "rejected", text: null, reason: "Not news", byName: null, at }, desk: null }, null, false);
    expect(rejected).toMatchObject({ status: "rejected", rejectedReason: "Not news" });
    expect(rejected.postedAt).toBeUndefined();
    const draft = { title: "t", brandOn: true, hashtags: [], mentions: [], trim: { start: 0, end: 10 } };
    const now = new Date();
    const held = xvWireClip({ clip: clip({ done: false }), screenHeadline: null, decision: null, desk: { draft, heldByName: "Ravi", heldAt: now, updatedAt: at } }, null, false);
    expect(held).toMatchObject({ status: "new", heldBy: "Ravi", draft, draftSavedAt: at.toISOString() });
    expect(held.heldByMe).toBeUndefined();
  });

  it("says whether the holder is the one asking, and forgets a hold that was not refreshed", () => {
    const desk = (heldAt: Date) => ({ draft: null, heldBy: "u1", heldByName: "Ravi", heldAt, updatedAt: heldAt });
    const wire = (heldAt: Date, viewer: string) => xvWireClip({ clip: clip({ done: false }), screenHeadline: null, decision: null, desk: desk(heldAt) }, null, false, null, viewer);
    expect(wire(new Date(), "u1")).toMatchObject({ heldBy: "Ravi", heldByMe: true });
    expect(wire(new Date(), "u2").heldByMe).toBeUndefined();
    expect(wire(new Date(Date.now() - XV_HOLD_MS - 1000), "u2").heldBy).toBeUndefined();
  });

  it("tells the desk why there is no headline, and what to check, only for a clip with no heading of its own", () => {
    const result = (extra: object) => ({ model: "m", tookS: 1, tokensOut: 1, placeHindi: "", district: "", state: "", topicHashtags: [], linesUsed: [], dropped: [], usedSpeech: false, ...extra });
    const wire = (heading: string | null, screenHeadline: string | null, extra: object) =>
      xvWireClip({ clip: clip({ heading }), screenHeadline, screenResult: result(extra), decision: null, desk: null }, null, false);
    expect(wire(null, null, { rejected: "no headline bar on the video: write it by hand" }).headlineNote).toBe("no headline bar on the video: write it by hand");
    // A model's rejected headline is never shown through the note
    expect(wire(null, null, { rejected: "about the clip, not the news: एंकर ने कहा" }).headlineNote).toBe("The model's headline was not usable: write it by hand");
    expect(wire(null, "हेडलाइन", { warnings: ["Check the day: आज", 5] }).headlineWarnings).toEqual(["Check the day: आज"]);
    expect(wire("फ़ाइल की अपनी हेडिंग", "हेडलाइन", { warnings: ["Check the day: आज"] }).headlineWarnings).toBeUndefined();
  });
});
