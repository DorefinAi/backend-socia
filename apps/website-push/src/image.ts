// Reads a card's real type and size from its bytes, and removes what must not go public: an operator can upload
// any JPEG or PNG as a card, and a photo can carry its GPS position, camera and owner name. Pure.

import type { PushImage } from "./mapping.js";

export type CleanImage = Pick<PushImage, "extension" | "contentType" | "width" | "height"> & { bytes: Buffer };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG chunks that draw the picture. Everything else (text, EXIF, timestamps) is left out. */
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "pHYs", "bKGD", "cICP"]);

/** null when the bytes are not a JPEG or PNG we can read */
export function cleanImage(input: Buffer): CleanImage | null {
  if (input.subarray(0, 8).equals(PNG_SIGNATURE)) return cleanPng(input);
  if (input[0] === 0xff && input[1] === 0xd8) return cleanJpeg(input);
  return null;
}

function cleanPng(input: Buffer): CleanImage | null {
  const out: Buffer[] = [PNG_SIGNATURE];
  let size: { width: number; height: number } | null = null;
  for (let at = 8; at + 12 <= input.length; ) {
    const length = input.readUInt32BE(at);
    const type = input.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > input.length || (type === "IEND" && length !== 0)) return null;
    if (type === "IHDR" && length >= 8) size = { width: input.readUInt32BE(at + 8), height: input.readUInt32BE(at + 12) };
    if (PNG_KEEP.has(type)) out.push(input.subarray(at, end));
    if (type === "IEND") return size && size.width && size.height ? { bytes: Buffer.concat(out), extension: "png", contentType: "image/png", ...size } : null;
    at = end;
  }
  return null;
}

/** The EXIF "which way up" value (1 to 8), the one thing kept from EXIF so a phone photo is not shown sideways */
function orientationOf(app1: Buffer): number {
  if (app1.toString("latin1", 0, 6) !== "Exif\0\0") return 1;
  const tiff = app1.subarray(6);
  const little = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (o: number) => (o + 2 <= tiff.length ? (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o)) : 0);
  const u32 = (o: number) => (o + 4 <= tiff.length ? (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o)) : 0);
  const ifd = u32(4);
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) break; // the count claims more than the segment holds
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** A new APP1 segment that says only which way up the picture is */
function orientationSegment(value: number): Buffer {
  return Buffer.from([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1, "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF header
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, value, 0x00, 0x00, // one entry
    0x00, 0x00, 0x00, 0x00,
  ]);
}

/** The only JPEG parts copied: frame headers and the tables and scans that draw the picture */
const isFrame = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
const DRAWING = new Set([0xc4, 0xcc, 0xda, 0xdb, 0xdc, 0xdd]);

/** The segment to copy for this marker, or null to drop it (EXIF, XMP, comments, thumbnails, anything unknown) */
function keptSegment(marker: number, segment: Buffer): Buffer | null {
  const data = segment.subarray(4);
  if (isFrame(marker) || DRAWING.has(marker)) return segment;
  if (marker === 0xe0 && data.length >= 14 && data.toString("latin1", 0, 5) === "JFIF\0") {
    // The fixed header only, with the thumbnail size set to nothing
    return Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x10]), data.subarray(0, 12), Buffer.from([0, 0])]);
  }
  if (marker === 0xee && data.length >= 12 && data.toString("latin1", 0, 5) === "Adobe") {
    return Buffer.concat([Buffer.from([0xff, 0xee, 0x00, 0x0e]), data.subarray(0, 12)]);
  }
  // The colour profile, kept so colours do not shift
  if (marker === 0xe2 && data.toString("latin1", 0, 12) === "ICC_PROFILE\0") return segment;
  return null;
}

function cleanJpeg(input: Buffer): CleanImage | null {
  const out: Buffer[] = [input.subarray(0, 2)];
  let size: { width: number; height: number } | null = null;
  let orientation = 1;
  let exifSeen = false;
  let at = 2;
  while (at + 2 <= input.length) {
    if (input[at] !== 0xff) return null;
    const marker = input[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9) {
      // End of the picture. Anything after it (extra embedded photos) is dropped.
      if (!size?.width || !size.height) return null;
      out.push(input.subarray(at, at + 2));
      // After the JFIF header, which must stay first
      if (orientation !== 1) out.splice(out[1]?.[1] === 0xe0 ? 2 : 1, 0, orientationSegment(orientation));
      const turned = orientation >= 5;
      return {
        bytes: Buffer.concat(out),
        extension: "jpg",
        contentType: "image/jpeg",
        width: turned ? size.height : size.width,
        height: turned ? size.width : size.height,
      };
    }
    // Markers with no length of their own
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (at + 4 > input.length) return null;
    const length = input.readUInt16BE(at + 2);
    let end = at + 2 + length;
    if (length < 2 || end > input.length) return null;
    const data = input.subarray(at + 4, end);

    if (isFrame(marker) && data.length >= 5) size = { height: data.readUInt16BE(1), width: data.readUInt16BE(3) };
    // Only the first EXIF block is read
    if (marker === 0xe1 && !exifSeen && data.toString("latin1", 0, 6) === "Exif\0\0") {
      exifSeen = true;
      orientation = orientationOf(data);
    }
    const header = keptSegment(marker, input.subarray(at, end));
    const scanStart = end;

    if (marker === 0xda) {
      // The compressed picture follows the scan header: it runs to the next real marker
      while (end + 1 < input.length) {
        const next = input[end + 1]!;
        if (input[end] === 0xff && next !== 0x00 && !(next >= 0xd0 && next <= 0xd7)) break;
        end += 1;
      }
    }
    if (header) out.push(header);
    if (end > scanStart) out.push(input.subarray(scanStart, end));
    at = end;
  }
  return null;
}
