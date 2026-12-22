// From app/: LEAPMORE_SERVICE_ROOT=... LEAPMORE_PYTHON=... node tests/recording-parity.mjs
// Use the same synthetic signal maps and receipt clocks at each host. No credentials or network.
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';

const previous = process.env.LEAPMORE_PREVIOUS_APP;
const app = resolve(previous ?? resolve(import.meta.dirname, '..'));
const service = resolve(process.env.LEAPMORE_SERVICE_ROOT ?? resolve(app, '../../LeapToHA'));
const base = Date.parse('2026-05-19T12:00:00+08:00');
const vin = 'TEST0000000000001';
const capacity = 67, interval = 6;
const started = performance.now();
let clock = base;
Date.now = () => clock;
globalThis.fetch = () => { throw Error('Unexpected network request'); };

// Same in-process Typescript loading strategy as backend-parity.mjs. Replace
// only the browser transport and login package. Storage runs in fake IndexedDB.
registerHooks({
  resolve(name, context, next) {
    if (name === 'jsencrypt') return { url: 'data:text/javascript,export const JSEncrypt=null', shortCircuit: true };
    if (name.startsWith('.') && context.parentURL?.endsWith('.ts') && !/\.[a-z]+$/i.test(name)) name += '.ts';
    return next(name, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.ts')) return next(url, context);
    const source = url.endsWith('/cloud/liveHttp.ts')
      ? 'export const requestJson=globalThis.fetch,requestBinary=globalThis.fetch,vehicleServiceOrigin=null'
      : ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
      }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const load = path => import(pathToFileURL(resolve(app, 'src/data', path + '.ts')));
const { mapState } = await load('cloud/LiveClient');
const { cloudFrame, RepeatedReportParking, appendCloudFrame, mergeTripFrames } = await load('cloud/records');
const { FrameQueue } = await load('cloud/frameQueue');
const { deriveTrips, liveTripReplay } = await load('ha/measurements');
const { sampledCharges, liveChargeReplay } = await load('cloud/charges');
const { CloudFrameStore } = previous ? {} : await load('cloud/frameStore');
const { updateDataset, readDataset } = await load('localDatabase');
if (previous) assert.equal(liveTripReplay, undefined, 'LEAPMORE_PREVIOUS_APP must point to the pre-replay baseline');

// Run the hook's real local endTrip closure against the test's frame store.
// A renamed handler or a new hook dependency should fail this adapter explicitly.
async function loadManualEnd() {
  const path = resolve(app, 'src/data/cloud/useRecords.ts');
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2023);
  const handlers = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'endTrip') handlers.push(node.getText(file));
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(handlers.length, 1, 'Expected one phone endTrip handler');
  const source = 'export default function run(id, tripFrame, activeTrip, importFrames) {\n' +
    handlers[0] + '\nreturn endTrip(id);\n}';
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
  });
  return (await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'))).default;
}
const endPhoneTrip = await loadManualEnd();

function report(received, mode, km, soc, reported = received) {
  const driving = mode === 'drive', charging = mode === 'ac', plugged = charging || mode === 'plug';
  return { received: received * 1000, payload: { code: 0, data: {
    vin, collectTime: base + received * 1000,
    signalMap: {
      sts: base + reported * 1000, 1010: driving ? 3 : 0, 1319: driving ? 42 : 0, 1318: km,
      100003: soc, 1204: soc, 1149: charging ? 1 : plugged ? 2 : 0, 47: +plugged, 1197: 0,
      1177: 400, 1178: charging ? 30 : 0, 2: 119.25, 3: 31.125 + (km - 1200) * .009,
    },
  } } };
}
function withoutLocation(event) {
  const raw = event.payload.data.signalMap;
  delete raw[2];
  delete raw[3];
  return event;
}
const park = (at, stamp = at) => report(at, 'park', 1203, 79, stamp);
const tick = second => ({ received: second * 1000 });
const end = (second, start) => ({ ...tick(second), manual: start * 1000 });
const trip = (start, end, km, soc, kwh, manual = false, reconstructed = false) =>
  ({ start, end, km, soc, kwh, manual, reconstructed });
const view = (active, trips = [], extra = {}) =>
  ({ active, trips, charging: null, charges: [], manualResult: null, ...extra });
const step = (event, expected, differences = {}) => ({ event, expected, differences });
const idle = view(null), moving = view(6);
const first = trip(6, 66, 3, [80, 79], .67);
const stopped = view(null, [first]);
const drive = [
  step(report(0, 'park', 1200, 80), idle),
  step(report(6, 'drive', 1200, 80), moving),
  step(report(66, 'drive', 1203, 79), moving),
];
const manual = { ...first, manual: true };
const second = trip(96, 156, 2, [79, 78], .67, true);
const charging = view(null, [first], { charging: 96 });
const charged = kwh => view(null, [first], { charges: [
  { start: 96, end: 216, soc: [79, 80], kwh, samples: 3 },
] });

// Default expectations apply to all three hosts. Every override below describes
// a specific host policy, not a tolerance applied to a whole case.
const scenarios = {
  confirmedPark: [
    ...drive, step(park(72), moving), step(park(131), moving), step(park(132), stopped),
  ],
  duplicateAndLate: [
    ...drive,
    step(report(72, 'drive', 1500, 5, 66), moving), // same report, conflicting meter and SOC
    step(report(78, 'drive', 1201, 79.5, 36), moving), // fills a hole only on the phone
    step(park(84), moving), step(park(144), stopped),
  ],
  delayedWithoutLocation: [
    step(withoutLocation(report(0, 'park', 1200, 80)), idle),
    step(withoutLocation(report(12, 'drive', 1200, 80, 6)), moving),
    step(withoutLocation(report(72, 'drive', 1203, 79, 66)), moving),
    step(withoutLocation(report(78, 'plug', 1203, 79, 72)), stopped),
  ],
  repeatedPark: [
    ...drive, step(park(72), moving),
    step(park(132, 72), moving, { ha: stopped }), // HA's existing wall-time confirmation
    step(park(144), stopped),
  ],
  plugAndCharge: [
    ...drive, step(park(72), moving),
    step(report(78, 'plug', 1203, 79, 72), stopped, { standalone: moving }),
    step(report(84, 'plug', 1203, 79, 72), stopped, { standalone: moving }),
    step(report(90, 'plug', 1203, 79), stopped),
    step(report(96, 'ac', 1203, 79), charging),
    step(report(156, 'ac', 1203, 79.5), charging),
    step(report(162, 'ac', 1203, 88, 156), charging),
    step(report(216, 'ac', 1203, 80), charging),
    // 12 kW for two minutes vs a one-point SOC increase on the phone.
    step(report(222, 'park', 1203, 80), charged(.4), { phone: charged(.67) }),
  ],
  timeoutAndRecovery: [
    ...drive, step(tick(665.999), moving),
    step(tick(666), stopped, { standalone: moving }), // service checks the gap on the next receipt
    step(report(668, 'drive', 1203, 79, 66), stopped), // stale frame cannot reopen a frozen drive
    step(report(672, 'drive', 1203, 79), view(672, [first])),
    step(report(732, 'drive', 1205, 78), view(672, [first])),
    step(report(738, 'plug', 1205, 78), view(null, [first, trip(672, 732, 2, [79, 78], .67)])),
  ],
  gapOverFiveMinutes: [
    ...drive, // the service seals before accepting the first new report after a gap > max(300 s, 3 polls)
    step(report(367, 'drive', 1203, 79), moving, { standalone: view(367, [first]) }),
    step(report(427, 'drive', 1205, 78), moving, { standalone: view(367, [first]) }),
    step(report(433, 'plug', 1205, 78), view(null, [trip(6, 427, 5, [80, 78], 1.34)]),
      { standalone: view(null, [first, trip(367, 427, 2, [79, 78], .67)]) }),
  ],
  manualEnd: [
    ...drive,
    step(end(72, 1), view(6, [], { manualResult: false })),
    step(end(78, 6), view(null, [manual], { manualResult: true })),
    step(report(84, 'drive', 1203, 79, 66), view(null, [manual])),
    step(report(96, 'drive', 1203, 79), view(96, [manual])),
    step(end(102, 6), view(96, [manual], { manualResult: false })),
    step(report(156, 'drive', 1205, 78), view(96, [manual])),
    step(end(162, 96), view(null, [manual, second], { manualResult: true })),
  ],
  shortAndManual: [
    ...drive.slice(0, 2), step(report(12, 'plug', 1200, 80), idle), // short move discarded
    step(report(18, 'drive', 1200, 80), view(18)),
    step(end(24, 18), view(null, [trip(18, 18, 0, [80, 80], null, true)], { manualResult: true })),
  ],
  parkedMileage: [
    step(report(0, 'park', 1200, 80), idle),
    step(report(120, 'park', 1203, 79), view(null, [trip(0, 120, 3, [80, 79], .67, false, true)])),
  ],
};

async function phone(name, events) {
  const key = 'cloud-frames:' + name;
  const store = previous ? null : new CloudFrameStore(key);
  const parking = new RepeatedReportParking();
  const replayTrips = previous ? null : liveTripReplay(capacity);
  const replayCharges = previous ? null : liveChargeReplay(capacity);
  const steps = [];
  let frames = [], trips = [];
  const commit = async batch => {
    if (store) frames = await store.append(batch);
    else {
      // The previous app stored one array per vehicle in useRecords.
      frames = await updateDataset(key, (rows = []) =>
        batch.length === 1 && (!rows.length || batch[0].at > rows.at(-1).at)
          ? appendCloudFrame(rows, batch[0]) : mergeTripFrames(rows, batch));
    }
  };
  const queue = new FrameQueue(commit);
  const at = ms => (ms - base) / 1000;
  for (const event of events) {
    clock = base + event.received;
    let manualResult = null;
    if (event.payload) {
      const state = mapState('fixture', vin, event.payload, false);
      const frame = cloudFrame(state, true, clock, interval * 1000);
      assert.ok(frame, name + ' must contain a valid vehicle timestamp');
      if (queue.offer(parking.observe(frame, clock) ?? frame)) await queue.flush();
    } else if ('manual' in event) {
      const current = trips.find(t => t.endedAt === null);
      const requested = trips.find(t => t.startedAt === base + event.manual)?.id ?? 'unrelated-trip';
      const newest = frames.findLast(f => f.tripBoundary !== 'manual');
      manualResult = await endPhoneTrip(requested, newest, current && { id: current.id, record: current }, commit);
    }
    const fullTrips = deriveTrips(frames, 'live', capacity, clock);
    const fullCharges = sampledCharges(frames, capacity, clock);
    trips = replayTrips?.(frames, clock) ?? fullTrips;
    const charges = replayCharges?.(frames, clock) ?? fullCharges;
    assert.deepEqual(trips, fullTrips, name + ' incremental trip replay differs from full replay');
    assert.deepEqual(charges, fullCharges, name + ' incremental charge replay differs from full replay');
    const active = trips.find(t => t.endedAt === null), session = charges.find(c => c.active);
    steps.push(view(active ? at(active.startedAt) : null,
      trips.filter(t => t.endedAt !== null).reverse().map(t => trip(at(t.startedAt), at(t.endedAt), t.distanceKm,
        [t.socStart, t.socEnd], t.energyKwh, !!t.manuallyEnded, !!t.reconstructed)), {
        charging: session ? at(session.startedAt) : null, manualResult,
        charges: charges.filter(c => !c.active).map(c => ({ start: at(c.startedAt), end: at(c.endedAt),
          soc: [c.socStart, c.socEnd], kwh: c.kwh, samples: c.powerTimeline.length })),
      }));
  }
  const saved = store ? await new CloudFrameStore(key).read() : await readDataset(key);
  assert.deepEqual(saved, frames, name + ' committed reports must survive reopening the store');
  return { steps, tracks: trips.filter(t => t.endedAt !== null).reverse().map(t => t.route.length) };
}

const cases = Object.fromEntries(Object.entries(scenarios).map(([name, steps]) => [name, steps.map(s => s.event)]));
const result = JSON.parse(execFileSync(process.env.LEAPMORE_PYTHON || 'python3',
  [resolve(import.meta.dirname, 'recording-parity.py'), service], {
    input: JSON.stringify({ base, vin, interval, capacity, cases }), encoding: 'utf8', timeout: 90_000,
  }));
const failures = [];
let checks = 0;
function check(path, actual, expected) {
  checks++;
  if (!isDeepStrictEqual(actual, expected)) failures.push({ path, actual, expected });
}
for (const [name, steps] of Object.entries(scenarios)) {
  result[name].phone = await phone(name, cases[name]);
  for (const host of ['phone', 'ha', 'standalone']) {
    const data = result[name][host];
    check(name + '/' + host + '/length', data.steps.length, steps.length);
    for (const [i, row] of steps.entries()) {
      check([name, host, row.event.received].join('/'), data.steps[i], row.differences[host] ?? row.expected);
    }
    const last = steps.at(-1);
    const final = last.differences[host] ?? last.expected;
    if (host !== 'phone') {
      check(name + '/' + host + '/groups', data.groups, final.trips.length + final.charges.length);
      const split = name === 'timeoutAndRecovery' || name === 'gapOverFiveMinutes' && host === 'standalone';
      check(name + '/' + host + '/phases', data.phases, final.trips.map((t, i) =>
        t.reconstructed || split && i === 0 ? 'partial' : 'completed'));
      check(name + '/' + host + '/chargePhases', data.chargePhases, final.charges.map(() => 'completed'));
      // Group membership uses receipt clocks so that an equal number of unrelated
      // raw observations cannot pass for the right samples.
      const members = {
        confirmedPark: [[6, 66, 72, 131, 132]],
        duplicateAndLate: [[6, 66, 84, 144]],
        delayedWithoutLocation: [[12, 72, 78]],
        repeatedPark: [host === 'ha' ? [6, 66, 72] : [6, 66, 72, 144]],
        plugAndCharge: [host === 'ha' ? [6, 66, 72] : [6, 66, 72, 90]],
        timeoutAndRecovery: [[6, 66], [672, 732, 738]],
        gapOverFiveMinutes: split ? [[6, 66], [367, 427, 433]] : [[6, 66, 367, 427, 433]],
        manualEnd: [[6, 66], [96, 156]],
        shortAndManual: [[18]],
        parkedMileage: [[120]],
      };
      check(name + '/' + host + '/members', data.members, members[name]);
      // HA keeps the repeated raw 162s observation with this charge. Neither
      // ledger may use it for energy, SOC, duration or power sample counts.
      const charge = host === 'ha' ? [96, 156, 162, 216, 222] : [96, 156, 216, 222];
      check(name + '/' + host + '/chargeMembers', data.chargeMembers, name === 'plugAndCharge' ? [charge] : []);
    }
    if (name === 'duplicateAndLate') {
      check(name + '/' + host + '/tracks', data.tracks, [host === 'phone' ? 3 : 2]);
      if (host !== 'phone') {
        check(name + '/' + host + '/raw', data.raw, 7);
      }
    }
    if (name === 'parkedMileage' || name === 'delayedWithoutLocation') check(name + '/' + host + '/tracks', data.tracks, [0]);
  }
  if (process.env.LEAPMORE_RECORDING_TRACE === '1') console.log(JSON.stringify({ name, ...result[name] }));
}
for (const failure of failures) console.error(JSON.stringify(failure));
console.log(JSON.stringify({ scenarios: Object.keys(cases).length, events: Object.values(cases).flat().length,
  hosts: 3, checks, failed: failures.length, elapsedMs: Math.round(performance.now() - started) }));
assert.equal(failures.length, 0, 'Recording contract mismatches, see the exact host and receipt time above');
