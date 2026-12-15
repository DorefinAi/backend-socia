// The timer around pushTick. Its rules:
//   - a pass that did work runs again straight away; an idle pass waits POLL_SECONDS
//   - an error waits longer each time (doubling, capped at 60 s) and never stops the loop
//   - stop() takes no new pass, wakes the timer, and waits for the pass in flight to finish
// It follows the same shape as apps/worker/src/loop.ts (copied, not imported, so this folder stands alone).

export interface LoopOptions {
  /** One pass. Returns true when it did work, so the loop goes straight on. */
  tick: () => Promise<boolean>;
  idleMs: number;
  onError: (err: unknown, failures: number) => void;
}

export interface RunningLoop {
  stop(): Promise<void>;
}

export const MAX_BACKOFF_MS = 60_000;

export function startLoop(opts: LoopOptions): RunningLoop {
  let running = true;
  let inflight: Promise<unknown> | null = null;
  let wakeTimer: (() => void) | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        if (wakeTimer === done) wakeTimer = null;
        resolve();
      }
      wakeTimer = done;
    });

  const run = async () => {
    let failures = 0;
    while (running) {
      const pass = opts.tick();
      inflight = pass;
      try {
        const busy = await pass;
        failures = 0;
        if (!busy && running) await sleep(opts.idleMs);
      } catch (err) {
        failures += 1;
        opts.onError(err, failures);
        if (running) await sleep(Math.min(opts.idleMs * 2 ** failures, MAX_BACKOFF_MS));
      } finally {
        inflight = null;
      }
    }
  };
  void run();

  return {
    async stop() {
      running = false;
      wakeTimer?.();
      while (inflight) await inflight.catch(() => undefined);
    },
  };
}
