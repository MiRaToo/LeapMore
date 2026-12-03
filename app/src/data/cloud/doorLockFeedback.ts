import type { ControlResult } from './controlReceipts.ts';

const receiptTimes = [500, 1_500, 3_000, 5_000, 8_000, 12_000, 17_000, 22_000];
const stateTimes = [1_200, 4_000, 8_000, 15_000, 21_000];
export const doorLockPanelWaitMs = 6_000;
export const doorLockWaitMs = 25_000;
export const doorLockSendWaitMs = 30_000;

type Result = ControlResult | 'observed' | 'cancelled';
type Read = (signal: AbortSignal) => Promise<Exclude<Result, 'cancelled'>>;

export function waitForDoorLock(signal: AbortSignal, readReceipt: Read | undefined, readState: Read): Promise<Result> {
  if (signal.aborted) return Promise.resolve('cancelled');
  const startedAt = Date.now();
  return new Promise(resolve => {
    const stop = new AbortController();
    const waitUntil = (offset: number) => new Promise<void>(resume => {
      const finish = () => { clearTimeout(timer); stop.signal.removeEventListener('abort', finish); resume(); };
      const timer = setTimeout(finish, Math.max(0, offset - (Date.now() - startedAt)));
      stop.signal.addEventListener('abort', finish, { once: true });
    });
    const finish = (result: Result) => {
      if (stop.signal.aborted) return;
      clearTimeout(deadline);
      signal.removeEventListener('abort', cancel);
      stop.abort();
      resolve(result);
    };
    const cancel = () => finish('cancelled');
    const deadline = setTimeout(() => finish('pending'), doorLockWaitMs);
    signal.addEventListener('abort', cancel, { once: true });

    async function poll(times: number[], read: Read) {
      for (const [index, offset] of times.entries()) {
        await waitUntil(offset);
        if (stop.signal.aborted || Date.now() - startedAt >= doorLockWaitMs) return;
        // A slow request can cross several ticks. Skip missed ticks instead of catching up in a burst.
        if (Date.now() - startedAt >= (times[index + 1] ?? doorLockWaitMs)) continue;
        const result = await read(stop.signal).catch(() => 'pending' as const);
        if (stop.signal.aborted) return;
        if (Date.now() - startedAt >= doorLockWaitMs) { finish('pending'); return; }
        if (result !== 'pending') { finish(result); return; }
      }
    }

    if (readReceipt) void poll(receiptTimes, readReceipt);
    void poll(stateTimes, readState);
  });
}
