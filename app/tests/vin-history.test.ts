import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDataset, saveDataset, deleteDataset } from '../src/data/localDatabase.ts';
import { rememberPhoneHistory, clearVinView, readVinHistory, readVinTrack, type VinSource } from '../src/data/vinHistory.ts';
import { ledgerKey, savedLedgerKey, trackPrefix } from '../src/data/ha/cacheKeys.ts';
import { combineTrips, combineCharges } from '../src/data/combinedRecords.ts';
import { loadVehicleHistory } from '../src/data/vinHistory.ts';
import { clearVehicleArchive, readVehicleArchive, storeVehicleRows, vehicleHistoryScope } from '../src/data/vehicleHistory.ts';
import { copyHistory, includeCopy } from '../src/data/historyCopy.ts';
import type { Charge, Trip } from '../src/data/ha/measurements.ts';

const settings = { capacityKwh: 60, acEfficiency: 90, dcEfficiency: 90 };
const previous = { localScope:'backend:first:device-a', url:'https://first.example', mappings:{}, auth:'manual' as const, days:30 };
const current = { ...previous, localScope:'backend:second:device-b', url:'https://second.example' };
const signal = new AbortController().signal;
const trip: Trip = { id:'ha-trip-old', source:'ha', startedAt:100000, endedAt:220000, distanceKm:4,
  energyKwh:1, durationMin:2, avgSpeedKmh:30, efficiency:25, pointCount:2, gap:false, complete:true, route:[], speeds:[] };
const point = {at:300000, lat:31, lon:121, coordinate:'wgs84' as const};
const charge: Charge = {id:'ha-charge-old', source:'ha', type:'ac', startedAt:300000, endedAt:600000,
  kwh:7, gridKwh:8, cost:null, partial:false, socStart:20, socEnd:30, powers:[], position:point};
const name = (vin:string, first=false): VinSource => ({owner:(first ? 'a':'b') + vin,
  ledger:savedLedgerKey(first ? previous : current,vin)});
const read = (vin:string, location=true) => readVinHistory(vin.toLowerCase(),name(vin),location,settings,signal);

test('two pairings, same VIN: old completed rows, charges, rates and local route, current records win overlaps', async () => {
  const vin = 'LFA00000000000001', old = name(vin,true);
  await readVinHistory(vin,old,true,settings,signal);
  await saveDataset(old.ledger!,{trips:[trip,{...trip,endedAt:null}],charges:[charge,{...charge,active:true}]});
  await saveDataset('charge-fees:'+old.owner,[{ids:[charge.id],amount:23.45}]);
  await saveDataset('charge-rates:'+old.owner,[{ids:[charge.id],amount:0}]);
  await saveDataset(trackPrefix(previous,vin)+'"old":20000',[{at:120000,position:{...point,at:120000}},{at:999999}]);
  const rows = await read(vin);
  assert.deepEqual([rows.trips.length,rows.charges.length],[1,1]);
  assert.equal(rows.charges[0].position?.lat,31);
  assert.equal(rows.fees.get(rows.charges[0].id),23.45);
  assert.equal(rows.rates.get(rows.charges[0].id),0);
  assert.equal((await readVinTrack(rows.tracks.get(rows.trips[0].id)!,rows.trips[0],false)).length,1);
  assert.doesNotMatch(JSON.stringify(rows), /ha-trip-old|ha-charge-old/);
  const merged = includeCopy(combineTrips([], [{...trip,id:'new'}]),combineCharges([],[{...charge,id:'new'}]),rows);
  assert.deepEqual(merged.trips.trips.map(t=>t.id),['new']);
  assert.deepEqual(merged.charges.charges.map(t=>t.id),['new']);
  assert.equal(rows.fees.get(merged.charges.aliases.get('new')![0]),23.45);
  const narrowed = await read(vin,false);
  assert.equal(narrowed.tracks.size,0);
  assert.doesNotMatch(JSON.stringify(narrowed), /"lat"|"lon"|"position"/);
  assert.equal(narrowed.charges.length,1);
  assert.equal(narrowed.fees.get(narrowed.charges[0].id),23.45);
});

test('0.2.0 stored ledger, distinct full VIN despite matching suffix, no recovery of current deleted rows', async () => {
  const vin='LFA00000000000002';
  await saveDataset(savedLedgerKey(previous,vin),{trips:[trip],charges:[charge]});
  await saveDataset(savedLedgerKey(current,vin),{trips:[{...trip,startedAt:900000,endedAt:990000}],charges:[]});
  assert.equal((await read(vin)).trips.length,1);
  assert.equal((await read('LFB00000000000002')).trips.length,0);
  await assert.rejects(read('000002'));
  await clearVinView(vin,name(vin).owner);
  assert.equal((await read(vin)).trips.length,0);
  assert.ok(await readDataset(savedLedgerKey(previous,vin)));
});

test('only verified phone bindings and completed, non-removed rows join the next account', async () => {
  const vin='LFA00000000000003', old={...name(vin,true),phone:'phone:first'};
  await readVinHistory(vin,old,true,settings,signal);
  await saveDataset('cloud-charges:'+old.phone,{rows:[charge]});
  await saveDataset(old.ledger!,{trips:[trip],charges:[]});
  await saveDataset('deleted-trips:'+old.owner,[trip.id]);
  assert.equal((await read(vin)).trips.length,0);
  assert.equal((await read(vin)).charges.length,1);
  assert.equal((await read('LFB00000000000003')).charges.length,0);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readVinHistory(vin,old,true,settings,controller.signal),{name:'AbortError'});
});

test('direct login → backend without opening records: retain verified old phone data and legacy prices', async () => {
  const vin = 'LFA00000000000004', phone = 'old:second';
  await saveDataset('cloud-charges:' + phone, {rows:[charge]});
  await saveDataset('cloud-frames:' + phone, ['parked', 'driving', 'driving', 'parked'].map((motion, index) => ({
    at: 1_700_000_000_000 + index * 6000, data: {motion, odometer: [100, 100, 103, 105][index]},
    changed: ['power', 'speed', 'odometer'],
  })));
  await saveDataset('charge-fees:' + JSON.stringify(['phone', phone]), [{ids:[charge.id],amount:23.45}]);
  assert.equal((await read(vin)).charges.length, 0, 'opaque phone ID alone is insufficient');
  const cars = [{id:'first',vin:'LFA00000000000005'}, {id:'second',vin:vin.toLowerCase()}];
  await Promise.all([rememberPhoneHistory('old', cars), rememberPhoneHistory('old', cars)]);
  const result = await read(vin, false);
  assert.equal(result.charges.length, 1);
  assert.equal(result.trips.length, 1);
  assert.equal(result.trips[0].distanceKm, 5);
  assert.equal(result.fees.get(result.charges[0].id), 23.45);
  assert.equal(result.charges[0].position, undefined);
  assert.equal((await read(cars[0].vin)).charges.length, 0);
  assert.equal((await readDataset<VinSource[]>('vin-history-sources:' + vin))?.filter(s => s.phone === phone).length, 1);
  await rememberPhoneHistory('old', [{id:'second',vin:cars[0].vin}]);
  assert.equal((await read(vin)).charges.length, 0, 'reused ID must be quarantined for both VINs');
  assert.equal((await read(cars[0].vin)).charges.length, 0);
});

test('expired shares, denied mileage, and incomplete VINs cannot index old phone rows', async () => {
  const vin = 'LFA00000000000006';
  for (const id of ['expired','denied','short']) await saveDataset('cloud-charges:old:' + id,{ rows:[charge] });
  await rememberPhoneHistory('old', [
    {id:'expired',vin,shared:true,shareExpiresAt:1,grants:{mileage:true,location:true,control:false}},
    {id:'denied',vin,grants:{mileage:false,location:true,control:false}},
    {id:'short',vin:vin.slice(-6)},
  ]);
  assert.equal((await read(vin)).charges.length,0);
});

test('old scoped window is used only if saved records are missing', async () => {
  const vin = 'LFA00000000000007';
  await saveDataset(ledgerKey(previous,vin), {trips:[trip],charges:[{...charge,powers:undefined}]});
  await saveDataset(ledgerKey(current,vin), {trips:[{...trip,startedAt:700000,endedAt:950000}],charges:[]});
  const rows = await read(vin);
  assert.deepEqual([rows.trips.length,rows.charges.length],[1,1]);
  await saveDataset(savedLedgerKey(previous,vin), {trips:[],charges:[]});
  assert.equal((await read(vin)).trips.length,0);
});

const load = (vin:string, location = true, first = false) =>
  loadVehicleHistory(vin,name(vin, first),location,settings,signal);

test('upgrade imports current and previous ledgers, phone caches and standalone copies without consuming them', async () => {
  const vin = 'LFA00000000000008', old = name(vin,true), current = name(vin);
  const original = {trips:[trip],charges:[charge]};
  const duplicate = copyHistory(original,true);
  const independent = copyHistory({trips:[{...trip,startedAt:2e6,endedAt:3e6}],charges:[]},true);
  const legacy = 'copied-history:' + JSON.stringify([current.owner,vin]);
  await saveDataset(old.ledger!,original);
  await saveDataset(current.ledger!,duplicate);
  await saveDataset(legacy,independent);
  await saveDataset('charge-fees:' + old.owner,[{ids:[charge.id],amount:23.45}]);
  await saveDataset('charge-rates:' + old.owner,[{ids:[charge.id],amount:0}]);
  await rememberPhoneHistory('account-8',[{id:'phone',vin}]);
  await saveDataset('cloud-charges:account-8:phone',{rows:[{...charge,startedAt:4e6,endedAt:5e6}]});
  const before = await load(vin);
  assert.deepEqual([before.trips.length,before.charges.length],[2,2]);
  assert.deepEqual(await readDataset(old.ledger!),original);
  assert.deepEqual(await readDataset(legacy),independent);
  await Promise.all([load(vin), load(vin,false,true)]);
  for (const key of [old.ledger!, current.ledger!,legacy,'cloud-charges:account-8:phone','charge-fees:'+old.owner,'charge-rates:'+old.owner]) await deleteDataset(key);
  const after = await load(vin,true,true);
  assert.deepEqual([after.trips.length,after.charges.length],[2,2]);
  assert.equal(after.fees.get(duplicate.charges[0].id),23.45);
  assert.equal(after.rates.get(duplicate.charges[0].id),0);
  assert.equal(after.charges.find(row=>row.id===duplicate.charges[0].id)?.position?.lat,31);
  assert.equal((await load('LFB00000000000008')).charges.length,0);
  assert.equal(vehicleHistoryScope(vin),vehicleHistoryScope(vin.toLowerCase()));
  assert.throws(()=>vehicleHistoryScope('000008'));
});

test('an interrupted upgrade leaves the input usable and a restricted reader cannot destroy saved locations', async () => {
  const vin = 'LFA00000000000009', original = { trips:[{...trip,route:[{...point,at:120000}]}],charges:[charge] };
  const owner = name(vin);
  await saveDataset(owner.ledger!,original);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(loadVehicleHistory(vin,owner,true,settings,abort.signal),{name:'AbortError'});
  assert.deepEqual(await readDataset(owner.ledger!),original);
  assert.equal((await readVehicleArchive(vin,true,signal)).trips.length,0);
  const limited = await load(vin,false);
  assert.doesNotMatch(JSON.stringify(limited), /"lat"|"lon"|"position"/);
  await load(vin,true);
  await deleteDataset(owner.ledger!);
  await storeVehicleRows(vin,original,false,signal);
  const restored = await load(vin,true,true);
  assert.equal(restored.trips[0].route.length,1);
  assert.equal(restored.charges[0].position?.lat,31);
  assert.doesNotMatch(JSON.stringify(await load(vin,false)), /"lat"|"lon"|"position"/);
  await assert.rejects(async()=>storeVehicleRows('LFB00000000000009',original,true,signal,restored));
});

test('clear applies only to this VIN, and stale snapshots cannot re-import old rows', async () => {
  const vin='LFA00000000000010', other='LFB00000000000010';
  for (const car of [vin,other]) {
    await saveDataset(name(car,true).ledger!,{ trips:[trip],charges:[charge] });
    await load(car);
    await saveDataset('charge-fees:'+vehicleHistoryScope(car),[{ids:['test'],amount:7}]);
  }
  await clearVehicleArchive(vin);
  await storeVehicleRows(vin,{trips:[trip],charges:[charge]},true,signal);
  for (const first of [true,false]) assert.equal((await load(vin,true,first)).trips.length,0);
  assert.equal(await readDataset('charge-fees:'+vehicleHistoryScope(vin)),undefined);
  assert.equal((await load(other)).trips.length,1);
  assert.ok(await readDataset('charge-fees:'+vehicleHistoryScope(other)));
  assert.ok(await readDataset(name(vin,true).ledger!));
});

test('an unreadable legacy bucket does not block another source and retries on the next open', async () => {
  const vin='LFA00000000000011', old = name(vin,true);
  await saveDataset(old.ledger!,{trips:null});
  await saveDataset(name(vin).ledger!,{trips:[],charges:[charge]});
  const partial = await load(vin);
  assert.ok(partial.incomplete);
  assert.equal(partial.charges.length,1);
  await saveDataset(old.ledger!,{trips:[trip],charges:[]});
  const repaired = await load(vin);
  assert.ok(!repaired.incomplete);
  assert.equal(repaired.trips.length,1);
});

test('saved high-resolution and preview routes survive source removal without leaking through a narrower grant', async () => {
  const vin = 'LFA00000000000012', source = name(vin,true).ledger!;
  await saveDataset(source,{trips:[trip],charges:[]});
  const keys = [20000,120].map(size=>trackPrefix(previous,vin)+'"old":'+size);
  for (const key of keys) await saveDataset(key,[{at:110000,position:{...point,at:110000}}]);
  await load(vin);
  for (const key of [source,...keys]) await deleteDataset(key);
  const full = await load(vin);
  const track = full.tracks.get(full.trips[0].id)!;
  assert.equal((await readVinTrack(track,full.trips[0],true))[0].position?.lat,31);
  assert.equal((await readVinTrack(track,full.trips[0],false))[0].position?.lat,31);
  assert.equal((await load(vin,false)).tracks.size,0);
  await clearVehicleArchive(vin);
  assert.equal((await readVinTrack(track,full.trips[0],false)).length,0);
});

test('older 90-day cache and later 7-day cache are both recovered if no saved ledger exists', async () => {
  const vin='LFA00000000000013';
  await saveDataset(ledgerKey({...previous,days:90},vin),{trips:[trip],charges:[]});
  await saveDataset(ledgerKey({...previous,days:7},vin),{trips:[{...trip,id:'ha-trip-new',startedAt:9e6,endedAt:10e6}],charges:[charge]});
  const upgraded=await load(vin);
  assert.deepEqual([upgraded.trips.length,upgraded.charges.length],[2,1]);
});

test('quota failure rolls back all VIN writes, legacy sources remain readable and retry works', async () => {
  const vin='LFA00000000000014', source=name(vin,true).ledger!;
  await saveDataset(source,{trips:[trip],charges:[charge]});
  const put=IDBObjectStore.prototype.put;
  let writes=0;
  IDBObjectStore.prototype.put=function(value,key) {
    if (String(key).startsWith('records:'+vehicleHistoryScope(vin)+':') && ++writes===2) {
      throw new DOMException('Synthetic quota','QuotaExceededError');
    }
    return put.call(this,value,key);
  };
  try {
    const first=await load(vin);
    assert.equal(first.incomplete,true);
    assert.deepEqual([first.trips.length,first.charges.length],[1,1]);
  } finally { IDBObjectStore.prototype.put=put; }
  const partial=await readVehicleArchive(vin,true,signal);
  assert.deepEqual([partial.trips.length,partial.charges.length],[0,0]);
  assert.ok(await readDataset(source));
  await load(vin);
  const retry=await readVehicleArchive(vin,true,signal);
  assert.deepEqual([retry.trips.length,retry.charges.length],[1,1]);
});
