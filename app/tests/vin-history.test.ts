import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDataset, saveDataset, updateDatasets } from '../src/data/localDatabase.ts';
import { rememberPhoneHistory, clearVinView, readVinHistory, readVinTrack, type VinSource } from '../src/data/vinHistory.ts';
import { ledgerKey, savedLedgerKey, trackPrefix } from '../src/data/ha/cacheKeys.ts';
import { combineTrips, combineCharges } from '../src/data/combinedRecords.ts';
import { copyKey, mergeLocalHistory } from '../src/data/historyTransfer.ts';
import { copyHistory, type HistoryCopy, includeCopy } from '../src/data/historyCopy.ts';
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

test('one-tap merge is local, atomic and idempotent, with destination prices and access taking priority', async () => {
  const vin = 'LFA00000000000008', scope = 'paired-8';
  const owner = {scope,vin,location:false};
  const incoming = {...copyHistory({trips:[{...trip,route:[point]}],charges:[charge]}, true,
    {get:()=>23.45,rate:{get:()=>1.5}}),vin};
  await assert.rejects(mergeLocalHistory({...owner,vin:'LFB00000000000008'},incoming,signal));
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(mergeLocalHistory(owner,incoming,cancelled.signal),{name:'AbortError'});
  assert.equal(await readDataset(copyKey(owner)), undefined);
  await saveDataset('charge-fees:' + scope,[{ids:[incoming.charges[0].id],amount:18}]);
  await Promise.all([mergeLocalHistory(owner,incoming,signal),mergeLocalHistory(owner,incoming,signal)]);
  const saved = (await readDataset<HistoryCopy>(copyKey(owner)))!;
  assert.deepEqual([saved.trips.length,saved.charges.length],[1,1]);
  assert.equal(saved.trips[0].route.length,0);
  assert.equal(saved.charges[0].position,undefined);
  assert.equal(incoming.charges[0].position?.lat,31);
  assert.deepEqual(await readDataset('charge-fees:' + scope),[{ids:[incoming.charges[0].id],amount:18}]);
  assert.deepEqual(await readDataset('charge-rates:' + scope),incoming.rates);
  await assert.rejects(updateDatasets([copyKey(owner),'bad-value'],()=>[null,()=>{}],signal));
  assert.deepEqual(await readDataset(copyKey(owner)),saved);
});
