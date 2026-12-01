// Which step a clip goes to next (README §3): probe, then read when speech is on, then the screen read for its
// headline when the file's name holds none, then the desk. Pure.

import type { XvClipRow, XvStep } from "../db/schema";

export type XvNextStep = (clip: Pick<XvClipRow, "heading">) => XvStep | null;

/** Nothing is read from a video whose name is its caption */
export const xvNeedsReading = (clip: Pick<XvClipRow, "heading">): boolean => !clip.heading;

export function xvNextSteps(opts: { speech: boolean; headline: boolean }): { afterProbe: XvNextStep; afterRead: XvNextStep } {
  const afterRead: XvNextStep = (clip) => (opts.headline && xvNeedsReading(clip) ? "headline" : null);
  return { afterProbe: (clip) => (opts.speech && xvNeedsReading(clip) ? "read" : afterRead(clip)), afterRead };
}
