import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { commitHandoff, handoffPending, resumeHandoff, stageHandoff } from '../src/data/backend/handoff.ts';
import { clearBackend, loadBackend, saveBackend, type BackendConnection } from '../src/data/ha/backend.ts';
import { secureGet, secureSet, secureRemove } from '../src/platform/secure.ts';
import { readSetting, saveSetting } from '../src/data/localDatabase.ts';

const car = {id:'v1', vin:'TEST0000000000001', nickname:'模拟车', model:'C10', year:2026, source:'live' as const,
  grants:{control:false, mileage:true, location:false}, shared:false};
const phone = {owner:'old-account', deviceId:'old-phone', vehicles:[car]};
const next: BackendConnection = { kind:'server', url:'https://home.invalid', token:'synthetic-test-only-pairing', deviceId:'paired',
  instanceId:'fixture', vehicles:[car], accountScope:'backend:fixture:paired' };
const prefs = new Map<string,string>();
const marker = 'leapmore-backend-handoff';
const history = 'backend-records:' + '0'.repeat(32);
const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem(key: string) { return prefs.get(key) ?? null; },
    setItem(key: string, value: string) { prefs.set(key, value); },
  }});
  saveSetting('mode','cloud');
  saveSetting('activeVehicle','direct-vehicle');
});
afterEach(async () => {
  await Promise.all([clearBackend(),secureRemove(marker),secureRemove(history)]);
  prefs.clear();
  if (storage) Object.defineProperty(globalThis,'localStorage',storage);
  else Reflect.deleteProperty(globalThis,'localStorage');
});

function fixture(source: typeof phone | null) {
  const calls: string[] = [];
  const io = {
    async source() { calls.push('read-local'); return source; },
    async clear(binding: {owner: string; deviceId: string}) {
      assert.equal(binding.owner,phone.owner);
      assert.equal(binding.deviceId,phone.deviceId);
      calls.push('clear-direct');
    },
    async forget(binding: {vehicles: {vin: string}[]}) {
      assert.deepEqual(binding.vehicles,[{vin:car.vin}]);
      calls.push('forget-controls');
    },
  };
  return {calls,io};
}

test('a preferences flag alone or a record-only pairing cannot switch accounts', async () => {
  const {calls,io}=fixture(phone);
  await secureSet(history,{...next, vehicles:[{...car,backendAccess:{historyOnly:true}}]});
  saveSetting('backend.handoff',true);
  assert.equal(await resumeHandoff(io),null);
  assert.deepEqual(calls,[]);
  assert.equal(handoffPending(),false);
  assert.equal(readSetting('mode',''),'cloud');
  assert.ok(await secureGet(history));
});

test('interruption before the full vault write never clears active cloud credentials', async () => {
  const {calls,io}=fixture(phone);
  await stageHandoff(next,phone);
  await clearBackend();
  assert.equal(await resumeHandoff(io),null);
  assert.deepEqual(calls,[]);
  assert.equal(handoffPending(),false);
  assert.equal(readSetting('mode',''),'cloud');
});

test('a confirmed switch resumes after a crash on either side of direct session removal', async () => {
  for (const source of [phone,null]) {
    const {calls,io}=fixture(source);
    saveSetting('mode','cloud');
    await stageHandoff(next,phone);
    assert.equal(handoffPending(),true);
    const publicValues = JSON.stringify([...prefs.entries()]);
    const protectedIntent = JSON.stringify(await secureGet(marker));
    for (const value of [next.url,next.token,car.vin,phone.owner,phone.deviceId,next.accountScope]) {
      assert.equal(publicValues.includes(value),false);
    }
    assert.equal(protectedIntent.includes(next.token),false);
    assert.equal(protectedIntent.includes(car.nickname),false);
    assert.equal((await resumeHandoff(io))?.accountScope,next.accountScope);
    assert.equal(await resumeHandoff(io),null);
    assert.deepEqual(calls,source ? ['read-local','clear-direct','forget-controls'] : ['read-local','forget-controls']);
    assert.equal(readSetting('mode',''),'backend');
    assert.equal(readSetting('activeVehicle','x'),'');
    assert.equal(await secureGet(marker),null);
    assert.equal(handoffPending(),false);
  }
});

test('a locked vault leaves the handoff retryable without clearing the new pairing', async () => {
  const {calls,io}=fixture(phone);
  await stageHandoff(next,phone);
  await assert.rejects(resumeHandoff({...io, async source(){throw new Error('locked');}}),/locked/);
  assert.ok(handoffPending());
  assert.equal((await loadBackend())?.accountScope,next.accountScope);
  assert.deepEqual(calls,[]);
  assert.ok(await resumeHandoff(io));
});

test('an intervening account, device, or pairing change never erases the new direct login', async () => {
  for (const replacement of [{...phone,owner:'other'},{...phone,deviceId:'different'}]) {
    const {calls,io}=fixture(replacement);
    await stageHandoff(next,phone);
    assert.equal(await resumeHandoff(io),null);
    assert.deepEqual(calls,['read-local']);
    assert.equal(await loadBackend(),null);
    assert.equal(readSetting('mode',''),'cloud');
  }
  const {calls,io}=fixture(phone);
  await stageHandoff(next,phone);
  await saveBackend({...next,url:'https://other.invalid'});
  assert.equal(await resumeHandoff(io),null);
  assert.equal((await loadBackend())?.url,'https://other.invalid');
  assert.deepEqual(calls,[]);
});

test('a new backend-only phone can recover without credentials or a target vehicle', async () => {
  const {calls,io}=fixture(null);
  saveSetting('mode',null);
  await stageHandoff(next,null);
  assert.ok(await resumeHandoff(io));
  assert.deepEqual(calls,['read-local']);
  assert.equal(readSetting('mode',''),'backend');
  assert.equal(readSetting('activeVehicle','x'),'');
  await stageHandoff(next,null);
  await commitHandoff();
  assert.equal(handoffPending(),false);
  assert.equal(await secureGet(marker),null);
});
