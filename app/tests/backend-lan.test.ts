import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import test, { afterEach } from 'node:test';
import { lanAddress, isLanDevice, isLanInvitation, pastedLanInvitation, probeLan } from '../src/data/backend/lan.ts';
import { completeAddress, pairingAddress, parseInvitation } from '../src/data/backend/pairing.ts';
import { BackendError, loadBackend, pairBackend, requestBackend, saveBackend, clearBackend, usingBackendHistory,
  type BackendConnection } from '../src/data/ha/backend.ts';
import { HA_KEY } from '../src/data/ha/schema.ts';
import { secureGet, secureRemove, secureSet } from '../src/platform/secure.ts';

const base = 'http://192.168.0.20:8123';
const originalFetch = globalThis.fetch;
const newCode = (prefix: string) => [prefix, randomBytes(16).toString('hex'), randomBytes(32).toString('hex')].join('.');
const code = newCode('lmi1'), token = newCode('lmd1');
const car = {id:'one', vin:'TEST0000000000001', nickname:'模拟车', model:'C10', year:2026, source:'live' as const,
  grants: {control:false, mileage:true, location:true}, shared:false};
const connection: BackendConnection = {kind:'ha', lan:true, token, url:base, deviceId:'a', instanceId:'b',
  vehicles:[car], accountScope:'backend:b:a'};

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all([clearBackend(), secureRemove(HA_KEY)]);
});

test('forms supply the selected scheme without changing pasted schemes or invitation parsing', () => {
  assert.equal(completeAddress(' 100.77.1.2:8123 ', 'http'), 'http://100.77.1.2:8123');
  assert.equal(completeAddress('ha.example:8443', 'https'), 'https://ha.example:8443');
  assert.equal(completeAddress('https://ha.example', 'http'), 'https://ha.example');
  assert.equal(completeAddress('http://ha.example', 'https'), 'http://ha.example');
  assert.equal(completeAddress(' ', 'http'), '');
  assert.throws(() => pairingAddress('ha.example:8443'));
});

test('custom HTTP accepts canonical unicast IPv4 origins only through explicit LAN selection', () => {
  for (const host of ['192.168.0.3','172.16.0.1','172.31.255.253','10.1.2.3',
    '100.64.0.1','100.127.255.254','100.128.0.1','172.15.1.1','172.32.0.1','192.167.1.1','203.0.113.8']) {
    assert.equal(lanAddress('HTTP://' + host + ':65535/'), 'http://' + host + ':65535');
    assert.equal(lanAddress('http://' + host + ':80'), 'http://' + host);
    assert.throws(() => pairingAddress('http://' + host));
  }
  for (const address of ['https://10.0.0.1','http://localhost','http://127.0.0.1','http://[::1]','http://0.0.0.0',
    'http://0.1.2.3','http://224.0.0.1','http://255.255.255.255','http://169.254.0.1',
    'http://192.168.0.256','http://192.168.010.001','http://010.1.2.3','http://0xC0.168.0.2','http://10.2',
    'http://10.1.1.1:0','http://10.1.1.1:08123','http://10.1.1.1:65536','http://10.1.1.1:','http://10.1.1.1//',
    'http://admin@10.1.1.1',base + '/path',base + '?a',base + '#',base + '/\n',base + '\\','http://homeassistant.local:8123']) {
    assert.throws(() => lanAddress(address));
  }
  assert.equal(parseInvitation('com.leapmore.app://pair#kind=ha&url='+encodeURIComponent(base)+'&code='+code), null);
  assert.ok(isLanInvitation(code) && !isLanDevice(code) && isLanDevice(token) && !isLanInvitation(token));
});

test('HA copies preserve one exact LAN invitation without importing unrelated links or device keys', async () => {
  assert.equal(code.length, 102);
  for (const value of [code, '\n' + code + '\r\n', '`' + code + '`', '复制一次性配对码 `' + code + '`。提交后 5 分钟内使用。',
    '复制一次性配对码 ' + code + '。', '“' + code + '”', code.slice(0, 20) + '\u200b \n' + code.slice(20)]) {
    assert.equal(pastedLanInvitation(value), code);
  }
  for (const value of [token, '0123456789AB', code.substring(0, 101), code + 'a', 'foo' + code,
    code + 'b ', code + '。' + code, code + '。' + token, 'http://10.0.0.1/?code=' + code, 'x'.repeat(2050) + code,
    'https://example.invalid/' + code, 'from another source: `' + code + 'b`', code.toUpperCase()]) {
    assert.equal(pastedLanInvitation(value), null);
  }
  let sent = 0;
  globalThis.fetch = async () => { ++sent; throw new Error(); };
  await assert.rejects(probeLan('http://127.0.0.1:8123'), {code:'lan_address'});
  await assert.rejects(probeLan(base), {code:'lan_plugin'});
  assert.equal(sent, 0);
});

test('LAN invitations and device keys cannot enter another transport or initiate silent pairing', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error(); };
  await assert.rejects(pairBackend('ha',base,'123456789ABC',undefined,undefined,true), {code:'lan_invitation'});
  await assert.rejects(pairBackend('ha',base,code), {code:'lan_invitation'});
  await assert.rejects(pairBackend('server',base,code,undefined,undefined,true), {code:'lan_invitation'});
  await assert.rejects(pairBackend('server','https://example.invalid',code), {code:'lan_invitation'});
  for (const change of [
    {kind:'server'}, {lan:undefined}, {token:code}, {token:'x'.repeat(32)}, {url:'https://example.invalid'},
    {url:'https://example.invalid',lan:undefined,kind:'server'}, {token:token.toUpperCase(),url:'https://example.invalid',lan:undefined},
  ]) {
    await assert.rejects(requestBackend({...connection,...change} as BackendConnection,'vehicles'),BackendError);
  }
  assert.equal(calls,0);
});

// Independent packet reader for a mock HA, using Node's built-in authenticated encryption API.
function session(handle: (op:string,params: Record<string, unknown>) => unknown) {
  const seen = new Set<string>();
  globalThis.fetch = async (destination, options) => {
    assert.equal(destination,base + '/api/leapmotor/lan/v1');
    assert.equal(options?.method,'POST');
    assert.equal(options?.credentials,'omit');
    assert.equal(options?.redirect,'error');
    assert.equal(options?.cache,'no-store');
    const headers = new Headers(options?.headers);
    assert.deepEqual([...headers.keys()].sort(),['accept','content-type']);
    const body = String(options?.body);
    const packet = JSON.parse(body);
    assert.deepEqual(Object.keys(packet).sort(),['data','id','iv']);
    for (const secret of [token,code,'mock-admin-password','mock-device-pin',car.vin]) assert.ok(!body.includes(secret));
    const {id,iv,data} = packet;
    assert.ok(!seen.has(iv));
    seen.add(iv);
    const secret = [code,token].find(value=>value.split('.')[1]===id);
    assert.ok(secret);
    const key = Buffer.from(secret.split('.')[2], 'hex');
    const encrypted = Buffer.from(data, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from('LeapMore/lan/v1/request/'+id));
    decipher.setAuthTag(encrypted.subarray(-16));
    const payload = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0,-16)), decipher.final()]).toString());
    assert.ok(Number.isSafeInteger(payload.ts) && Math.abs(Date.now()-payload.ts)<5000);
    assert.equal(payload.op==='pair',secret===code);
    assert.ok(!('code' in payload.params || 'device_token' in payload.params));
    const reply = handle(payload.op,payload.params);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from('LeapMore/lan/v1/response/'+id+'/'+iv));
    const box = Buffer.concat([cipher.update(JSON.stringify(reply)),cipher.final(),cipher.getAuthTag()]);
    return Response.json({iv:nonce.toString('base64'),data:box.toString('base64')});
  };
}

test('LAN records mode has independent enrollment and history reads without using or changing HA login', async () => {
  await secureSet(HA_KEY,{access:'mock-admin-password',origin:base});
  const calls:string[] = [];
  session((op,params) => {
    calls.push(op);
    if (op === 'pair') {
      assert.equal(params.purpose,'history');
      return {result:{device_id:params.device_id,instance_id:'local',token,protocol_version:1}};
    }
    if (op === 'vehicles') return {result:[{...car,backendAccess:{historyOnly:true,media:false,bluetoothStatus:false}}]};
    return op === 'history/v1/info' ? {result:{access:'history'}} : {error:{code:'forbidden'}};
  });
  const history = await pairBackend('ha',base+'/',code,undefined,'history',true);
  assert.equal(history.lan,true);
  assert.equal(history.token,token);
  assert.deepEqual(await usingBackendHistory(history, q=>q.command('v1/info',{vehicle_ref:car.id})),{access:'history'});
  await assert.rejects(requestBackend(history,'control/submit',{vin:car.vin,pin:'mock-device-pin'}),{code:'forbidden'});
  assert.deepEqual(calls,['pair','vehicles','history/v1/info','control/submit']);
  assert.deepEqual(await secureGet(HA_KEY),{access:'mock-admin-password',origin:base});
  assert.equal(await loadBackend(),null);
});

test('a successful LAN claim with no usable vehicle marks the code spent and revokes the pending device', async () => {
  const calls: string[] = [];
  let revoked!: () => void;
  const done = new Promise<void>(resolve => { revoked = resolve; });
  session((op,params) => {
    calls.push(op);
    if (op === 'pair') return {result:{device_id:params.device_id,instance_id:'local',token,protocol_version:1}};
    if (op === 'devices/revoke') { revoked(); return {result:{}}; }
    return {result:[]};
  });
  await assert.rejects(pairBackend('ha',base,code,undefined,undefined,true), {code:'vehicle_unavailable',invitationUsed:true});
  await done;
  assert.deepEqual(calls,['pair','vehicles','devices/revoke']);
  assert.equal(await loadBackend(),null);
});

test('only authenticated responses can revoke access, responses are tied to a single request', async () => {
  await saveBackend(connection);
  session(()=>({result:'confirmed'}));
  const respond = globalThis.fetch;
  let old: Response;
  globalThis.fetch = async (...args) => { const res=await respond(...args); old=res.clone(); return res; };
  assert.equal(await requestBackend(connection,'state'),'confirmed');
  let tries=0;
  for (const response of [()=>old.clone(),()=>Response.json({result:'confirmed'}),
    ()=>Response.json({error:{code:'unauthorized'}},{status:401}),()=>new Response('',{status:302})]) {
    globalThis.fetch = async () => { tries++; return response(); };
    await assert.rejects(requestBackend(connection,'control/submit'),{code:'delivery_unknown'});
    await assert.rejects(requestBackend(connection,'vehicles'),{code:'lan_transport'});
  }
  assert.equal(tries,8);
  assert.equal((await loadBackend())?.token,token);
  session(()=>({error:{code:'unauthorized'}}));
  await assert.rejects(requestBackend(connection,'vehicles'),{code:'unauthorized'});
});

test('a redirect, rejected invitation or missing route shows pairing guidance without following or trusting the body', async () => {
  for (const [status, diagnostic] of [[307,'lan_redirect'],[400,'lan_rejected'],[404,'lan_endpoint'],[405,'lan_endpoint']] as const) {
    let attempts = 0;
    globalThis.fetch = async (_, options) => {
      attempts++;
      assert.equal(options?.redirect, 'error');
      return Response.json({error:{code:'unauthorized'}, secret:code}, {status});
    };
    await assert.rejects(pairBackend('ha',base,code,undefined,undefined,true), {code:diagnostic});
    assert.equal(attempts,1);
    assert.equal(await loadBackend(),null);
  }
});

test('LAN pairing also works on WebViews with secure random bytes but no randomUUID', async t => {
  t.mock.method(crypto, 'randomUUID', () => { throw Error('unexpected'); });
  const saved = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')!;
  Object.defineProperty(crypto, 'randomUUID', {configurable:true, value:undefined});
  try {
    session((op, params) => {
      if (op === 'vehicles') return {result:[car]};
      assert.equal(op,'pair');
      assert.match(String(params.device_id), /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      return {result:{device_id:params.device_id,instance_id:'local',token,protocol_version:1}};
    });
    const first = await pairBackend('ha',base,code,undefined,undefined,true);
    const second = await pairBackend('ha',base,code,undefined,undefined,true);
    assert.notEqual(first.deviceId,second.deviceId);
  } finally { Object.defineProperty(crypto, 'randomUUID', saved); }
});

test('cancel before LAN dispatch sends no packets, media-size requests are refused', async () => {
  let count=0;
  globalThis.fetch=async()=>{ count++; throw Error(); };
  const ac=new AbortController();
  ac.abort();
  await assert.rejects(requestBackend(connection,'vehicles',{},ac.signal),{name:'AbortError'});
  await assert.rejects(requestBackend(connection,'state',{padding:'x'.repeat(170*1024)}),{code:'lan_transport'});
  assert.equal(count,0);
});
