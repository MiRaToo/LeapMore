import type { ControlResult } from './controlReceipts.ts';

const receiptTimes = [0, 1_500, 3_000, 5_000, 8_000, 12_000, 17_000, 22_000];
const onlineReceiptTimes = [0, 1_000, 2_000, 3_000, 4_000];
const wakeReceiptTimes = [0, 2_000, 4_000, 6_000, 8_000, 10_000, 12_000, 14_000, 16_000, 18_000];
const stateTimes = [1_200, 4_000, 8_000, 15_000, 21_000];
// After a parked vehicle wakes, the report may arrive later than an online
// delivery hint suggests. Keep listening without submitting the command again.
const backendReceiptTimes = [0, 1_000, 2_500, 4_000, 6_000, 8_000, 10_000, 13_000, 17_000, 22_000];
const backendStateTimes = [1_200, 4_000, 7_500, 10_500, 15_000, 21_000];
export const doorLockPanelWaitMs = 6_000;
export const controlWaitMs = 25_000;
export const doorLockSendWaitMs = 30_000;

type Result = ControlResult | 'observed' | 'cancelled';
type Read = (signal: AbortSignal) => Promise<Exclude<Result, 'cancelled'>>;
type FeedbackOptions = {
  watchReport?: (signal: AbortSignal, observed: () => void) => void;
  backendLock?: boolean;
};

export function waitForControlFeedback(signal: AbortSignal, readReceipt: Read | undefined, readState: Read,
  sendType?: string, { watchReport, backendLock }: FeedbackOptions = {}): Promise<Result> {
  if (signal.aborted) return Promise.resolve('cancelled');
  const limit = backendLock || sendType === undefined ? controlWaitMs : sendType === '0' ? 5_000 : 20_000;
  const receiptSchedule = backendLock ? backendReceiptTimes :
    sendType === undefined ? receiptTimes : sendType === '0' ? onlineReceiptTimes : wakeReceiptTimes;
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
    const deadline = setTimeout(() => finish('pending'), limit);
    signal.addEventListener('abort', cancel, { once: true });
    watchReport?.(stop.signal, () => finish(Date.now() - startedAt < limit ? 'observed' : 'pending'));
    if (stop.signal.aborted) return;

    async function poll(times: number[], read: Read) {
      for (const [index, offset] of times.entries()) {
        await waitUntil(offset);
        if (stop.signal.aborted || Date.now() - startedAt >= limit) return;
        // A slow request can cross several ticks. Skip missed ticks instead of catching up in a burst.
        if (Date.now() - startedAt >= (times[index + 1] ?? limit)) continue;
        const result = await read(stop.signal).catch(() => 'pending' as const);
        if (stop.signal.aborted) return;
        if (Date.now() - startedAt >= limit) { finish('pending'); return; }
        if (result !== 'pending') { finish(result); return; }
      }
    }

    if (readReceipt) void poll(receiptSchedule, readReceipt);
    void poll(backendLock ? backendStateTimes : stateTimes.filter(offset => offset < limit), readState);
  });
}
