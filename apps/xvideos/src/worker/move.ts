// X Videos: the one write to the video share, renaming a posted video inside its own folder. It never writes over a
// file: on Windows a rename replaces a file of the same name, so the new name is first taken by creating it empty (which
// fails when anything has it), and only that empty file of ours is replaced.

import { promises as fsp } from "node:fs";
import { extname, join } from "node:path";

export interface XvMoveFs {
  /** Creates `path` empty; fails with EEXIST when it is there */
  claim: (path: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  stat: (path: string) => Promise<{ size: number }>;
  unlink: (path: string) => Promise<void>;
}

export const xvRealMoveFs: XvMoveFs = {
  claim: async (path) => {
    await (await fsp.open(path, "wx")).close();
  },
  rename: (from, to) => fsp.rename(from, to),
  stat: (path) => fsp.stat(path),
  unlink: (path) => fsp.unlink(path),
};

const MAX_NUMBER = 99;

/**
 * Renames `from` to `to` in `folder`, as "name (2).ext", "(3)"… when taken; returns the name it got. Throws the file
 * system's error (ENOENT: the video is not there; EBUSY / EPERM: another program holds it) with nothing changed.
 */
export async function xvMoveNoOverwrite(folder: string, from: string, to: string, fs: XvMoveFs = xvRealMoveFs): Promise<string> {
  const source = join(folder, from);
  await fs.stat(source);
  const ext = extname(to);
  const stem = to.slice(0, to.length - ext.length);
  for (let n = 1; n <= MAX_NUMBER; n++) {
    const name = n === 1 ? to : `${stem} (${n})${ext}`;
    const target = join(folder, name);
    try {
      await fs.claim(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    try {
      await fs.rename(source, target);
      return name;
    } catch (err) {
      // Our empty placeholder goes; anything with contents is not ours to remove
      await fs
        .stat(target)
        .then((s) => (s.size === 0 ? fs.unlink(target) : undefined))
        .catch(() => undefined);
      throw err;
    }
  }
  throw Object.assign(new Error(`every name like ${to} is taken`), { code: "EEXIST" });
}
