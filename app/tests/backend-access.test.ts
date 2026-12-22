import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { backendRangeKm, backendReportTime, backendStateDelayed, capabilityKey, recheckBackendAccess, visibleCapabilities } from '../src/data/backend/access.ts';
import { backendState, backendVehicles, restrictVehicle, type BackendState } from '../src/data/backend/protocol.ts';
import type { Vehicle, Capability } from '../src/data/types.ts';
import { accessSummary, backendControlHint, capabilityGroups, vehicleAccessRows } from '../src/features/account/vehicleAccess.ts';
import { backendConnectionStatus, connectionTime } from '../src/features/account/connectionStatus.ts';

const now = 1_800_000_000_000;
const car = (control: boolean): Vehicle => ({
  id: 'car-1', vin: 'TEST001', nickname: '合成车', model: 'C10', year: 2026, source: 'live',
  grants: { control, location: false, mileage: false }, commandRights: control ? ['110'] : [],
  backendAccess: { control, media: false, bluetoothStatus: false, historyOnly: false },
});
const report = (controlAllowed: boolean): BackendState => ({
  vehicleId: 'car-1', updatedAt: now, reportedAt: now - 10, receivedAt: now, freshness: 'fresh',
  controlAllowed, locationAllowed: false, mileageAllowed: false, soc: 0, rangeKm: 302,
  locked: false, charging: 'charging', windowOpen: false, sunshadeOpen: null, trunkOpen: null,
  tirePressureKpa: [], climateOn: null, insideTempC: 0, outsideTempC: null, isDriving: false,
  fuelPercent: null, fuelRangeKm: null,
});
const capabilities = (control: boolean): Capability[] => [
  { key: 'lock', label: '车门锁', status: control ? 'available' : 'unavailable' },
];
const queryClient = () => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
const scope = 'backend:phone:car-1';
const key = ['cloud', 'state', scope];
const signal = () => new AbortController().signal;

test('pairing and previous recording health do not override live connection failures or unknown state', () => {
  const live = {
    backendInfo: { kind: 'server' as const, url: 'https://private.invalid' },
    scenario: 'normal', expired: false, vehicle: car(true), current: report(true),
    cloudDiagnostics: { listStatus: 'success', stateStatus: 'success' } as const,
    recorderCheck: { status: 'healthy' },
  };
  const status = (update: Partial<Parameters<typeof backendConnectionStatus>[0]>) => backendConnectionStatus({ ...live, ...update });
  assert.deepEqual(status({}), { label: '已连接', summary: '个人后端 · 已连接', attention: false });
  assert.equal(status({ vehicle: undefined }).label, '已配对');
  assert.equal(status({ cloudDiagnostics: { listStatus: 'pending', stateStatus: 'pending' } }).label, '正在连接');
  assert.equal(status({ scenario: 'stale' }).label, '上报延迟');
  assert.equal(status({ scenario: 'stale', current: { reportedAt: null } }).label, '待检查');
  for (const cloudDiagnostics of [{ listStatus: 'error', stateStatus: 'success' }, { listStatus: 'success', stateStatus: 'error' }] as const) {
    const failed = status({ scenario: 'stale', cloudDiagnostics });
    assert.equal(failed.label, '连接中断');
    assert.equal(failed.attention, true);
  }
  assert.equal(status({ scenario: 'offline', expired: true }).label, '需重新授权');
  assert.equal(status({ scenario: 'offline', backendIssue: 'upstream_auth' }).label, '需重新授权');
  assert.equal(status({ backendInfo: { kind: 'ha' } }).summary, 'Home Assistant · 已连接');
});

test('connection times use local seconds, include the full date before today and never fill an unknown clock', () => {
  const today = new Date(2026, 0, 1, 0, 0, 1).getTime();
  assert.equal(connectionTime(today, today), '00:00:01');
  assert.equal(connectionTime(today - 2000, today), '2025-12-31 23:59:59');
  for (const missing of [undefined, null, 0, -1, NaN, Infinity]) assert.equal(connectionTime(missing, today), '未知');
});

test('the management summary counts grants, not capabilities, and only known available features are folded', () => {
  const selected = car(true);
  const rows = vehicleAccessRows('server', selected, key => selected.grants![key]);
  assert.deepEqual(rows.map(row => row.label), ['基础车况', '远程控车', '位置与轨迹', '行程、里程与能耗', '车图与媒体', '检查蓝牙绑定资格']);
  assert.equal(accessSummary(rows), '4 项未授权');
  assert.equal(accessSummary(vehicleAccessRows('server', selected, () => true, true)), '待核实');
  assert.equal(accessSummary(vehicleAccessRows(false, selected, () => true)), '已授权 4 项');
  const available = capabilities(true);
  const limited: Capability[] = [
    { key: 'windows', label: '车窗', status: 'signal_missing', reason: '尚无上报' },
    { key: 'charge', label: '预约充电', status: 'pending' },
    { key: 'healthCharging', label: '健康充电', status: 'unsupported', reason: '车型不支持' },
  ];
  const bluetooth: Capability[] = [{ key: 'bluetooth', label: '蓝牙资格', status: 'available' }];
  assert.deepEqual(capabilityGroups([...limited, ...available, ...bluetooth]), { limited, available, bluetooth });
});

test('refresh applies grants and revocations without a new pairing, even when the car report clock does not move', async () => {
  const qc = queryClient();
  const other = ['cloud', 'state', 'direct:car-1'];
  qc.setQueryData(other, { direct: true });
  qc.setQueryData(key, report(false));
  for (const allowed of [true, false, true]) {
    const fresh = car(allowed);
    const availability = capabilityKey(scope, fresh);
    qc.setQueryData(availability, capabilities(!allowed));
    const calls: string[] = [];
    await recheckBackendAccess(qc, {
      async readState(id, force, abort) {
        assert.equal(id, fresh.id);
        assert.equal(force, false);
        assert.equal(abort?.aborted, false);
        calls.push('state');
        return report(allowed);
      },
      async getCapabilities(id) { assert.equal(id, fresh.id); calls.push('capabilities'); return capabilities(allowed); },
    }, scope, car(!allowed), [fresh], signal());
    assert.deepEqual(calls.sort(), ['capabilities', 'state']);
    const selected = restrictVehicle(fresh, qc.getQueryData<BackendState>(key));
    assert.deepEqual(selected.grants, { control: allowed, location: false, mileage: false });
    assert.deepEqual(qc.getQueryData(availability), capabilities(allowed));
    assert.deepEqual(qc.getQueryData(other), { direct: true });
  }
  assert.notDeepEqual(capabilityKey(scope, car(true)), capabilityKey(scope, car(false)));
  assert.notDeepEqual(capabilityKey(scope, car(true)), capabilityKey(scope, { ...car(true), commandRights: [] }));
  qc.clear();
});

test('delayed pre-refresh responses cannot restore control or overwrite a newer denial', async () => {
  const qc = queryClient();
  const current = car(true);
  const available = capabilityKey(scope, current);
  const pending = Promise.withResolvers<void>();
  const old = [qc.fetchQuery({ queryKey: key, queryFn: async () => { await pending.promise; return report(true); } }),
    qc.fetchQuery({ queryKey: available, queryFn: async () => { await pending.promise; return capabilities(true); } })];
  const oldDone = Promise.allSettled(old);
  await recheckBackendAccess(qc, { async readState() { return report(false); },
    async getCapabilities() { return capabilities(false); } }, scope, current, [current], signal());
  pending.resolve();
  await oldDone;
  assert.equal(restrictVehicle(current, qc.getQueryData<BackendState>(key)).grants?.control, false);
  assert.deepEqual(qc.getQueryData(available), capabilities(false));
  qc.clear();
});

test('the same paired vehicle can recover location and media independently, with an unchanged report time', async () => {
  const qc = queryClient();
  const selected = car(true);
  const other = { ...car(true), id: 'car-2', vin: 'TEST002' };
  const point = { latitude: 31, longitude: 121 };
  for (const [location, media, locationAllowed] of [
    [true, true, true], [false, true, true], [false, false, false], [true, false, false],
    [true, false, true], [true, true, true],
  ]) {
    const listed = { ...selected, grants: { ...selected.grants!, location, mileage: true },
      backendAccess: { ...selected.backendAccess!, media, bluetoothStatus: true } };
    await recheckBackendAccess(qc, {
      async readState(id, refresh) {
        assert.equal(id, listed.id);
        assert.equal(refresh, false);
        return backendState({ ...report(true), ...point, mileageAllowed: true, locationAllowed }, listed);
      },
      async getCapabilities() { return capabilities(true); },
    }, scope, selected, backendVehicles([other, listed]), signal());
    const frame = qc.getQueryData<BackendState>(key)!;
    const effective = restrictVehicle(listed, frame);
    const granted = vehicleAccessRows(true, effective, name => effective.grants![name]).filter(row => row.granted);
    const canLocate = location && locationAllowed;
    assert.deepEqual(granted.map(row => row.key), ['state', 'control', ...(canLocate ? ['location'] : []),
      'mileage', ...(media ? ['media'] : []), 'bluetoothStatus']);
    assert.equal(frame.latitude, canLocate ? point.latitude : null);
    assert.equal(frame.longitude, canLocate ? point.longitude : null);
  }
  qc.clear();
});

test('a missing, mismatched, expired or records-only vehicle does not trigger a control-context read', async () => {
  const qc = queryClient();
  const selected = car(true);
  const mock = { async readState(): Promise<never> { throw Error('unexpected state'); },
    async getCapabilities(): Promise<never> { throw Error('unexpected capabilities'); } };
  for (const list of [[], [{ ...selected, id: 'different' }], [{ ...selected, vin: 'OTHER' }],
    [{ ...selected, shared: true, shareExpiresAt: 1 }],
    [{ ...car(false), backendAccess: { media: false, bluetoothStatus: false, historyOnly: true } }]]) {
    await recheckBackendAccess(qc, mock, scope, selected, list, signal());
  }
  await assert.rejects(recheckBackendAccess(qc, mock, scope, selected, [selected], AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(qc.getQueryCache().getAll().length, 0);
  qc.clear();
});

test('a partial refresh still enforces a live denial and never reports a failed capability read as success', async () => {
  const qc = queryClient();
  const selected = car(true);
  qc.setQueryData(key, report(true));
  const available = capabilityKey(scope, selected);
  qc.setQueryData(available, capabilities(true));
  await assert.rejects(recheckBackendAccess(qc, { async readState() { return report(false); },
    async getCapabilities() { throw Error('offline'); } }, scope, selected, [selected], signal()), /offline/);
  assert.equal(qc.getQueryState(available)?.status, 'error');
  assert.equal(restrictVehicle(selected, qc.getQueryData<BackendState>(key)).grants?.control, false);
  qc.clear();
});

test('a narrowed live grant hides cached control capabilities without mutating other permissions', () => {
  const allowed = capabilities(true);
  allowed.push({ key: 'tpms', label: '胎压', status: 'available' },
    { key: 'bluetooth', label: '蓝牙资格', status: 'unavailable', reason: '未授权' });
  const reduced = visibleCapabilities(allowed, false)!;
  assert.equal(reduced[0].status, 'unavailable');
  assert.equal(reduced[1], allowed[1]);
  assert.equal(reduced[2], allowed[2]);
  assert.equal(visibleCapabilities(allowed, true)![0].status, 'available');
});

test('state visibility, device settings and upstream controls remain independent of media and history', () => {
  const blocked = { ...car(false), backendAccess: car(true).backendAccess };
  const [checked] = backendVehicles([blocked]);
  const rows = vehicleAccessRows(true, checked, key => checked.grants![key]);
  assert.deepEqual(rows.filter(r => r.granted).map(r => r.key), ['state']);
  assert.match(backendControlHint('ha', true), /分享授权/);
  assert.match(backendControlHint('ha', false), /HA.*这辆车的配置.*远程控制.*位置.*车图和媒体.*无需重新配对/);
  assert.match(backendControlHint('server', false), /已配对的手机.*远程控车.*位置与轨迹.*车图与媒体.*无需重新配对/);
  assert.equal(restrictVehicle(checked, report(true)).grants?.control, false);
  const legacy = { media: false, bluetoothStatus: false, historyOnly: false };
  assert.doesNotThrow(() => backendVehicles([{ ...car(true), backendAccess: legacy }]));
  assert.throws(() => backendVehicles([{ ...car(false), backendAccess: { ...legacy, control: 'true' as never } }]));
  assert.throws(() => backendVehicles([{ ...car(false), backendAccess: { ...legacy, control: true, historyOnly: true } }]));
  const direct = vehicleAccessRows(false, blocked, key => key === 'control');
  assert.deepEqual(direct.map(r => [r.key, r.status]), [
    ['basic', '必选'], ['control', '已授权'], ['location', '未授权'], ['mileage', '未授权'],
  ]);
  const sparse = backendState({ ...report(false), latitude: 31, longitude: 121, odometer: 123 }, checked);
  assert.equal(sparse.latitude, null);
  assert.equal(sparse.odometer, null);
  assert.equal(sparse.insideTempC, 0);
  assert.equal(sparse.locked, false);
  assert.equal(backendRangeKm(null, sparse), 302);
  assert.equal(backendRangeKm(0, sparse), 0);
  assert.equal(backendRangeKm(null, { ...sparse, rangeKm: null }), null);
});

test('new backend receipt time cannot hide delayed vehicle reports or invent a report timestamp', () => {
  const stale = { ...report(true), reportedAt: now - 47 * 60_000 };
  assert.equal(backendReportTime(stale), stale.reportedAt);
  assert.equal(backendStateDelayed(stale, now), true);
  assert.equal(backendStateDelayed(report(true), now), false);
  assert.equal(backendStateDelayed({ ...report(true), freshness: 'stale' }, now), true);
  for (const reportedAt of [undefined, null]) {
    const missing = { ...report(true), reportedAt, updatedAt: now - 1 };
    assert.equal(backendReportTime(missing), undefined);
    assert.equal(backendStateDelayed(missing, now), true);
  }
  const legacy = { ...report(true), receivedAt: undefined, reportedAt: undefined };
  assert.equal(backendReportTime(legacy), now);
});
