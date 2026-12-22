import test from 'node:test';
import assert from 'node:assert/strict';
import { addHistoryCopy, copyHistory, noHistory, includeCopy } from '../src/data/historyCopy.ts';
import { combineTrips, combineCharges } from '../src/data/combinedRecords.ts';
import type { Charge, Trip } from '../src/data/ha/measurements.ts';

const position = { at:1000, lat:35, lon:115, coordinate:'wgs84' as const, private:'private-metadata' };
const trip:Trip = { id:'ha-trip-private', startedAt:1000, endedAt:121000, distanceKm:3, durationMin:2,
  energyKwh:1, efficiency:0.33, avgSpeedKmh:30, pointCount:2, source:'ha', complete:true, gap:false,
  formerIds:['private-id'], route:[position,{ ...position,at:121000 }], speeds:[], batteryTemperatures:[{at:1000,value:-3}] };
const charge:Charge = { id:'ha-charge-private', sampledId:'private-id', source:'ha', startedAt:130000, endedAt:600000, type:'ac',
  kwh:4, gridKwh:4.5, socStart:30, socEnd:40, cost:null, partial:false, position, powers:[], powerTimeline:[{at:130000,value:6}] };
const prices = {get:()=>23.45, rate:{get:()=>0}};
const rows = {trips:[trip],charges:[charge]};

test('local copies omit active sessions, backend identities and optional location while preserving selected measurements', () => {
  const copy = copyHistory({ trips:[trip,{...trip,endedAt:null}], charges:[charge,{...charge,active:true}] }, true, prices);
  assert.equal(copy.trips.length,1);
  assert.equal(copy.charges.length,1);
  assert.doesNotMatch(JSON.stringify(copy), /private|ha-trip|ha-charge/);
  assert.deepEqual(copy.trips[0].batteryTemperatures,trip.batteryTemperatures);
  assert.equal(copy.trips[0].route[0].lat,35);
  assert.equal(copy.charges[0].position?.lon,115);
  assert.equal(copy.fees[0].amount,23.45);
  assert.equal(copy.rates[0].amount,0);
  const narrowed = addHistoryCopy(noHistory, copy, [], [], false);
  assert.doesNotMatch(JSON.stringify(narrowed), /"lat"|"lon"|"position"/);
  assert.equal(narrowed.copy.trips[0].pointCount,0);
  assert.equal(copy.trips[0].route.length,2);
});

test('copies supplement active sources, preserve prior aliases and prices and never double count re-imports', () => {
  const copy = copyHistory(rows,true,prices);
  const first = addHistoryCopy(noHistory, copy, [], [], true);
  const repeated = addHistoryCopy(first.copy, copy, [{...copy.fees[0],amount:0}], first.rates, true);
  assert.equal(repeated.copy.trips.length,1);
  assert.equal(repeated.copy.charges.length,1);
  assert.deepEqual(repeated.fees,[{...copy.fees[0],amount:0}]);
  const result = includeCopy(combineTrips([{...trip,id:'phone'}],[{...trip,id:'new-trip',route:[]}]),
    combineCharges([{...charge,id:'phone-charge'}],[{...charge,id:'new-charge'}]),repeated.copy);
  assert.equal(result.trips.trips.length,1);
  assert.equal(result.charges.charges.length,1);
  assert.equal(result.trips.trips[0].id,'new-trip');
  assert.ok(result.charges.aliases.get('new-charge')?.includes('phone-charge'));
  assert.ok(result.charges.aliases.get('new-charge')?.includes(copy.charges[0].id));
  assert.ok(result.trips.aliases.get('new-trip')?.includes(copy.trips[0].id));
});
