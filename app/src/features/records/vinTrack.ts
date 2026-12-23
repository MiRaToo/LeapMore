import { queryOptions } from '@tanstack/react-query';
import type { Trip } from '../../data/ha/measurements';
import { readVinTrack, type VinTrack } from '../../data/vinHistory';

export function vinTrackQuery(track: VinTrack | undefined, trip: Trip | undefined, mode: 'detail' | 'preview' | 'export') {
  return queryOptions({
    queryKey: ['vin-track', track, trip?.startedAt, trip?.endedAt, mode],
    enabled: !!track && !!trip, networkMode: 'always', gcTime: 0, staleTime: Infinity, retry: false,
    queryFn: () => track && trip ? readVinTrack(track, trip, mode === 'preview', mode !== 'export') : [],
  });
}
