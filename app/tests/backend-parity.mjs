// From app/: LEAPMORE_PYTHON=... LEAPMORE_SERVICE_ROOT=... node tests/backend-parity.mjs
// Both production clients receive the same synthetic cloud replies. No service or browser is started.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';

const app = resolve(import.meta.dirname, '..');
const service = resolve(process.env.LEAPMORE_SERVICE_ROOT ?? resolve(app, '../../LeapToHA'));
const python = process.env.LEAPMORE_PYTHON || 'python3';
const now = Date.parse('2026-05-19T13:27:05+08:00');
const day = 86_400_000;
Date.now = () => now;
globalThis.fetch = () => { throw Error('Unexpected network request'); };

// Compile the same TS as the app, avoiding browser persistence and platform transports.
const stubs = {
  '/cloud/liveHttp.ts': 'export const requestJson=(...args)=>globalThis.cloudFixture(...args), requestBinary=null, vehicleServiceOrigin=null',
  '/ha/backend.ts': 'export class BackendError extends Error {} export const readBackendPackages=null, requestBackend=(...args)=>globalThis.deviceFixture(...args)',
  '/data/localDatabase.ts': 'export const readDataset=async()=>undefined, updateDataset=async()=>{}, readSetting=(_,fallback)=>fallback, saveSetting=()=>{}',
};
registerHooks({
  resolve(name, context, next) {
    // SMS login is outside this fixture. The package uses browser-specific extension resolution.
    if (name === 'jsencrypt') return { url: 'data:text/javascript,export const JSEncrypt=null', shortCircuit: true };
    if (name.startsWith('.') && context.parentURL?.endsWith('.ts') && !/\.[a-z]+$/i.test(name)) name += '.ts';
    return next(name, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    const stub = Object.entries(stubs).find(([suffix]) => url.endsWith(suffix));
    const source = stub?.[1] ?? ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
    }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { LiveVehicleClient, mapState } = await import('../src/data/cloud/LiveClient.ts');
const { BackendVehicleClient } = await import('../src/data/backend/client.ts');
const { matchesRemoteState } = await import('../src/data/cloud/remote.ts');
const { cloudFrame, cloudDay } = await import('../src/data/cloud/records.ts');
const { displayedRange, resolvePowertrain } = await import('../src/data/powertrain.ts');
const { deriveTrips } = await import('../src/data/ha/measurements.ts');
const { weeklyRangeAchievement, tripSampleMetrics } = await import('../src/data/tripSampleMetrics.ts');
const { chargeCycleMetrics } = await import('../src/data/chargeCycleMetrics.ts');
const { chargeCostTotals } = await import('../src/data/tariff.ts');
const types = ts.createSourceFile('types.ts', readFileSync(resolve(app, 'src/data/types.ts'), 'utf8'), ts.ScriptTarget.Latest);
const fields = types.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'CarState').members.map(m => m.name.text);
assert.equal(fields.length, 51, 'Review the CarState contract when adding or removing fields');
const vin = 'FIXTURE0000000001';
const base = {
  carId: 'fixture-car', vin, nickName: '测试车', year: '2025款',
  abilities: '6,21,22,42,43,67,85,93', seatLayout: 3, rightList: '110,120,130,170,180,190,230,301,320',
  funcConfig: { HVAC: { temperature: { min: 16, max: 32 }, fan: { min: 1, max: 8 } } },
};
const full = {
  1277: 1, 1278: 0, 1279: 1, 1280: 0, 1945: 1,
  sts: now - 3500, 100003: '71.5', 1204: 71, 2188: 230, 3235: 61, 3262: 0,
  3256: 410, 3257: 110, 3258: 520, 3259: 350, 3260: 88, 3261: 438,
  1298: true, 3636: 0, 1281: 1, 1693: 1, 1694: 0, 1695: 0, 1696: 1,
  644: 19, 865: 0, 645: 0, 866: 30, 1724: 55, 1349: '22.5',
  2646: 220, 2653: '225', 2660: 0, 2667: 230, 1938: 1, 2183: 23.5, 1941: 3, 3713: 3,
  2100: 2, 2101: 0, 2118: 3, 2119: 0, 1879: 2, 1880: 1, 3727: 0, 3728: 0, 12276: 1, 12277: 2,
  10709: 1, 10708: 0, 10707: -4, 11184: 1, 11183: 1, 11182: 40,
  1816: 2, 49: 2, 50: 0, 1010: 0, 1258: 0, 1318: '12003.5', 1319: 0,
  1177: 398, 1178: -80, 1182: -8.5, 1186: 1, 47: 0, 1197: 1, 94: 1, 1149: 1, 1200: 42, 48: 1,
  2: 119.25, 3: 31.125,
};
function frame(label, raw, extra = {}, legacy = false) {
  return { label, legacy, payload: { code: 0, data: { vin, collectTimeMs: now - 1500, [legacy ? 'signal' : 'signalMap']: raw, ...extra } } };
}
function sample(model, reports, custom = {}, shared = false) {
  const car = { ...base, carType: model, seriesName: model, ...custom };
  return { now, model, list: { code: 0, data: { [shared ? 'sharedcars' : 'bindcars']: [car] } }, reports, queries: [] };
}
// A single 2 km drive with a 1% state-of-charge drop, then a confirmed parking interval.
const drive = [0, 35, 55, 20, 0, 0].map((speed, i) => {
  const sts = now - [240, 210, 150, 100, 70, 5][i] * 1000;
  const km = [0, 0, 1, 2, 2, 2][i], range = [100, 100, 99, 97, 97, 97][i];
  return frame('trip-' + i, { sts, 1204: i < 3 ? 72 : 71, 3262: 0, 3256: 220, 3257: range, 3258: range + 220,
    1010: speed ? 3 : 0, 1319: speed, 1318: 5000 + km, 1149: 0, 1182: 11 + i, 3: 31.125 + km * 0.009, 2: 119.25 },
    { collectTimeMs: sts + 1000 });
});
const samples = [
  sample('C16', [
    frame('parked-dc', full, { isLeftRearSeatFold: true, isRightRearSeatFold: 'false' }),
    frame('drive-wltc', { ...full, 3262: 1, 1010: 3, 1319: '63.4', 1258: 1, 1186: 0, 3713: 1, 2183: 10, 2184: 22, 644: 0 }),
    frame('reverse', { ...full, 1010: 1, 1319: 0, 1258: 1, 3713: 4, 1197: 0, 47: 1 }),
    frame('partial-range', { 1204: 20, 2188: 117, 3260: 126, 3261: 126 }),
    frame('zero-fuel', { 1204: 20, 2188: 117, 3259: 0, 3260: 126, 3261: 126 }),
    ...drive,
  ], { seriesName: 'C16 增程', abilities: base.abilities + ',49' }),
  sample('C10', [
    frame('parked-ac', { sts: now - 2500, 1204: 0, 2188: 0, 3257: 100, 3258: 100, 3262: 0, 1010: 0, 1319: 0,
      47: true, 1177: 391, 1178: -12, 1349: 0, 1182: 0, 3725: -31.5, 3724: -119.25 }),
    frame('stale-done', { sts: (now - day) / 1000, 1204: 100, 1149: 2, 1319: 0, 2190: 32.5, 2191: 119.75 }, { collectTimeMs: now - day }),
    frame('unknown', { 1204: 42 }, { collectTimeMs: null }),
    frame('switches', { 47: false, 1197: true, 48: true, 1281: false, 1938: true, 1258: true, 1186: false }),
    frame('missing', { 1204: '—', 100003: 120, 1319: -1, 2100: 255, 2101: -1, 1724: 255,
      1281: 255, 1938: 255, 48: 255, 2183: 0, 2184: 0, 2646: 'unavailable' }),
  ], { seriesName: 'C10 纯电', moduleRights: '200,300,400', expireTime: 0 }, true),
  sample('B01', [
    frame('stationary', { 1319: 0, 1010: 2, 1258: 1, 1204: 65, 2188: 250, 1149: 6, 1186: 0, 3: 0, 2: 0 }),
    frame('invalid-position', { 1204: 0, 3: 91, 2: 181, 3725: 31, 3724: 119, 1319: 12.5 }),
    frame('signed', { sts: now - 1500, 3: -30, 2: -118, 3725: 30, 3724: 118 }),
    frame('mixed', { sts: now - 1500, 3: 30, 3724: 119, 2190: 32 }),
    frame('first-backup', { sts: now - 1500, 3: 30, 3725: 31, 3724: 119, 2190: 32, 2191: 120 }),
    frame('no-sign', { sts: now - 1500, 2: -118, 3725: 31, 3724: 119 }),
    frame('signed-legacy', { sts: now - 1500, 3: -30, 3725: 31, 3724: 119, 2190: -32, 2191: -120 }),
    frame('invalid-backup', { sts: now - 1500, 3725: 91, 3724: 119, 2190: 32, 2191: 120 }),
  ]),
  sample('T03', [
    frame('named', { soc: 40, socPrecise: '40.6', expectedMileage: '132.5', 2188: 0, speed: 0, gearStatus: 0,
      totalMileage: 2314.5, longitude: 119.25, latitude: 31.125, interiorTemp: -2, minBatteryTemp: -6.5,
      driverDoorLockStatus: 'true', bbcmBackDoorStatus: false, leftFrontWindowPercent: 12, acSwitch: true,
      acSetting: 22, acAirVolume: 3, steeringWheelHeating: true, leftMirrorHeating: 'true', rightMirrorHeating: false,
      acInputSlowCharge: true, dcInputFastCharge: false, batteryVoltage: 330, batteryCurrent: -15, chargeRemainTime: 35 }, {}, true),
    frame('named-dc', { soc: 55, speed: 0, chargeState: 1, dcInputFastCharge: true, indoorTemp: 33,
      minSingleTemp: 15, bcmKeyPositionOn3: true, sts: '2026-05-19 13:27:00' }, {}, true),
    frame('numeric', { 1204: 33, 1010: 1, 1319: 4, 2188: 56, 1298: false, 1258: 1, 1182: 23, 1186: 1, 3: 31.25, 2: 119.5 }, {}, true),
    frame('legacy-string', { socPrecise: 0, soc: '1', liveRemainingRange: 0, speed: '0', driverDoorLockStatus: ' false ',
      bcmKeyPositionOn3: 'true', chargeState: 3, acInputSlowCharge: 'true', sts: '2026-05-19T05:27:01Z' }, {}, true),
    frame('legacy-data', {}, { signal: null, soc: 73, minBatteryTemp: -11.5, acAirVolume: 0, acSwitch: 'FALSE', speed: 12,
      gearStatus: 3, latitude: 31.125, longitude: 119.5, liveRemainingRange: 250, sts: now - 1150 }, true),
  ]),
  sample('S01', [frame('legacy-clock', { soc: 0, speed: 0, collectTime: '2026-05-19 13:26:00', acSwitch: 'false' },
    { collectTimeMs: null }, true)]),
  sample('B10', [
    frame('plugged', { 47: 1, 1197: 0, 1149: 3, 1319: 0, 1010: 0, 1177: 200, 1178: 0 }),
    frame('moving-charge', { 94: 1, 1149: 1, 1197: 1, 1177: 400, 1178: 50, 1010: 0, 1319: 1 }),
    frame('future-time', { 1204: 11, sts: now + 90_000 }, { collectTimeMs: now + 120_000 }),
  ], { year: '26款', seatLayout: 2, funcConfig: { HVAC: { temperature: { min: 1, max: 3, unit: 'gear',
    gearMapCelsius: { 1: [17, 19], 3: [28, 30] } }, fan: { min: '1', max: '4' } } } }),
];

const period = { from: '2026-05-11', through: '2026-05-17' };
const month = { from: '2026-05-01', through: '2026-05-19' };
const totals = {
  totalmileage: '23001.5', deliveryDays: 312.25, totalEnergy: '812.6', totalAccumulatedMileage: '101.3',
  detail: [12, 0, '46.3', '43', 'unavailable'].map((km, i) => ({
    day: cloudDay(now - (4 - i) * day) + ' 00:00:00', accumulatedMileage: km,
  })),
};
const parts = { driverEC: '6.2', acEC: '1.35', otherEC: 0.45 };
const charge = { chargeGunStartTs: now - day, chargeGunEndTs: now - day + 1_800_000, chargeType: 'QUICK',
  chargeInEnergy: '18.9', chargeStartLatitude: '31.15', chargeStartLongitude: '119.3' };
const charges = [
  { total: 4, list: [charge, { ...charge, chargeType: 'SLOW', chargeGunStartTs: now - 2 * day,
    chargeGunEndTs: now - 2 * day + 900_000, chargeStartLatitude: 0, chargeStartLongitude: 0, chargeInEnergy: 0 }] },
  { total: 4, list: [charge, { ...charge, chargeType: 1, chargeGunStartTs: now - 3 * day,
    chargeGunEndTs: now - 3 * day + 900_000, chargeInEnergy: -1 }] },
];
const fixtures = {
  mileage: 'v3/api/drivingrecord/mileage/energy/detail', rank: 'v3/api/drivingrecord/getLastNweeks100kmECAndRank',
  parts: 'v3/api/drivingrecord/getLastweekEC', fuel: 'v3/api/drivingrecord/getPlugInLastNweeks100kmEC',
  charges: 'charge/daily/detail/page', parking: 'v3/api/chassis/query', pictures: 'v3/api/carpicture/key',
  manifest: 'v3/api/carpicture/3d/key',
};
const signal = new AbortController().signal;
const image = url => url && 'data:image/png;base64,' + Buffer.from(url).toString('base64');
function cases() {
  const rows = [];
  function add(op, method, args, params, upstream, normalize = v => v) {
    rows.push({ op, method, args, params, upstream, normalize });
  }
  add('statistics/energy', 'getEnergy', [5, signal], { days: 5 }, { mileage: totals, parts: input => {
    const index = Math.floor((now - Number(input.begintime) * 1000) / day);
    return [parts, { ...parts, acEC: 'unknown' }, { ...parts, driverEC: 0 },
      { driverEC: 0, acEC: '0', otherEC: 0 }, parts][index];
  } });
  add('statistics/energy', 'getEnergy', [2, signal, now - day], { days: 2, through: now - day }, { mileage: totals, parts });
  add('statistics/mileage-days', 'getMileageDays', [period.from, period.through, signal], period, { mileage: totals });
  const quarter = { from: '2026-03-01', through: month.through };
  add('statistics/mileage-days', 'getMileageDays', [quarter.from, quarter.through, signal], quarter,
    { mileage: { detail: Array.from({ length: 80 }, (_, i) => ({ day: cloudDay(now - (79 - i) * day), accumulatedMileage: i % 17 })) } });
  add('statistics/lifetime', 'getLifetimeEnergy', [now - 356 * day, signal], { from: now - 356 * day }, { mileage: totals });
  for (const deliveryDays of [312.25, 1, 0]) {
    add('statistics/mileage-summary', 'getMileageSummary', [signal], {}, { mileage: { ...totals, deliveryDays } });
  }
  for (const rank of [' 62.4 % ', '0%', '101%', '—']) {
    add('statistics/rank', 'getEnergyRank', [], {}, { rank: { rankResult: { rank, hundredKmEC: '18.2' } } });
  }
  for (const value of [parts, { ...parts, otherEC: null }]) {
    add('statistics/composition', 'getEnergyComposition', [month.from, month.through], month, { parts: value });
    add('statistics/weekly', 'getWeeklyEnergy', [period.from, period.through], period, { parts: value });
  }
  for (const value of [{ hundredKmEC: { oc100km: '6.25' } }, { oc100km: 0 }, { hundredKmEC: { oc100km: null }, oc100km: 6 }]) {
    add('statistics/fuel', 'getFuelAverage', [], {}, { fuel: value });
  }
  for (const includeLocation of [true, false]) {
    add('statistics/charges', 'getCharges', [signal, includeLocation], { includeLocation }, { charges: p => charges[Number(p.pageNum) - 1] });
  }
  for (const parking of [{ fileUrl: 'https://photos.invalid/park', uploadTime: String(now - 3000) }, {}]) {
    add('media/parking', 'getParkingPhoto', [], {}, { parking }, result => ({ ...result, url: image(result.url) }));
  }
  const pictures = { url: 'https://photos.invalid/front', imageUrl: 'https://photos.invalid/back', picUrl: 'https://photos.invalid/front' };
  add('media/pictures', 'getCarPictures', [], {}, { pictures }, urls => urls.map(image));
  const manifest = { ...pictures, modelType: 3, modelVersion: '1.2', modelParam: { carType: 'C16', year: '2025' },
    h5Key: 'synthetic', srcKey: 'synthetic' };
  add('media/manifest', 'get3DInfo', [], { purpose: 'model' }, { manifest }, result => ({ ...result, previewUrl: image(result.previewUrl) }));
  add('media/manifest', 'getPictureManifest', [], { purpose: 'picture' }, { manifest }, result => ({ ...result, urls: result.urls.map(image) }));
  return rows;
}
const checks = cases();

// Direct requests are captured by endpoint, method and exact parameters. Python must consume each sample once.
const results = [];
for (const fixture of samples) {
  globalThis.cloudFixture = async (method, url) => {
    assert.ok(url.endsWith('/v1/vehicle/list') && method === 'GET');
    return structuredClone(fixture.list);
  };
  const direct = new LiveVehicleClient({ hkdfKeyHex: '01'.repeat(32) }, { userId: 'fixture' }, 'fixture');
  const [car] = await direct.getVehicles();
  if (fixture.model === 'C10') {
    globalThis.cloudFixture = async () => assert.fail('parking photo request without ability 49');
    assert.deepEqual(await direct.getParkingPhoto(car.id), { url: null, uploadTime: null });
  }
  const states = fixture.reports.map(r => mapState(car.id, car.vin, r.payload, r.legacy));
  const stats = [];
  if (fixture === samples[0]) for (const check of checks) {
    const calls = [];
    globalThis.cloudFixture = async (method, url, options) => {
      const request = new URL(url);
      const path = request.pathname.split('/carownerservice/')[1];
      const data = method === 'GET' ? Object.fromEntries(request.searchParams) : JSON.parse(options.body);
      assert.equal(data.vin ?? data.carvin, vin);
      const params = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]));
      const key = Object.keys(check.upstream).find(k => fixtures[k] === path);
      assert.ok(key, 'Unmatched fixture: ' + path);
      const input = check.upstream[key];
      const response = { code: 0, _status: 200, data: typeof input === 'function' ? input(params) : input };
      calls.push({ method, path, params, response });
      return structuredClone(response);
    };
    const result = await direct[check.method](car.id, ...check.args);
    assert.ok(calls.length > 0);
    stats.push(check.normalize(result));
    fixture.queries.push({ op: check.op, params: check.params, calls });
  }
  results.push({ car, states, stats });
}

const replies = JSON.parse(execFileSync(python, ['-I', '-B', resolve(app, 'tests/backend-parity.py'), service], {
  cwd: app, input: JSON.stringify(samples), encoding: 'utf8', env: { PATH: process.env.PATH },
}));
const differences = [];
const observed = new Set();
function compare(name, field, direct, paired) {
  if (!isDeepStrictEqual(direct ?? null, paired ?? null)) differences.push({ name, field, direct, paired });
}
function displayed(car, state) {
  const type = resolvePowertrain('auto', car.declaredPowertrain, state.rangeReadings?.evidence, false).type;
  return displayedRange(type, state.rangeReadings);
}
function metrics(frames, charges) {
  const trips = deriveTrips(frames, 'live', 60, now);
  const tariff = { ac: { peak: 1, valley: 1, valleyStart: '00:00', valleyEnd: '06:00', efficiency: 90 },
    dc: { periods: [{ start: '00:00', end: '00:00', price: 1 }], efficiency: 90 } };
  return { trips, samples: trips.map(t => tripSampleMetrics(t, t.speeds)),
    range: weeklyRangeAchievement(trips, cloudDay(now), 'Asia/Shanghai'),
    cycle: chargeCycleMetrics(charges, trips, undefined, [{ history: frames }]),
    cost: chargeCostTotals(charges, tariff, () => undefined, () => 1) };
}
for (const [i, fixture] of samples.entries()) {
  const reply = replies[i], expected = results[i];
  const directDrive = [], pairedDrive = [], pairedStats = [];
  let reportIndex = 0, queryIndex = 0;
  globalThis.deviceFixture = async (_, op, params) => {
    if (op === 'vehicles') return [reply.car];
    if (op.startsWith('statistics/') || op.startsWith('media/')) {
      const request = fixture.queries[queryIndex];
      assert.equal(op, request.op);
      assert.deepEqual(JSON.parse(JSON.stringify(params)), { vehicle_ref: reply.car.id, ...request.params });
      return reply.stats[queryIndex++];
    }
    assert.equal(op, 'state');
    assert.deepEqual(params, { vehicle_ref: reply.car.id, refresh: true });
    return reply.states[reportIndex++];
  };
  const client = new BackendVehicleClient({ accountScope: 'fixture', vehicles: [] });
  const [car] = await client.getVehicles();
  if (fixture.model === 'C10') {
    assert.deepEqual(await client.getParkingPhoto(car.id), { url: null, uploadTime: null });
    assert.equal(queryIndex, 0, 'unsupported car makes no paired photo request');
  }
  for (const key of ['id','vin','model','nickname','year','carType','shared','boundOwner','declaredPowertrain','hvac','seatLayout','abilitySource']) {
    compare(fixture.model, key, JSON.parse(JSON.stringify(expected.car))[key], car[key]);
  }
  for (const key of ['abilities','commandRights']) compare(fixture.model, key, [...expected.car[key]].sort(), [...car[key]].sort());
  if (expected.car.shared) compare(fixture.model, 'grants', expected.car.grants, car.grants);
  for (const [j, report] of fixture.reports.entries()) {
    const name = fixture.model + '/' + report.label;
    const direct = expected.states[j], paired = await client.getState(car.id);
    for (const key of fields) {
      compare(name, key, direct[key], paired[key]);
      if (direct[key] != null && paired[key] != null) observed.add(key);
    }
    const frameA = cloudFrame(direct, true), frameB = cloudFrame(paired, true);
    compare(name, 'home.range', displayed(expected.car, direct), displayed(car, paired));
    compare(name, 'frame.at', frameA?.at, frameB?.at);
    for (const field of Object.keys(frameA?.data ?? {})) compare(name, 'frame.' + field, frameA.data[field], frameB?.data[field]);
    for (const state of [direct, paired]) assert.ok(!cloudFrame(state, false)?.data.position);
    if (report.label === 'partial-range') {
      assert.equal(direct.rangeKm, 117);
      assert.equal(displayed(expected.car, direct).km, 126);
    }
    if (name === 'T03/named') assert.deepEqual([direct.soc, direct.charging, direct.chargeType, direct.chargingPowerKw],
      [40.6, 'charging', 'ac', 4.95]);
    if (name === 'C10/missing') {
      const off = [{ kind: 'trunk', open: false }, { kind: 'shade', open: false }, { kind: 'charge', health: false },
        { kind: 'climate', on: false, mode: 'auto', fan: 1, temp: 22 }, { kind: 'seat', feature: 'seat', level: 0 },
        { kind: 'seat', feature: 'vent', level: 0 }, { kind: 'window', position: 'closed' }, { kind: 'stopCharge' }];
      for (const state of [direct, paired]) {
        for (const field of ['ready', 'batteryHeating', 'trunkOpen', 'healthCharging', 'climateOn', 'speedKmh',
          'sunshadeOpen', 'seatHeat', 'seatVent']) assert.equal(state[field], null, field);
        for (const command of off) assert.equal(matchesRemoteState(command, state), false, command.kind);
      }
    }
    if (report.label.startsWith('trip-')) { directDrive.push(frameA); pairedDrive.push(frameB); }
  }
  for (const [k, request] of fixture.queries.entries()) {
    const check = checks[k];
    const result = await client[check.method](car.id, ...check.args);
    pairedStats.push(result);
    compare(fixture.model, request.op + ' #' + (k + 1), expected.stats[k], result);
  }
  if (directDrive.length) {
    const index = checks.findIndex(row => row.op === 'statistics/charges');
    const direct = metrics(directDrive, expected.stats[index]);
    compare(fixture.model, 'drive and charge metrics', direct, metrics(pairedDrive, pairedStats[index]));
    assert.equal(direct.trips.length, 1);
    assert.equal(direct.trips[0].distanceKm, 2);
    assert.ok(direct.trips[0].route.length > 1);
    assert.ok(direct.trips[0].batteryTemperatures.length > 1);
    assert.equal(direct.samples[0].highestSpeed, 55);
    assert.equal(direct.range.percent, 200 / 3);
    assert.equal(direct.cycle.km.value, 2);
    assert.equal(direct.cycle.kwh.value, 0.6);
    assert.equal(Math.round(direct.cost.total * 100), 2100);
  }
  assert.equal(reportIndex, fixture.reports.length);
  assert.equal(queryIndex, fixture.queries.length);
}
console.log('Compared', samples.length, 'models,', samples.flatMap(s => s.reports).length, 'reports,', fields.length,
  'fields. No paired non-null sample:', fields.filter(k => !observed.has(k)));
console.log('Compared', checks.length, 'statistics and media replies across', new Set(checks.map(row => row.op)).size, 'operations');
if (differences.length) {
  console.table(differences);
  process.exitCode = 1;
} else {
  assert.deepEqual(fields.filter(k => !observed.has(k)), ['outsideTempC']);
  console.log('PASS direct vs Python vehicle/state parity, drive metrics, range achievement, charge cycle and fees');
}
