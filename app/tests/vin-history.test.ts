import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDataset, saveDataset } from '../src/data/localDatabase.ts';
import { clearVinView, readVinHistory, readVinTrack, type VinSource } from '../src/data/vinHistory.ts';
import { savedLedgerKey, trackPrefix } from '../src/data/ha/cacheKeys.ts';
import { combineTrips, combineCharges } from '../src/data/combinedRecords.ts';
import { includeCopy } from '../src/data/historyCopy.ts';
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
