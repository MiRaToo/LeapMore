import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { KeyConnectionTimeout, watchKeyConnection, type KeyStage } from '../src/features/vehicle/keyConnection.ts';

function setup(t: TestContext, expires = 300_000) {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const steps: KeyStage[] = [];
  const abort = new AbortController();
  const watch = watchKeyConnection(abort.signal, now + expires, value => steps.push(value));
  t.after(() => watch.stop());
  return { watch, steps, advance: (ms: number) => t.mock.timers.tick(ms), abort };
}

test('iOS keeps an independent deadline for selection and each native phase', async t => {
  const { watch, steps, advance } = setup(t);
  advance(29_900);
  watch.progress('scanning');
  advance(9_900);
  assert.ok(watch.offer());
  advance(59_000);
  assert.ok(watch.select());
  assert.ok(!watch.select() && !watch.offer());
  advance(14_900);
  watch.progress('discovering');
  advance(9_900);
  watch.progress('subscribing');
  advance(7_900);
  watch.progress('authenticating');
  advance(11_900);
  watch.progress('configuring');
  advance(7_900);
  watch.stop();
  advance(200_000);
  watch.progress('scanning');
  assert.equal(await Promise.race([watch.failure, 'ready']), 'ready');
  assert.deepEqual(steps, ['starting', 'scanning', 'choosing', 'connecting', 'discovering', 'subscribing', 'authenticating', 'configuring']);
});

test('iOS both modes stop waiting even when native selection and disconnect never resolve', async t => {
  const { watch, advance } = setup(t);
  assert.ok(watch.offer() && watch.select());
  advance(16_000);
  watch.progress('connecting');
  watch.progress('scanning');
  watch.progress('toString');
  assert.equal(watch.offer(), false);
  advance(3_001);
  await assert.rejects(watch.failure, e => e instanceof KeyConnectionTimeout && e.message.includes('连接车辆蓝牙'));
});

test('a grant expiring in the picker or during authentication wins over all progress', async t => {
  const { watch, advance } = setup(t, 36_000);
  watch.progress('scanning');
  advance(10_000);
  watch.offer();
  advance(24_000);
  watch.select();
  watch.progress('authenticating');
  advance(2_001);
  await assert.rejects(watch.failure, /授权已失效/);
  assert.ok(!watch.select());
});

test('a saved peripheral may fall back once to choosing a replacement, never on late messages', async t => {
  const { watch, steps, advance } = setup(t);
  watch.progress('retrieving');
  watch.progress('connecting');
  advance(8_000);
  watch.progress('scanning');
  assert.ok(watch.offer() && watch.select());
  watch.progress('scanning');
  watch.progress('retrieving');
  assert.ok(!watch.offer());
  watch.progress('authenticating');
  watch.progress('connecting');
  assert.deepEqual(steps, ['starting','retrieving','connecting','scanning','choosing','connecting','authenticating']);
  advance(16_001);
  await assert.rejects(watch.failure, /验证蓝牙钥匙超时/);
});

test('cancellation settles the pending bridge, ignores delayed rejection and frees its deadline', async t => {
  const { abort, watch, advance, steps } = setup(t);
  watch.offer();
  watch.select();
  abort.abort();
  watch.progress('authenticating');
  watch.fail(new Error('old operation'));
  advance(150_000);
  await assert.rejects(watch.failure, { name: 'AbortError' });
  assert.deepEqual(steps, ['starting','choosing','connecting']);
});

test('only bounded, sequential native authentication attempts renew the watchdog', async t => {
  const { watch, advance } = setup(t);
  watch.progress('authenticating');
  for (let attempt = 2; attempt <= 5; attempt++) {
    advance(13_100);
    watch.progress('authenticating', attempt);
  }
  advance(15_000);
  assert.equal(await Promise.race([watch.failure, 'waiting']), 'waiting');
  for (const attempt of [4, 5, 6]) watch.progress('authenticating', attempt);
  advance(1_001);
  await assert.rejects(watch.failure, /验证蓝牙钥匙超时/);
});

test('stale grants never start a connection', () => {
  assert.throws(() => watchKeyConnection(new AbortController().signal, Date.now() - 1, () => {}), /授权已失效/);
});
