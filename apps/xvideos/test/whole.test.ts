import { describe, expect, it } from "vitest";
import { xvMp4Whole } from "../src/share/whole";

/** A top-level MP4 box: its declared length, its type, and as many body bytes */
const box = (type: string, body = 8) => {
  const b = Buffer.alloc(8 + body, 1);
  b.writeUInt32BE(8 + body, 0);
  b.write(type, 4, "latin1");
  return b;
};
/** The same with a 64-bit length, as large files have */
const largeBox = (type: string, body = 8) => {
  const b = Buffer.alloc(16 + body, 1);
  b.writeUInt32BE(1, 0);
  b.write(type, 4, "latin1");
  b.writeBigUInt64BE(BigInt(16 + body), 8);
  return b;
};
const whole = (file: Buffer) => xvMp4Whole(file.length, async (at, length) => file.subarray(at, at + length));

describe("xvMp4Whole", () => {
  const ftyp = box("ftyp");
  const moov = box("moov", 40);
  const mdat = box("mdat", 400);

  it("passes a finished file, with its index at the end or at the start, also with large boxes", async () => {
    expect(await whole(Buffer.concat([ftyp, box("free", 0), mdat, moov]))).toBe(true);
    expect(await whole(Buffer.concat([ftyp, moov, mdat]))).toBe(true);
    expect(await whole(Buffer.concat([ftyp, largeBox("mdat", 300), moov, box("uuid", 16)]))).toBe(true);
  });

  it("fails a file cut short anywhere, with its index at the end or at the start", async () => {
    for (const file of [Buffer.concat([ftyp, mdat, moov]), Buffer.concat([ftyp, moov, mdat])]) {
      for (const cut of [0, 4, ftyp.length, ftyp.length + 8, file.length - 100, file.length - 1]) {
        expect(await whole(file.subarray(0, cut))).toBe(false);
      }
    }
  });

  it("fails a file still being written: no index yet, an open-ended box, room kept but not filled, or not an MP4", async () => {
    expect(await whole(Buffer.concat([ftyp, mdat]))).toBe(false);
    const open = Buffer.from(mdat);
    open.writeUInt32BE(0, 0);
    expect(await whole(Buffer.concat([ftyp, moov, open]))).toBe(false);
    expect(await whole(Buffer.concat([ftyp, mdat, Buffer.alloc(moov.length)]))).toBe(false);
    expect(await whole(Buffer.alloc(4096))).toBe(false);
    const tiny = Buffer.from(moov);
    tiny.writeUInt32BE(3, 0);
    expect(await whole(Buffer.concat([ftyp, tiny, mdat]))).toBe(false);
  });
});
