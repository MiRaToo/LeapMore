import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { exportArchive, InvalidArchive } from '../src/data/ha/exportArchive.ts';
import type { Archive } from '../src/data/ha/archive.ts';

const vehicle = 'test-private-vehicle';
function archive(): Archive {
  return { cursor: 'private-cursor',
    observations: {
      'private-sample': { observation_id:'private-sample', vehicle_id:vehicle, origin:'ha_cloud', layout:'signal_map',
        fidelity:'native_raw', coordinate_system:'wgs84', legacy_record:{secret:'private-note'}, field_schema:'private-schema',
        received_at_ms:20, source_timestamps:{collectTime:12, 'data.sts':'13', extra:123, sts:'private-clock'},
        signals_raw:{soc:'80.5', longitude:105, latitude:31, 2:12, 3:13, speed:0, totalMileage:'private-credential', gearStatus:null,
          1182:-4, 1177:false, unknown:'private-device', batteryVoltage:{location:true}} },
    },
    records: {
      'trip:private-id':{ vehicle_id:vehicle, record_id:'private-id', kind:'trip', phase:'completed', revision:4,
        membership_revision:2, membership_coverage:'complete', observation_count:1,
        boundary_hint:{started_at_ms:10,ended_at_ms:21,secret:'private-legacy'} },
      'charge:private-id':{ vehicle_id:vehicle, record_id:'private-id', kind:'charge', phase:'partial', revision:1,
        membership_coverage:'unavailable' },
    },
    membership:{ 'trip:private-id':{ membership_revision:2, coverage:'complete', observation_ids:['private-sample'] } },
    events:{ 'private-event':{event_id:'private-event',vehicle_id:vehicle,event:'private-request-result',occurred_at_ms:30} },
  };
}

test('the downloadable history is independent of device identity and contains only allowlisted telemetry', async () => {
  const data = archive();
  const result = await exportArchive(data, vehicle, 'private-status');
  assert.match(result.name, /^leapmore-archive-\d{8}-\d{6}\.txt$/);
  const text = await result.file.text();
  assert.doesNotMatch(text, /private|cursor|latitude|longitude|location":true|token/i);
  const rows = text.trimEnd().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(rows[1].signals, {soc:80.5,speed:0,1182:-4,1177:false});
  assert.deepEqual(rows[1].clocks, {collectTime:12,'data.sts':13});
  assert.deepEqual(rows[2].refs, [1]);
  assert.equal(rows[3].coverage, 'unavailable');
  assert.equal(rows[4].event, 'unknown');
  assert.deepEqual(rows[5],{ type:'summary',samples:1,trips:1,charges:1,links:1,events:1,incomplete:1,first:20,last:20 });
  assert.equal(rows[6].sha256, createHash('sha256').update(text.slice(0,text.lastIndexOf('{"sha256"'))).digest('hex'));
  assert.deepEqual(data, archive());
});

test('mixed scopes, missing events, invalid sample references or dangling summaries are never exported', async () => {
  for (const invalid of [
    (data:Archive)=>{data.cursor='';},
    (data:Archive)=>{data.observations['private-sample'].vehicle_id='other';},
    (data:Archive)=>{data.events['private-event'].vehicle_id='other';},
    (data:Archive)=>{data.records['charge:private-id'].vehicle_id='other';},
    (data:Archive)=>{data.membership['trip:private-id'].observation_ids[0]='missing';},
    (data:Archive)=>{data.membership['trip:private-id'].observation_ids.push('private-sample');},
    (data:Archive)=>{data.membership['trip:private-id'].membership_revision=8;},
    (data:Archive)=>{data.records['trip:private-id'].observation_count=3;},
    (data:Archive)=>{delete data.membership['trip:private-id'];},
    (data:Archive)=>{delete data.records['trip:private-id'];},
    (data:Archive)=>{data.events['private-event'].occurred_at_ms=NaN;},
    (data:Archive)=>{data.records['trip:private-id'].boundary_hint!.ended_at_ms=9;},
  ]) {
    const data = archive();
    invalid(data);
    await assert.rejects(exportArchive(data, vehicle), InvalidArchive);
  }
});

test('closing or changing vehicle cancels file generation, including while checks are running', async () => {
  const controller = new AbortController();
  const result = exportArchive(archive(), vehicle, undefined, controller.signal);
  controller.abort();
  await assert.rejects(result, {name:'AbortError'});
  await assert.rejects(exportArchive(archive(), vehicle, undefined, controller.signal), {name:'AbortError'});
});
