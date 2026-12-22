import type { QueryClient } from '@tanstack/react-query';
import { matchesReportedCommand, type RemoteCommand } from '../cloud/remote.ts';
import type { CarState } from '../types';
import type { BackendState } from './protocol';

type Submission = { vehicleId: string; before: CarState; sentAt: number };

export function freshCommandReport(receipt: Submission, frame?: BackendState): frame is BackendState {
  return !!frame && receipt.vehicleId === receipt.before.vehicleId && frame.vehicleId === receipt.vehicleId &&
    frame.controlAllowed === true && frame.freshness === 'fresh' && frame.reportedAt != null &&
    frame.reportedAt >= receipt.sentAt && frame.reportedAt > (receipt.before.reportedAt ?? 0);
}

// Subscribe only while this operation owns the session. Foreground polling may
// complete during submit. Check the raw, winning cache entry both on attach
// and on success, never the optimistic display state or an in-flight response.
export function watchCommandReport(client: QueryClient, cloudKey: string, current: () => boolean,
  command: RemoteCommand, receipt: Submission) {
  return (signal: AbortSignal, observed: () => void) => {
    if (signal.aborted) return;
    const check = () => {
      if (signal.aborted || !current()) return;
      const frame = client.getQueryData<BackendState>(['cloud', 'state', cloudKey]);
      if (freshCommandReport(receipt, frame) && matchesReportedCommand(command, receipt.before, frame, receipt.sentAt)) observed();
    };
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      const key = event.query.queryKey;
      if (key.length === 3 && key[0] === 'cloud' && key[1] === 'state' && key[2] === cloudKey) check();
    });
    signal.addEventListener('abort', unsubscribe, { once: true });
    check();
  };
}
