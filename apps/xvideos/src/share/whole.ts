// X Videos: has a video finished arriving on the share? A copy can pause for any length of time, so an unchanged size
// and time do not say. An MP4 does: it is a row of boxes, each saying its own length, and a finished one has its index
// (moov) and its picture and sound (mdat) with the last box ending exactly where the file ends. Only the boxes' first
// bytes are read. Pure, apart from the `read` it is given.
//
// Not caught: a copy that sets the full size first and has the index at the front, or a fragmented MP4 cut between two
// fragments (neither seen on the share: 616 finished files and the growing copies of 1 Dec 2026 were all plain MP4).

/** The types made of MP4 boxes; .mpg and .mkv cannot be checked this way */
const BOXED = [".mp4", ".mov", ".m4v"];
/** More top-level boxes than any plain MP4 has: past this the file is not read further */
const MAX_BOXES = 1000;

export const xvCanCheckWhole = (fileName: string): boolean => BOXED.some((ext) => fileName.toLowerCase().endsWith(ext));

/** Whether an MP4 of `size` bytes is whole; `read` answers up to `length` bytes from `at` */
export async function xvMp4Whole(size: number, read: (at: number, length: number) => Promise<Buffer>): Promise<boolean> {
  const found = new Set<string>();
  let at = 0;
  for (let i = 0; i < MAX_BOXES && at < size; i++) {
    const head = await read(at, 16);
    if (head.length < 8) return false;
    const type = head.toString("latin1", 4, 8);
    // Room kept but not written yet reads as zeros: not a box
    if (!/^[\x20-\x7e]{4}$/.test(type)) return false;
    let length = head.readUInt32BE(0);
    let header = 8;
    if (length === 1) {
      // A box over 4 GB: its length follows, in 8 bytes
      if (head.length < 16) return false;
      length = Number(head.readBigUInt64BE(8));
      header = 16;
    }
    // 0 means "to the end of the file", which a writer sets before it knows the length
    if (length < header) return false;
    found.add(type);
    at += length;
  }
  return at === size && found.has("moov") && found.has("mdat");
}
