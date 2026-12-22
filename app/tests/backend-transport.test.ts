import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { Capacitor } from '@capacitor/core';
import {
  backendAddress, clearBackend, loadBackend, pairBackend, rememberBackendVehicles,
  requestBackend, saveBackend, renewStudioToken, usingBackendHistory, type BackendConnection,
} from '../src/data/ha/backend.ts';
import { studioAddress, studioOrigin } from '../src/data/backend/studio.ts';
import { invalidateHAWork, testConnection, withHAToken } from '../src/data/ha/client.ts';
import { syncArchive } from '../src/data/ha/archive.ts';
import { archiveReader, archiveHead, type ArchiveSnapshot } from '../src/data/ha/archiveStore.ts';
import { HA_KEY, type HAConfig } from '../src/data/ha/schema.ts';
import { secureGet, secureRemove, secureSet } from '../src/platform/secure.ts';
import { readDataset, saveSetting } from '../src/data/localDatabase.ts';
import type { Vehicle } from '../src/data/types.ts';

const url = 'https://backend.invalid/root';
const token = 'fixture-token-'.repeat(3);
const car: Vehicle = { id:'one', vin:'TEST0000000000001', nickname:'模拟车', model:'C10', year:2026, source:'live',
  grants:{location:false, mileage:true, control:false}, shared:true };
const device: BackendConnection = { url, kind:'server', token, deviceId:'test-device', instanceId:'test:store',
  accountScope:'backend:test%3Astore:test-device', vehicles:[car] };
const ha: HAConfig = { url, auto:true, days:30, auth:'manual', mappings:{} };
const recordKey = 'backend-records:' + '0'.repeat(32);
const setup = new Map<string,string>();
const nativeFetch = globalThis.fetch, nativeWs = globalThis.WebSocket;
Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
  getItem:(k:string) => setup.get(k) ?? null, setItem:(k:string,v:string) => setup.set(k,v),
}});
afterEach(async () => {
  globalThis.fetch = nativeFetch;
  globalThis.WebSocket = nativeWs;
  invalidateHAWork();
  setup.clear();
  await Promise.all([clearBackend(), secureRemove(recordKey), secureRemove(HA_KEY)]);
});
const call = (handler:(op:string, body:Record<string, unknown>) => unknown) => {
  globalThis.fetch = async (destination, options) => {
    assert.ok(String(destination).startsWith(url + '/api/v1/'));
    const op = String(destination).slice((url + '/api/v1/').length);
    assert.equal(options?.redirect,'error');
    assert.equal(options?.credentials,'omit');
    assert.equal(options?.referrerPolicy,'no-referrer');
    assert.equal(options?.cache,'no-store');
    assert.equal(new Headers(options?.headers).get('authorization'), op === 'pair' ? null : 'Bearer ' + token);
    const body = JSON.parse(String(options!.body));
    assert.ok(!('access_token' in body || 'token' in body));
    return Response.json({result:await handler(op,body)});
  };
};

test('hosted pairing negotiates one app header and never retries a denial with the gateway header', async () => {
  const field = 'X-LeapMore-Authorization';
  for (const purpose of [undefined, 'history'] as const) {
    let sends = 0;
    globalThis.fetch = async (url, options) => {
      const request = JSON.parse(String(options?.body));
      const headers = new Headers(options?.headers);
      assert.equal(headers.get('Authorization'), null);
      if (String(url).endsWith('/pair')) {
        assert.equal(request.purpose, purpose);
        assert.equal(headers.get(field), null);
        return Response.json({ result: { device_id: request.device_id, protocol_version: 1,
          instance_id: device.instanceId, token, auth_header: field } });
      }
      assert.equal(headers.get(field), 'Bearer ' + token);
      if (String(url).endsWith('/vehicles')) return Response.json({ result: [car] });
      sends++;
      return Response.json({error: {code:'unauthorized'}}, {status:401});
    };
    const link = await pairBackend('server', url, 'fixture-pair', undefined, purpose);
    assert.equal(link.authHeader, field);
    if (purpose) await secureSet(recordKey, link);
    else await saveBackend(link);
    const restored = (await loadBackend(purpose ? recordKey : undefined))!;
    assert.equal(restored.authHeader, field);
    await assert.rejects(requestBackend(restored, purpose ? 'history/v1/info' : 'state'), {code:'unauthorized'});
    await assert.rejects(requestBackend({...restored, authHeader: 'Cookie' as never}, 'vehicles'), {code:'unauthorized'});
    assert.equal(sends, 1);
  }
});

const gatewayToken = 'ms-' + 'test-only-fake'.repeat(3);
const api = 'https://studio-example-demo-car.api-inference.modelscope.net';
const authHeader = 'X-LeapMore-Authorization';
const studioDevice = { ...device, url: api, authHeader, studioToken: gatewayToken } as const;

test('Studio recognizes official addresses but rejects inputs containing credentials, redirects and look-alike domains', async () => {
  for (const origin of ['https://www.modelscope.cn/studios/Example/demo-car', 'https://modelscope.cn/studios/example/demo-car/settings/',
    'https://example-demo-car.ms.show', api, api + '/']) assert.equal(studioAddress(origin), api);
  let sent = 0;
  globalThis.fetch = async () => { sent++; throw new Error('no HTTP request expected'); };
  for (const url of ['https://example-demo-car.ms.show.evil.invalid', 'https://demo.ms.show/?studio_token=test',
    'http://demo.ms.show', 'https://demo.ms.show:443', 'https://user@demo.ms.show/', 'https://demo.ms.show/path',
    api + '/a/..', api + '?token=1', api + '#fragment', api + '@evil.invalid', api + '.invalid',
    'https://a.b.ms.show', 'https://-test.ms.show', 'https://' + 'x'.repeat(57) + '.ms.show']) {
    assert.equal(studioAddress(url), undefined);
    await assert.rejects(pairBackend('server', url, 'fixture-code', undefined, undefined, false, gatewayToken), {code:'studio_address'});
    await assert.rejects(requestBackend({...studioDevice, url}, 'vehicles'), {code:'studio_auth'});
  }
  assert.ok(studioOrigin(api));
  for (const change of [{kind:'ha' as const}, {authHeader:undefined}, {studioToken:undefined},
    {token:gatewayToken}, {studioToken:'ms-bad\nheader-value'}]) {
    await assert.rejects(requestBackend({...studioDevice, ...change}, 'vehicles'), {code:'studio_auth'});
  }
  await assert.rejects(pairBackend('server',api,'fixture-code'), {code:'studio_token'});
  await assert.rejects(pairBackend('server',url,gatewayToken), {code:'invalid_format'});
  assert.equal(sent, 0);
});

test('Studio platform and device headers stay separate for both modes, controls and history', async () => {
  for (const history of [false, true]) {
    const calls: string[] = [];
    globalThis.fetch = async (url, opts) => {
      const operation = String(url).slice((api+'/api/v1/').length);
      assert.ok(String(url).startsWith(api + '/api/v1/'));
      calls.push(operation);
      const headers = new Headers(opts?.headers);
      assert.equal(headers.get('authorization'), 'Bearer ' + gatewayToken);
      assert.equal(headers.get(authHeader), operation === 'pair' ? null : 'Bearer ' + token);
      assert.equal(opts?.redirect, 'error');
      assert.equal(opts?.credentials, 'omit');
      assert.ok(!String(opts?.body).includes(gatewayToken));
      const params = JSON.parse(String(opts?.body));
      if (operation === 'pair') {
        assert.equal(params.purpose, history ? 'history' : undefined);
        return Response.json({result:{device_id:params.device_id, instance_id:'sim', protocol_version:1, token, auth_header:authHeader}});
      }
      const vehicle = {...car,grants:{...car.grants,control:!history}};
      if (operation === 'vehicles') return Response.json({result:[vehicle]});
      return Response.json({result:{ok:true}});
    };
    const link = await pairBackend('server','https://example-demo-car.ms.show','fixture-code',
      undefined,history?'history':undefined,false,gatewayToken);
    if (history) await secureSet(recordKey, link);
    else await saveBackend(link);
    const saved = (await loadBackend(history ? recordKey : undefined))!;
    assert.equal(saved.vehicles[0].grants?.control, !history);
    if (!history) await requestBackend(saved,'control/submit',{vehicle_ref:car.id});
    await usingBackendHistory(saved, channel => channel.command('trips/list',{}));
    assert.deepEqual(calls, ['pair','vehicles', ...history?[]:['control/submit'],'history/trips/list']);
    assert.ok(!JSON.stringify([...setup]).includes(gatewayToken));
  }
});

test('a rejected platform credential does not revoke a device or replay commands and can be renewed without pairing', async () => {
  await saveBackend(studioDevice);
  const fresh = gatewayToken+'new';
  let attempts=0;
  globalThis.fetch = async (url, opts) => {
    attempts++;
    const h=new Headers(opts?.headers);
    if (h.get('authorization') === 'Bearer '+fresh) {
      assert.ok(String(url).endsWith('/vehicles'));
      assert.equal(h.get(authHeader),'Bearer '+token);
      return Response.json({result:[car]});
    }
    return Response.json({error:{message:'rejected',request_id:'stub'}},{status:401});
  };
  await assert.rejects(requestBackend(studioDevice, 'control/submit'), {code:'studio_auth'});
  assert.equal(attempts,1);
  await assert.rejects(renewStudioToken(studioDevice,gatewayToken), {code:'studio_auth'});
  assert.deepEqual(await loadBackend(), studioDevice);
  const changed = await renewStudioToken(studioDevice, fresh);
  assert.deepEqual(changed,{...studioDevice,studioToken:fresh});
  await rememberBackendVehicles(studioDevice, []);
  assert.deepEqual(await loadBackend(),changed);
  globalThis.fetch=async()=>Response.json({error:{code:'unauthorized'}},{status:401});
  await assert.rejects(requestBackend(changed,'vehicles'),{code:'unauthorized'});
  assert.equal(attempts,3);
});

test('invalid auth_header is rejected before reusing an issued device token', async () => {
  let called = 0;
  globalThis.fetch = async (_, options) => {
    called++;
    return Response.json({result:{device_id: JSON.parse(String(options?.body)).device_id,
      protocol_version: 1, instance_id: device.instanceId, token, auth_header: 'X-Untrusted'}});
  };
  await assert.rejects(pairBackend('server', url, 'fixture-pair'), {code:'invalid_response',invitationUsed:true});
  assert.equal(called, 1);
});

test('paired addresses always use HTTPS outside the local test process and never expose rejected input', () => {
  for (const s of ['https:/host', 'https:///host', 'http://192.168.0.4', 'https://a:b@host', 'https://a\nb',
    'file:///tmp', 'https://host?token=private', 'https://host/#', 'https://host/abc%2Fhost', 'https://a\\b']) {
    assert.throws(() => backendAddress(s), {code:'invalid_address'});
  }
  assert.equal(backendAddress('https://SERVER.invalid/root///'), 'https://server.invalid/root');
  assert.equal(backendAddress('http://127.0.0.1:7860/'), 'http://127.0.0.1:7860');
  assert.equal(backendAddress('http://[::1]:7860/'), 'http://[::1]:7860');
});

test('record-only storage cannot fall through to the controller and delayed refresh cannot restore a signed-out device', async () => {
  await saveBackend(device);
  assert.deepEqual(await loadBackend(), device);
  assert.equal(await loadBackend(recordKey), null);
  for (const invalid of ['','leapmore-backend','backend-records:bad']) {
    await assert.rejects(loadBackend(invalid), {code:'unauthorized'});
  }
  await secureSet(recordKey, {...device, vehicles:[{...car, grants:{...car.grants, control:true}}]});
  await assert.rejects(loadBackend(recordKey), {code:'forbidden'});
  await Promise.all([clearBackend(), rememberBackendVehicles(device,[car])]);
  assert.equal(await loadBackend(), null);
  await assert.rejects(saveBackend({...device, accountScope:'other'}), {code:'unauthorized'});
  assert.equal(await loadBackend(), null);
});

test('pairing binds a per-device ID, removes unusable authorizations and narrows history grants', async () => {
  for (const variant of ['unsupported','overbroad','expired','ok']) {
    const operations:string[] = [];
    let id:unknown;
    call((op,body) => {
      operations.push(op);
      if (op === 'pair') {
        assert.equal(body.purpose,'history');
        id = body.device_id;
        return {device_id:id, token, instance_id:'s', protocol_version: variant === 'unsupported' ? 3 : 1};
      }
      if (op === 'vehicles') return [{...car, shareExpiresAt:variant === 'expired' ? 1 : 0,
        grants:{...car.grants, control:variant === 'overbroad'}}];
      assert.equal(op,'devices/revoke');
      assert.equal(body.device_id,id);
      return {revoked:true};
    });
    const pairing = pairBackend('server',url,'private-test-code',undefined,'history');
    if (variant === 'ok') {
      const connection = await pairing;
      assert.equal(connection.deviceId, id);
      assert.deepEqual(operations,['pair','vehicles']);
    } else {
      await assert.rejects(pairing, {code:variant === 'unsupported' ? 'invalid_response' :
        variant === 'overbroad' ? 'forbidden' : 'vehicle_unavailable'});
      assert.equal(operations.at(-1),'devices/revoke');
    }
    assert.equal(await loadBackend(),null);
  }
});

test('full pairing without a phone key preserves server permissions and never starts key enrollment', async t => {
  let platform = 'web';
  t.mock.method(Capacitor, 'getPlatform', () => platform);
  t.mock.method(Capacitor, 'isNativePlatform', () => false);
  t.mock.method(Capacitor, 'isPluginAvailable', () => false);
  const allowed = { ...car, carType: 'C10', commandRights: ['110'],
    grants: { control: true, location: true, mileage: true },
    backendAccess: { control: true, historyOnly: false, bluetoothStatus: true, media: true } };
  for (platform of ['ios', 'web', 'android']) {
    const operations: string[] = [];
    call((op, body) => {
      operations.push(op);
      if (op === 'pair') {
        assert.deepEqual(Object.keys(body).sort(), ['code', 'device_id', 'label']);
        assert.equal(body.label, 'LeapMore · ' + platform);
        return { device_id: body.device_id, token, instance_id: 's', protocol_version: 1 };
      }
      assert.equal(op, 'vehicles');
      return [allowed];
    });
    const connection = await pairBackend('server', url, 'full-code');
    assert.deepEqual(connection.vehicles, [allowed]);
    assert.deepEqual(operations, ['pair', 'vehicles']);
  }
});

test('timeout or redirect during command submission is treated as unknown delivery with no automatic retry', async () => {
  let count = 0;
  globalThis.fetch = async (_url, options) => {
    count++;
    assert.equal(options?.redirect,'error');
    throw new TypeError('simulated network failure');
  };
  await assert.rejects(requestBackend(device,'control/submit'), {code:'delivery_unknown'});
  await assert.rejects(requestBackend(device,'../admin/v1/logout'), {code:'invalid_format'});
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(requestBackend(device,'state',{},abort.signal), {name:'AbortError'});
  assert.equal(count,1);
});

test('HA token is not sent to another origin and a delayed OAuth refresh cannot overwrite a replacement login', async () => {
  saveSetting('haSettings',ha);
  const auth = {origin:url, access:'old', client:'local', refresh:'temporary', expiresAt:1};
  await secureSet(HA_KEY,auth);
  let sends = 0;
  let release!:() => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  globalThis.fetch = async (dest,options) => {
    sends++;
    assert.equal(dest,url + '/auth/token');
    assert.equal(options?.redirect,'error');
    assert.equal(options?.credentials,'omit');
    await delay;
    return Response.json({access_token:'late', expires_in:300});
  };
  await assert.rejects(testConnection('https://other.invalid',auth), {status:401});
  await assert.rejects(requestBackend({...device,kind:'ha',url:'https://other.invalid'},'state'), {code:'ha_auth'});
  assert.equal(sends,0);
  const pending = withHAToken(ha, async () => { throw Error('unexpected action'); });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends,1);
  invalidateHAWork();
  const replacement = {origin:url,access:'new'};
  await secureSet(HA_KEY, replacement);
  release();
  await assert.rejects(pending, {status:401});
  assert.deepEqual(await secureGet(HA_KEY),replacement);
});

test('HA device permission is separate from an unavailable vehicle list and unsupported older integrations', async () => {
  saveSetting('haSettings',ha);
  await secureSet(HA_KEY,{origin:url,access:'HA-only'});
  const paired = { ...device, kind: 'ha' as const };
  const sent: string[] = [];
  let legacy = false;
  class WS {
    static OPEN = 1;
    readyState = 1;
    onmessage?: (frame: { data: string }) => void;
    constructor(dest: URL) {
      assert.equal(dest.href, 'wss://backend.invalid/root/api/websocket');
      this.reply({ type: 'auth_required' });
    }
    reply(body: unknown) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(body) })); }
    send(msg: string) {
      const row = JSON.parse(msg);
      if (row.type === 'auth') {
        assert.equal(row.access_token, 'HA-only');
        this.reply({ type: 'auth_ok' });
        return;
      }
      assert.equal(row.device_token, token);
      sent.push(row.type);
      const list = row.type === 'leapmotor/app/v1/vehicles';
      assert.deepEqual(row.params, list ? {} : { vehicle_ref: car.id });
      const code = list ? 'upstream_unavailable' : legacy ? 'unsupported' : undefined;
      this.reply({ type: 'result', id: row.id, success: !code,
        ...(code ? { error: { code } } : { result: { vehicleId: car.id, control: false } }) });
    }
    close() {}
  }
  globalThis.WebSocket = WS as unknown as typeof WebSocket;
  await assert.rejects(requestBackend(paired, 'vehicles'), { code: 'upstream_unavailable' });
  const permissions = () => requestBackend(paired, 'devices/access', { vehicle_ref: car.id });
  assert.deepEqual(await permissions(), { vehicleId: car.id, control: false });
  legacy = true;
  await assert.rejects(permissions(), { code: 'unsupported' });
  assert.deepEqual(sent, ['vehicles', 'devices/access', 'devices/access'].map(op => 'leapmotor/app/v1/' + op));
});

test('HA history authenticates once and uses one socket for consecutive pages', async () => {
  saveSetting('haSettings',ha);
  await secureSet(HA_KEY,{origin:url,access:'HA-only'});
  let sockets = 0, closed = 0;
  const sent:string[] = [];
  class WS {
    static OPEN = 1;
    readyState = 1;
    onmessage?:(frame:{data:string})=>void;
    constructor(dest:URL) {
      sockets++;
      assert.equal(dest.href,'wss://backend.invalid/root/api/websocket');
      this.reply({type:'auth_required'});
    }
    reply(body:unknown) { queueMicrotask(() => this.onmessage?.({data:JSON.stringify(body)})); }
    send(msg:string) {
      const row=JSON.parse(msg);
      sent.push(row.type);
      if (row.type === 'auth') {
        assert.deepEqual(row,{type:'auth',access_token:'HA-only'});
        this.reply({type:'auth_ok'});
      } else {
        assert.equal(row.device_token,token);
        assert.equal(row.params.vehicle_ref,'one');
        this.reply({type:'result',success:true,id:row.id,result:row.id});
      }
    }
    close() { closed++; }
  }
  globalThis.WebSocket = WS as unknown as typeof WebSocket;
  const results = await usingBackendHistory({...device,kind:'ha'}, async channel => {
    const params = {vehicle_ref:'one'};
    return [await channel.command('v1/info',params),await channel.command('v1/bootstrap',params),
      await channel.command('v1/pull',params)];
  });
  assert.deepEqual(results,[1,2,3]);
  assert.equal(sockets,1);
  assert.equal(closed,1);
  assert.deepEqual(sent,['auth',...['v1/info','v1/bootstrap','v1/pull'].map(x=>'leapmotor/app/v1/history/'+x)]);
});

test('restricted archive omits coordinates and commits the cursor only after all pages and membership checks pass',async t => {
  await import('fake-indexeddb/auto');
  const writes = new Map<IDBTransaction, IDBValidKey[]>();
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, value: unknown, key: IDBValidKey) {
    const batch = writes.get(this.transaction) ?? [];
    batch.push(key);
    writes.set(this.transaction, batch);
    return put.call(this, value, key);
  });
  await secureSet(recordKey,device);
  const config={...ha,backendScope:device.accountScope,localScope:device.accountScope+':no-position',
    backendVehicle:car.id,recordKey,hideLocation:true};
  const scope = {source_id:'source', dataset_id:'dataset',vehicle_id:'archive-car'};
  const obs={vehicle_id:'archive-car',observation_id:'sample',origin:'leapmotor_cloud',
    fidelity:'native_raw',layout:'signal_map',field_schema:'v1',received_at_ms:10,coordinate_system:'wgs84',
    signals_raw:{'2':12,'3':34,'1182':0,latitude:34,longitude:12,other:{position:true}},
    source_timestamps:{sts:10,position:34},legacy_record:{position:true}};
  const trip={record_id:'r',vehicle_id:'archive-car',kind:'trip',membership_revision:1};
  let phase='initial';
  call((op,body)=>{
    assert.equal(body.omit_location,true);
    if(op==='history/v1/info')return {...scope,protocol_version:1,ready:true,membership_contract_version:1,
      supports_omit_location: phase!=='old'};
    if(op==='history/v1/bootstrap')return {...scope,cursor:'c1',has_more:false,items:[
      {entity_type:'observation',data:obs},{entity_type:'record',data:trip}]};
    if(op==='history/v1/pull'){
      assert.equal(body.cursor,'c1');
      return {...scope,has_more:false,next_cursor:'c2',changes:[
        {entity_id:'sample',op:'observation.upsert',data:{...obs,signals_raw:{'2':1, '1204':55}}},
        {entity_id:'r',op:'record.upsert',data:{...trip,membership_revision:2}}]};
    }
    assert.equal(op,'history/v2/membership');
    return {...scope,...trip,membership_revision:phase==='initial'?1:2,coverage:'complete',
      observation_ids:['sample'],has_more:false,vehicle_id:phase==='bad'?'other':'archive-car'};
  });
  const sync=()=>syncArchive(config,scope.vehicle_id,new AbortController().signal);
  const sample = async (snapshot:ArchiveSnapshot) => (await archiveReader(snapshot).observations().next()).value!.sample;
  const initial=await sync();
  const first=await sample(initial);
  assert.deepEqual(first.signals_raw,{'1182':0});
  assert.deepEqual(first.source_timestamps,{sts:10});
  assert.equal(first.coordinate_system,'unknown');
  assert.ok(!first.legacy_record);
  const head=archiveHead(config,scope.vehicle_id);
  assert.deepEqual(await readDataset(head),initial);
  assert.equal(writes.size,2);
  const [reservation] = writes.keys();
  assert.deepEqual(writes.get(reservation), [head + ':staging']);
  writes.delete(reservation);
  phase='bad';
  await assert.rejects(sync(),{code:'scope'});
  phase='old';
  await assert.rejects(sync(),{code:'unsupported'});
  assert.equal(writes.size,1);
  assert.equal((await readDataset<ArchiveSnapshot>(head))?.cursor,'c1');
  assert.deepEqual((await sample(initial)).signals_raw,{'1182':0});
  phase='ok';
  const advanced=await sync();
  assert.equal(advanced.cursor,'c2');
  assert.deepEqual((await sample(advanced)).signals_raw,{'1204':55});
  assert.deepEqual(await readDataset(head),advanced);
  assert.equal(writes.size,2);
  for (const keys of writes.values()) {
    // Every update must publish the observations, relation and cursor in one transaction.
    assert.ok(keys.some(key=>Array.isArray(key) && key[1]==='observations'));
    assert.ok(keys.some(key=>Array.isArray(key) && key[1]==='record'));
    assert.equal(keys.at(-1),head);
  }
});
