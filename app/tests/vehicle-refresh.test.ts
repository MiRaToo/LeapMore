import assert from 'node:assert/strict';
import test from 'node:test';
import { VehicleRefresh } from '../src/data/cloud/vehicleRefresh.ts';

type Result = { isSuccess: boolean; fresh: boolean };
const fresh = { isSuccess: true, fresh: true };
const ordinary = { isSuccess: true, fresh: false };
const active = () => true;

test('manual refresh during a regular poll waits, then requests one forced read even with repeated taps', async () => {
  const button = new VehicleRefresh<Result>();
  const states: boolean[] = [];
  const remove = button.subscribe(() => states.push(button.isBusy()));
  const pending = Promise.withResolvers<Result>();
  let calls = 0;
  const read = async () => {
    if (++calls === 1) return pending.promise;
    assert.equal(button.beginRead(), true);
    return fresh;
  };
  assert.equal(button.beginRead(), false);
  const first = button.request(read, active, true);
  assert.equal(button.request(read, active, true), first);
  await Promise.resolve();
  assert.equal(button.isBusy(), true);
  assert.equal(calls, 1);
  pending.resolve(ordinary);
  assert.equal(await first, fresh);
  assert.equal(calls, 2);
  assert.deepEqual(states, [true, false]);
  assert.equal(button.beginRead(), false, 'next automatic poll should use normal scheduling');
  remove();
});

test('manual refresh never replays a failed read or targets a new session', async () => {
  for (const switched of [false, true]) {
    const button = new VehicleRefresh<Result>();
    let current = true;
    let calls = 0;
    const failure = { isSuccess: false, fresh: false };
    const result = await button.request(async () => {
      calls++;
      if (switched) current = false;
      return switched ? ordinary : failure;
    }, () => current, true);
    assert.equal(result, switched ? undefined : failure);
    assert.equal(calls, 1);
    assert.equal(button.isBusy(), false);
    assert.equal(button.beginRead(), false);
  }
});

test('silent reads do not disable the button, explicit retries preserve refresh intent, and errors clear it', async () => {
  const button = new VehicleRefresh<Result>();
  let attempts = 0;
  const read = async () => {
    ++attempts;
    assert.equal(button.isBusy(), false);
    assert.equal(button.beginRead(), true);
    assert.equal(button.beginRead(), true);
    return fresh;
  };
  assert.equal(await button.request(read, active), fresh);
  assert.equal(attempts, 1);
  await assert.rejects(button.request(async () => { throw new Error('test'); }, active, true), /test/);
  assert.equal(button.isBusy(), false);
  assert.equal(button.beginRead(), false);
  assert.equal(await button.request(read, () => false), undefined);
  assert.equal(attempts, 1);
});
