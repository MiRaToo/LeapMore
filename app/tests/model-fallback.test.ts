import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServiceFailure } from '../src/data/serviceFailure.ts';
import { vehiclePicture } from '../src/data/vehiclePicture.ts';
import { canUseBackendPreview, fallbackSource, mayReadPicture, viewerEvent, viewerWait } from '../src/features/appearance/modelFallback.ts';

const access = { media: true, historyOnly: false, bluetoothStatus: false };
const car = { id: 'active', vin: 'MOCK-VIN-1', backendAccess: access };

test('only the selected full backend vehicle with explicit media access can use fallback', () => {
  assert.ok(canUseBackendPreview(car, 'active'));
  assert.equal(canUseBackendPreview(car, 'other'), false);
  assert.equal(canUseBackendPreview(undefined, 'active'), false);
  assert.equal(canUseBackendPreview({ ...car, vin: '' }, 'active'), false);
  for (const backendAccess of [undefined, { ...access, media: false }, { ...access, historyOnly: true }]) {
    assert.equal(canUseBackendPreview({ ...car, backendAccess }, 'active'), false);
  }
});

test('a failed model prefers a selected custom image and can fall through to VIN images without changing the preference', () => {
  const error = new Error('invalid ZIP');
  assert.equal(fallbackSource(error, 'loading', 'market', 'chosen', []), 'market');
  assert.equal(fallbackSource(error, 'loading', 'auto', 'chosen', []), 'auto');
  const failed = ['chosen'];
  const source = fallbackSource(null, 'timeout', 'market', 'chosen', failed);
  assert.equal(source, 'auto');
  assert.deepEqual(vehiclePicture(source, ['vin'], 'chosen', undefined, failed), ['vin', 'vin']);
  assert.equal(vehiclePicture(source, ['vin'], 'chosen', undefined, [...failed, 'vin']), undefined);
  assert.equal(fallbackSource(null, 'unavailable', 'auto', undefined, []), 'auto');
  assert.equal(fallbackSource(null, 'loading', 'auto', undefined, []), undefined);
  assert.equal(fallbackSource(null, 'full', 'market', 'chosen', []), undefined);
});

test('denial, expiry, rate limits and cancellation never select a cached image or read an alternate endpoint', () => {
  const errors = ['unauthorized', 'ha_auth', 'upstream_auth', 'vehicle_unavailable', 'history_only', 'forbidden', 'rate_limited', 'expired']
    .map(code => Object.assign(new Error(), { code }));
  for (const error of [...errors, new ServiceFailure('rate'), new ServiceFailure('mismatch'), new ServiceFailure('service', 403),
    new DOMException('cancelled', 'AbortError')]) {
    assert.equal(mayReadPicture(error), false);
    assert.equal(fallbackSource(error, 'unavailable', 'market', 'chosen', []), undefined);
  }
  assert.equal(mayReadPicture(new ServiceFailure('service', 503)), true);
  assert.equal(mayReadPicture({ code: 'lan_transport' }), true);
});

test('late first frame remains hidden until ready with full model, script failure still terminates immediately', () => {
  const warning = { t: 'err', msg: '车模加载超时，请导出诊断检查素材完整性' };
  assert.deepEqual(viewerEvent(warning, true), { step: 'firstTimeout', phase: undefined });
  assert.equal(viewerEvent(warning, false).phase, 'unavailable');
  for (const event of [{ t: 'first' }, { t: 'full' }, { t: 'ready', full: false },
    { t: 'err', msg: '完整模型未就绪，当前显示简化车模' }]) {
    assert.equal(viewerEvent(event, true).phase, undefined);
  }
  assert.equal(viewerEvent({ t: 'ready', full: true }, true).phase, 'full');
  assert.equal(viewerEvent({ t: 'err', msg: '查看器初始化失败' }, true).phase, 'unavailable');
  assert.equal(viewerEvent({ t: 'runtime-error', kind: 'script' }, true).phase, 'unavailable');
  assert.equal(viewerEvent({ t: 'runtime-error', kind: 'script' }, false).phase, undefined);
});

test('slow first frame receives 20 seconds once, repeated progress cannot exceed 60 seconds', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let expired = 0;
  const wait = viewerWait(() => expired++, Date.now);
  wait.resume();
  t.mock.timers.tick(39_999);
  wait.progress();
  t.mock.timers.tick(19_999);
  wait.progress();
  assert.equal(expired, 0);
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
  wait.resume();
  t.mock.timers.tick(60_000);
  assert.equal(expired, 1);
});

test('the same 40 second budget spans backgrounding, hidden pages and repeated resumes', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let expired = 0;
  const wait = viewerWait(() => expired++, Date.now);
  wait.resume();
  t.mock.timers.tick(26_000);
  wait.pause();
  wait.progress();
  t.mock.timers.tick(120_000);
  wait.resume();
  t.mock.timers.tick(13_999);
  wait.resume();
  assert.equal(expired, 0);
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
  const abandoned = viewerWait(() => expired++, Date.now);
  abandoned.resume();
  abandoned.pause();
  t.mock.timers.tick(45_000);
  assert.equal(expired, 1);
});
