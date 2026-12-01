// Renaming a posted video to X_Done_<caption>: the name it gets, and the move itself on real files in a folder of this
// PC (never the share)
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { XV_MAX_PATH, xvDoneName } from "../src/share/done-name";
import { xvHeading, xvMarks } from "../src/share/rules";
import { xvMoveNoOverwrite, xvRealMoveFs } from "../src/worker/move";

const FOLDER = "\\\\10.1.1.20\\fin_data\\EXPORT FOR YOUTUBE\\2026\\December\\01 December\\convert 12 pm to ----";

describe("xvDoneName", () => {
  it("is X_Done_ and line 1 of the caption, a bar written as two spaces, the file's own ending kept", () => {
    expect(xvDoneName("ACB Trap के ASI को | रिश्वत लेते किया ट्रैप | Banswara News", ".mp4", FOLDER)).toBe("X_Done_ACB Trap के ASI को  रिश्वत लेते किया ट्रैप  Banswara News.mp4");
    expect(xvDoneName("जयपुर में आग\n#FINVideo", ".MPG", FOLDER)).toBe("X_Done_जयपुर में आग #FINVideo.MPG");
  });

  it("puts a space for every character Windows will not take, and ends in no dot or space", () => {
    const name = xvDoneName('CM बोले: "विकास" क्या? <हाँ> 1/2 *अब* \\ फिर...  ', ".mp4", FOLDER)!;
    expect(name).toBe("X_Done_CM बोले विकास क्या हाँ 1 2 अब फिर.mp4");
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });

  it("reads back from the share as done, with the same heading", () => {
    const caption = "भोपाल में कैबिनेट मीटिंग, मुख्यमंत्री ने की अध्यक्षता | Bhopal News";
    const name = xvDoneName(caption, ".mp4", FOLDER)!;
    expect([xvMarks(name).done, xvMarks(name).picked, xvHeading(name)]).toEqual([true, true, caption]);
  });

  it("is cut at a word so the whole path stays short enough for Windows, with room for a number", () => {
    const caption = Array.from({ length: 60 }, (_, i) => `शब्द${i}`).join(" ");
    const name = xvDoneName(caption, ".mp4", FOLDER)!;
    expect(`${FOLDER}\\${name}`.length).toBeLessThanOrEqual(XV_MAX_PATH - 5);
    expect(caption.startsWith(name.slice("X_Done_".length, -4))).toBe(true);
    expect(caption.split(" ")).toContain(name.slice(0, -4).split(" ").at(-1));
    expect(name.length).toBeLessThanOrEqual(255);
  });

  it("is nothing when the caption leaves no name, or the folder leaves no room", () => {
    expect(xvDoneName("  ??? | ::: ", ".mp4", FOLDER)).toBeNull();
    expect(xvDoneName("जयपुर", ".mp4", "x".repeat(XV_MAX_PATH))).toBeNull();
  });
});

describe("xvMoveNoOverwrite (real files)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fsp.mkdtemp(join(tmpdir(), "xv-move-"));
  });
  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });
  const put = (name: string, text: string) => fsp.writeFile(join(dir, name), text);
  const names = async () => (await fsp.readdir(dir)).sort();
  const read = (name: string) => fsp.readFile(join(dir, name), "utf8");

  it("renames with the contents, size and modified time as they were; files beside it stay", async () => {
    await put("x...jaipur.mpg", "VIDEO-BYTES");
    await put("x...jaipur.mpg.ese2", "index");
    const before = await fsp.stat(join(dir, "x...jaipur.mpg"));
    expect(await xvMoveNoOverwrite(dir, "x...jaipur.mpg", "X_Done_जयपुर में आग.mpg")).toBe("X_Done_जयपुर में आग.mpg");
    expect(await names()).toEqual(["X_Done_जयपुर में आग.mpg", "x...jaipur.mpg.ese2"]);
    const after = await fsp.stat(join(dir, "X_Done_जयपुर में आग.mpg"));
    expect([await read("X_Done_जयपुर में आग.mpg"), after.size, after.mtimeMs]).toEqual(["VIDEO-BYTES", before.size, before.mtimeMs]);
  });

  it("never writes over a file that is there: it takes the next number", async () => {
    await put("a.mp4", "mine");
    await put("X_Done_खबर.mp4", "someone else's");
    await put("x_done_खबर (2).mp4", "another, in other letters' case");
    expect(await xvMoveNoOverwrite(dir, "a.mp4", "X_Done_खबर.mp4")).toBe("X_Done_खबर (3).mp4");
    expect([await read("X_Done_खबर.mp4"), await read("x_done_खबर (2).mp4"), await read("X_Done_खबर (3).mp4")]).toEqual(["someone else's", "another, in other letters' case", "mine"]);
  });

  it("leaves the video as it was, and nothing behind, when the rename is refused (open in another program)", async () => {
    await put("a.mp4", "mine");
    const busy = { ...xvRealMoveFs, rename: () => Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) };
    await expect(xvMoveNoOverwrite(dir, "a.mp4", "X_Done_खबर.mp4", busy)).rejects.toMatchObject({ code: "EBUSY" });
    expect(await names()).toEqual(["a.mp4"]);
    expect(await read("a.mp4")).toBe("mine");
  });

  it("makes nothing when the video is not there", async () => {
    await expect(xvMoveNoOverwrite(dir, "gone.mp4", "X_Done_खबर.mp4")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await names()).toEqual([]);
  });
});
