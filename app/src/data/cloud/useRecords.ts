import { noteRecording, recordingScope, recordingJournalScope } from '../recordingDiagnostics';
import { hasBackgroundRecorder, recorder } from '../../platform/recorder';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { readDataset, updateDataset } from '../localDatabase';
import { CloudFrameStore } from './frameStore';
import type { CarState, Powertrain } from '../types';
import type { Charge, Frame } from '../ha/measurements';
import { liveTripReplay, numberOf, withChargePositions } from '../ha/measurements';
import { mapState, type LiveVehicleClient } from './LiveClient';
import { cloudFrame, dayStart, frameWithoutLocation, RepeatedReportParking } from './records';
import { backendRecordingState } from '../backend/protocol';
import { reconcileCharges, liveChargeReplay } from './charges';
import type { VehicleEnergySettings } from '../vehicleEnergy';

import { FrameQueue } from './frameQueue';

const empty: Frame[] = [];
const chargeCacheTime = 6 * 60 * 60_000;
type ChargeCache = { at: number; rows: Charge[] };

export function useCloudRecords(key: string, vehicle: string, client: Pick<LiveVehicleClient, 'getCharges'> | null,
  recording: boolean, location: boolean, state: CarState | undefined, settings: VehicleEnergySettings, observedAt: number, manualTrips = false, nativeSampling = false, pollIntervalMs?: number, vin = '', powertrain?: Powertrain, c10 = false) {
  const readable = !!key;
  const queries = useQueryClient();
  const frameKey = 'cloud-frames:' + key;
  const frameStore = useMemo(() => new CloudFrameStore(frameKey), [frameKey]);
  const chargeKey = 'cloud-charges:' + key;
  const [saved, setSaved] = useState<{ key: string; frames: Frame[] }>();
  const [issue, setIssue] = useState('');
  const writing = useRef(Promise.resolve());
  const blocked = useMemo(() => ({ current: false }), [frameKey]);
  const parking = useMemo(() => new RepeatedReportParking(), [frameKey, recording]);

  // Tie each callback to one committed grant. A later visit to the same
  // vehicle must never revive a queued callback from an earlier account.
  const owner = useMemo<{ signal?: AbortSignal }>(() => ({}), [frameKey, vehicle, vin, location]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    owner.signal = controller.signal;
    return () => controller.abort();
  }, [owner]);

  const importFrames = useCallback((batch: Frame[]) => {
    const signal = owner.signal;
    const commit = writing.current.catch(() => {}).then(async () => {
      if (!readable || !signal || blocked.current) throw new Error('记录范围已变更');
      signal.throwIfAborted();
      const frames = await frameStore.append(location ? batch : batch.map(frameWithoutLocation), signal);
      // The journal can retry an interrupted import, even if cancellation
      // arrived after commit but before we could acknowledge its cursor.
      signal.throwIfAborted();
      if (!blocked.current) setSaved({ key: frameKey, frames });
    });
    writing.current = commit;
    return commit;
  }, [owner, readable, location, frameKey, frameStore]);

  // A settings change should not recreate the write queue while it has unflushed frames.
  const rangePolicy = useRef({ powertrain, c10 });
  useLayoutEffect(() => { rangePolicy.current = { powertrain, c10 }; }, [powertrain, c10]);
  const queue = useMemo(() => {
    const android = hasBackgroundRecorder() && !!key;
    const scope = recordingJournalScope(key, vin);
    return new FrameQueue(async batch => {
      await importFrames(batch);
      if (android) for (const frame of batch) noteRecording(key,
        frame.data.charge === 'charging' ? ['committed', 'chargingCommitted'] : ['committed']);
    }, android ? {
      stage: frames => recorder.stage({ scope, frames }),
      batch: async () => {
        const batch = await recorder.batch({ scope });
        const frames = batch.rows.flatMap(row => {
          if ('frame' in row) return [row.frame];
          if (key.startsWith('backend:') && row.state?.mileageAllowed !== true) return [];
          const state = key.startsWith('backend:') ? backendRecordingState(row.state, vehicle, location) :
            mapState(vehicle, vin, row.payload, row.t03);
          if (state.vehicleId !== vehicle) return [];
          const frame = cloudFrame(state, location, row.received, row.delay, rangePolicy.current.powertrain, rangePolicy.current.c10);
          return frame ? [frame] : [];
        });
        return { cursor: batch.cursor, frames };
      },
      ack: cursor => recorder.ack({ scope, cursor }),
    } : undefined);
  }, [key, vehicle, vin, location, importFrames]);
  const [writeIssue, setWriteIssue] = useState('');
  const flush = useRef<() => void>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout>;
    const drain = () => {
      if (!live || blocked.current) return;
      clearTimeout(retry);
      void queue.flush().then(() => { if (live) setWriteIssue(''); }).catch(error => {
        if (!live || blocked.current) return;
        setWriteIssue('本机采样尚未导入，稍后自动重试。');
        if (hasBackgroundRecorder()) noteRecording(key, ['writeFailed'], { error });
        clearTimeout(retry);
        retry = setTimeout(drain, 5000);
      });
    };
    setWriteIssue('');
    flush.current = drain;
    drain();
    const wake = () => { if (!document.hidden) drain(); };
    document.addEventListener('visibilitychange', wake);
    const listener = hasBackgroundRecorder() && recorder.addListener('sample', event => {
      if (event.scope === recordingScope(key)) wake();
    });
    return () => {
      live = false;
      flush.current = undefined;
      clearTimeout(retry);
      document.removeEventListener('visibilitychange', wake);
      if (listener) void listener.then(l => l.remove()).catch(() => {});
    };
  }, [key, queue]);
  useEffect(() => {
    if (!readable) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    blocked.current = false;
    setIssue('');
    async function restore() {
      await writing.current.catch(() => {});
      if (!current || blocked.current) return;
      try {
        const frames = await frameStore.read();
        if (!current || blocked.current) return;
        setSaved(previous => previous?.key === frameKey ? previous : { key: frameKey, frames: frames ?? empty });
        setIssue('');
        if (retry !== undefined && hasBackgroundRecorder()) noteRecording(key, ['storageRestored']);
      } catch (error) {
        if (!current || blocked.current) return;
        setIssue('无法读取本机车况采样，稍后自动重试。');
        if (hasBackgroundRecorder()) noteRecording(key, ['storageReadFailed'], { error });
        retry = setTimeout(restore, 30_000);
      }
    }
    void restore();
    return () => { current = false; clearTimeout(retry); };
  }, [readable, key, frameKey, frameStore]);

  useEffect(() => {
    if (!recording || nativeSampling || blocked.current || !state || state.vehicleId !== vehicle) return;
    const report = cloudFrame(state, location && (!manualTrips || state.charging === 'charging'), Date.now(), pollIntervalMs, powertrain, c10);
    if (!report) return;
    const frame = !manualTrips && parking.observe(report, observedAt) || report;
    if (manualTrips) frame.chargeOnly = true;
    if (queue.offer(frame)) flush.current?.();
  }, [recording, frameKey, location, state, vehicle, manualTrips, nativeSampling, pollIntervalMs, observedAt, parking, queue, powertrain, c10]);

  const chargeQuery = useMemo(() => queryOptions({ queryKey: ['cloud', 'charges', key, location], staleTime: chargeCacheTime, retry: false,
    queryFn: async ({ signal }) => {
      const access = owner.signal;
      if (!access || !readable) throw new Error('记录范围已变更');
      access.throwIfAborted();
      const at = Date.now(), from = dayStart(at) - 89 * 86_400_000;
      const rows = await client!.getCharges(vehicle, signal, location).catch(error => {
        if (!signal.aborted && hasBackgroundRecorder()) noteRecording(key, ['officialFailed'], { error });
        throw error;
      });
      signal.throwIfAborted();
      if (hasBackgroundRecorder()) noteRecording(key, ['officialRead']);
      access.throwIfAborted();
      const result = await updateDataset<ChargeCache>(chargeKey, prior => ({ at, rows: [...new Map([
        ...(prior?.rows ?? []).filter(row => row.startedAt < from), ...rows,
      ].map(row => [row.id, row])).values()] }), access).catch(() => ({ rows }));
      access.throwIfAborted();
      signal.throwIfAborted();
      return result.rows;
    } }), [client, vehicle, key, location, chargeKey, owner, readable]);
  const charges = useQuery({ ...chargeQuery, enabled: recording, refetchInterval: chargeCacheTime });
  const loadCharges = useCallback(async () => {
    if (readable && client) await queries.fetchQuery(chargeQuery);
  }, [readable, client, chargeQuery, queries]);
  const cachedCharges = useQuery({ queryKey: ['cloud', 'cached-charges', key], enabled: readable, networkMode: 'always', staleTime: Infinity,
    queryFn: () => readDataset<ChargeCache>(chargeKey).then(value => value ?? null) });
  const projectFrame = useMemo(() => {
    const projected = new WeakMap<Frame, Frame>();
    return (frame: Frame) => {
      let safe = projected.get(frame);
      if (!safe) { safe = frameWithoutLocation(frame); projected.set(frame, safe); }
      return safe;
    };
  }, [frameKey, location]);
  const frames = useMemo(() => !readable || saved?.key !== frameKey ? empty :
    location ? saved.frames : saved.frames.map(projectFrame), [saved, readable, frameKey, location, projectFrame]);
  const replayCharges = useMemo(() => liveChargeReplay(settings.capacityKwh), [frameKey, location, settings.capacityKwh]);
  const replayTrips = useMemo(() => liveTripReplay(settings.capacityKwh), [frameKey, location, settings.capacityKwh]);
  const localCharges = useMemo(() => replayCharges(frames, Date.now()), [frames, replayCharges, observedAt]);
  const { latestFrame, tripFrame } = useMemo(() => {
    let latestFrame: Frame | undefined;
    for (let i = frames.length - 1; i >= 0; i--) {
      const frame = frames[i];
      if (frame.tripBoundary === 'manual') continue;
      latestFrame ??= frame;
      if (!manualTrips || !frame.chargeOnly) return { latestFrame, tripFrame: frame };
    }
    return { latestFrame, tripFrame: undefined };
  }, [frames, manualTrips]);
  const [tripClock, setTripClock] = useState(0);
  const trips = useMemo(() => replayTrips(frames, Date.now()), [frames, replayTrips, tripClock]);
  const completedTrips = useMemo(() => trips.filter(record => record.endedAt !== null), [trips]);
  const liveTripFrame = tripFrame && Date.now() - tripFrame.at <= 90_000 ? tripFrame : undefined;
  const liveFrame = latestFrame && Date.now() - latestFrame.at <= 90_000 ? latestFrame : undefined;
  const trip = trips[0];
  const expiresAt = trip?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const check = () => { if (Date.now() >= expiresAt) setTripClock(Date.now()); };
    const timer = setTimeout(check, Math.max(0, expiresAt - Date.now()));
    document.addEventListener('visibilitychange', check);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [expiresAt]);
  const activeTrip = recording && tripFrame && trip?.endedAt === null ? {
    id: trip.id,
    record: { ...trip, durationMin: (tripFrame.at - trip.startedAt) / 60_000 },
    speedKmh: numberOf(liveTripFrame?.data.speed),
    distanceKm: trip.distanceKm ?? (trip.startedAt === tripFrame.at && numberOf(tripFrame.data.odometer) !== null ? 0 : null),
  } : null;
  async function endTrip(id: string) {
    if (!tripFrame || !activeTrip || activeTrip.id !== id) return false;
    await importFrames([{ at: Math.max(Date.now(), tripFrame.at + 1), data: {}, changed: [],
      tripBoundary: 'manual', tripStartedAt: activeTrip.record.startedAt }]);
    return true;
  }
  const session = localCharges.at(-1);
  const activeCharge = recording && liveFrame?.data.charge === 'charging' && session?.active ? {
    id: session.id,
    soc: session.socEnd,
    kwh: session.kwh ?? (settings.capacityKwh !== null && session.socStart !== null && session.socStart === session.socEnd ? 0 : null),
    powerKw: session.powerTimeline?.at(-1)?.value,
  } : null;
  const official = readable ? charges.data ?? cachedCharges.data?.rows : undefined;
  const rows = useMemo<Charge[]>(() => {
    const sessions = reconcileCharges(official ?? [], localCharges, settings);
    return location ? withChargePositions(sessions, frames) : sessions.map(({ position, ...row }) => row);
  }, [official, localCharges, settings, location, frames]);
  const latestCharge = useRef({ key, state: state?.charging });
  const refetch = charges.refetch;
  useEffect(() => {
    const previous = latestCharge.current;
    latestCharge.current = { key, state: state?.charging };
    if (recording && previous.key === key && previous.state === 'charging' && state?.charging && !['unknown', 'charging'].includes(state.charging)) {
      void refetch({ cancelRefetch: false });
    }
  }, [recording, key, state?.charging, refetch]);
  async function clear() {
    const access = owner.signal;
    if (!access || access.aborted) return;
    blocked.current = true;
    await queue.reset();
    await writing.current.catch(() => {});
    try {
      if (key && hasBackgroundRecorder()) await recorder.clearScope({ scope: recordingJournalScope(key, vin) });
      if (key) await frameStore.clear([chargeKey, 'cloud-energy:' + key]);
      // The same dataset may now be viewed under a different location grant.
      // Mirror its committed clear without touching another vehicle's snapshot.
      setSaved(prior => prior?.key === frameKey ? { key: frameKey, frames: empty } : prior);
    } finally { blocked.current = false; }
  }
  return { trips: completedTrips, charges: rows, frames, activeTrip, activeCharge, endTrip, loading: readable && (cachedCharges.isLoading || charges.isFetching),
    awaitingOfficialCharges: readable && !!client && charges.isPending && !charges.isPaused,
    restoringFrames: readable && saved?.key !== frameKey && !issue && !blocked.current,
    error: charges.error, issue: writeIssue || issue, clear, importFrames, loadCharges, refreshCharges: refetch };
}
