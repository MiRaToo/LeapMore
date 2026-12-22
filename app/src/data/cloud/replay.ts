import type { Frame } from '../ha/measurements.ts';

type Run<T> = { input: Frame[]; output: T[] };

// A recorder calls this only at a closed boundary where the *entire* state
// needed to continue is known from the anchor frame. Never cache a live tail,
// a clock-dependent result, or a partial state spanning a recording boundary.
// Frames are immutable. Check every reference so backfills and replacements
// replay the changed window, even when the start and end timestamps match.
export function closedRuns<T>() {
  const runs = new WeakMap<Frame, Run<T>>();
  return (frames: Frame[], output: T[]) => {
    let start = -1, offset = 0;
    return (at: number) => {
      if (start >= 0 && at - start < 128 && !runs.has(frames[at])) return at;
      if (start >= 0) {
        runs.set(frames[start], { input: frames.slice(start + 1, at + 1), output: output.slice(offset) });
      }
      for (;;) {
        const run = runs.get(frames[at]);
        if (!run) break;
        if (!run.input.every((frame, index) => frames[at + 1 + index] === frame)) {
          runs.delete(frames[at]);
          break;
        }
        for (const row of run.output) output.push(row);
        at += run.input.length;
      }
      start = at;
      offset = output.length;
      return at;
    };
  };
}
