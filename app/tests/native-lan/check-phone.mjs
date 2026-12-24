// Run with LEAPMORE_{SERVICE_ROOT,PYTHON,HA_PYTHON} and a Java 21 SDK.
// The only socket targets are disposable services on 127.0.0.1.
// No credential is printed. A test receipt cannot be used with a vehicle.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { lanRequest } from '../../src/data/backend/lan.ts';
import { backendVehicles, keyDiscoveryHint } from '../../src/data/backend/protocol.ts';
import { authorizePhoneKey, keyOffer, eligibleForDelegation } from '../../src/features/vehicle/keyAuthorization.ts';
import { android, ios } from './hosts.mjs';
const apple = process.env.LEAPMORE_PHONE_OS === 'ios';

const nativeFetch = globalThis.fetch;
const haPath = '/api/leapmotor/lan/v1';
const address = 'http://192.168.8.25:8123';
const root = process.env.LEAPMORE_SERVICE_ROOT;
const studioRoot = process.env.LEAPMORE_STUDIO_ROOT ?? root;
assert(root && process.env.LEAPMORE_PYTHON && process.env.LEAPMORE_HA_PYTHON);
async function exercise(kind, initial) {
  const ha = kind === 'ha';
  const dir = await mkdtemp(join(tmpdir(),apple ? 'ios-c10-' : 'android-c10-'));
  const file = join(dir,'local.json');
  const handset = apple ? ios(dir,true) : android(dir);
  const cmd = ha ? [process.env.LEAPMORE_HA_PYTHON, '-B', 'tools/check_app_ha.py', '--serve',
    '--origin', 'http://127.0.0.1:5297','--credentials',file,'--duration','90','--lan','--paired-phone']
    : [process.env.LEAPMORE_PYTHON, '-B', join(root,'tools/check_paired_phone.py')];
  const child = spawn(cmd[0],cmd.slice(1),{cwd:ha ? process.env.LEAPMORE_HA_ROOT ?? root : studioRoot,
    env:{PATH:process.env.PATH, HOME:dir, TMPDIR:dir, LEAPMORE_TEST_RECOVERY:initial === 'enroll' ? '1' : '0'},stdio:['pipe','pipe','inherit']});
  const end = once(child,'exit');
  const lines = createInterface({input:child.stdout});
  let activations = 0, discovery, paired, connection;
  const boot = new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>reject(Error('fixture startup timeout')),35000);
    end.then(()=>{clearTimeout(timeout);reject(Error('fixture exited early'));});
    lines.on('line',line=>{
      if (ha && line.startsWith('READY HA') || !ha && line.startsWith('{')) {
        clearTimeout(timeout); resolve(ha ? readFile(file,'utf8').then(JSON.parse) : JSON.parse(line));
      } else if (line === 'SIMULATED_APPROVAL') activations++;
      else if (line === 'SIMULATED_DISCOVERY' || line === 'SIMULATED_ADDRESS') discovery = line;
    });
  });
  try {
    const {url,code} = await boot;
    assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+$/);
    const relay = async (target, options) => {
      assert(ha && target === address+haPath && options.method === 'POST' && options.redirect === 'error');
      assert.deepEqual(Object.keys(JSON.parse(options.body)).sort(),['data','id','iv']);
      assert(!options.body.includes('TEST000') && !options.body.includes('not-a-vehicle-key'));
      return nativeFetch(url+haPath,options);
    };
    globalThis.fetch = relay;
    async function request(operation, params) {
      const claim = operation === 'pair';
      if (ha) return lanRequest(address,claim ? code : paired.token,operation,params);
      const reply = await nativeFetch(url+'/api/v1/'+operation,{method:'POST',redirect:'error',
        body:JSON.stringify(claim ? {...params,code}:params),headers:{'Content-Type':'application/json',
          ...(!claim && {Authorization:'Bearer '+paired.token})}});
      assert(reply.headers.get('cache-control')?.includes('no-store'));
      return reply.json();
    }
    async function rpc(op,params) {
      const result = await request(op,params);
      if (result.error) throw Error(op+' '+result.error.code);
      return result.result;
    }
    async function native(phone,options = {}) {
      return handset.run({phone,options,connection},async req=>{
        if (!ha) {
          if (apple) {
            const prefix = 'https://studio.invalid/api/v1/';
            assert(req.url.startsWith(prefix) && req.method === 'POST');
            const name = req.url.slice(prefix.length);
            assert(['bluetooth/status','bluetooth/authorize','bluetooth/complete'].includes(name));
            assert.equal(new Headers(req.headers).get('Authorization'),'Bearer '+paired.token);
            return { status:200, body:JSON.stringify(await request(name,JSON.parse(req.body))) };
          }
          assert.equal(req.operation,'bluetooth/complete');
          return rpc(req.operation,req.params);
        }
        assert.equal(req.url,address+haPath);
        const result = await relay(req.url,{method:'POST',redirect:'error',body:req.body,headers:{'Content-Type':'application/json'}});
        return {status:result.status,body:await result.text()};
      });
    }
    const registration = await native('registration');
    assert.match(registration.publicKey,/^[A-Za-z0-9+/]{122}==$/);
    paired = await rpc('pair',{device_id:crypto.randomUUID(),label:apple ? 'Simulated iOS' : 'Simulated Android',phone_key:registration.publicKey});
    const vehicles = backendVehicles(await rpc('vehicles',{}));
    assert.equal(vehicles.length,1);
    const [car] = vehicles;
    assert.equal(car.carType, ha ? 'C16' : 'C11');
    assert.equal(car.backendAccess.keyDiscovery, 'corebluetooth-v1');
    assert.deepEqual(keyDiscoveryHint(car, 'android', 'enroll'), {});
    assert.deepEqual(keyDiscoveryHint(car, 'ios', 'continue'), {});
    assert.deepEqual(keyDiscoveryHint({ ...car, backendAccess: { ...car.backendAccess, keyDiscovery: undefined } }, 'ios', 'enroll'), {});
    assert.deepEqual(keyDiscoveryHint(car, 'ios', 'enroll'), { discovery:'corebluetooth-v1' });
    assert(eligibleForDelegation(car,car.id));
    const scope = 'backend:'+paired.instance_id+':'+paired.device_id;
    connection = {accountScope:scope,kind,token:paired.token,instanceId:paired.instance_id,
      deviceId:paired.device_id,vehicles,...(ha ? {url:address,lan:true} : {url:'https://studio.invalid'})};
    const base = {vehicle_ref:car.id};
    assert.equal(car.backendAccess.keyValidity, 'vehicle-v1');
    const validity = car.backendAccess.keyValidity;
    const settings = {autoUnlock:false,autoLock:false,zone:'default'};
    const driver = {
      beginAuthorization: values => native('beginAuthorization',values),
      async finishAuthorization(values) {
        const result = await native('finishAuthorization',values);
        assert.equal(result.grantId,values.grantId);
        assert.equal(result.validUntil,values.validUntil);
        assert.equal(result.renewed,values.purpose==='continue');
        const {scope,vehicleId,vin,sessionId,purpose} = values;
        return {scope,vehicleId,vin,sessionId,purpose,enabled:true,paused:false,pending:true,...settings,
          grantId:result.grantId,validUntil:result.validUntil};
      },
      cancelAuthorization: async () => {},
    };
    const approver = {bluetoothAuthorization: (id,r) => rpc('bluetooth/authorize',{vehicle_ref:id,validity,...r,
      ...keyDiscoveryHint(car,apple ? 'ios' : 'android',r.purpose)})};
    // Simulate loss of the first response before the application saves it.
    // A fresh, explicit recovery must use the same native protocol and current registration.
    assert.equal(car.backendAccess.keyRecovery, 'manual-v1');
    const attempts = initial === 'enroll' ? ['enroll','enroll','continue'] : ['continue','continue'];
    for (const [i,purpose] of attempts.entries()) {
      const recover = i === 1 && purpose === 'enroll';
      if (recover) assert.equal((await native('simulateLostRecord')).empty, true);
      const offer = keyOffer(await rpc('bluetooth/status', {...base, validity, ...(recover && {recovery:'manual-v1'})}));
      assert(offer?.paired && offer.continue && offer.enroll === (i===0 || recover));
      assert.equal(offer.validUntil, car.shareExpiresAt || 253_402_300_799_000);
      if (recover) assert.equal(offer.recovery?.stage, 'sealed');
      const note = await authorizePhoneKey(driver,approver,car,{scope,vehicleId:car.id,vin:car.vin,
        sessionId:crypto.randomUUID(),purpose},settings,offer,new AbortController().signal,()=>true);
      assert(note.pending && note.enabled && note.grantId===offer.grantId);
    }
    if (ha || apple) assert.equal((await native('review')).renewed,true);
    const latest = keyOffer(await rpc('bluetooth/status',base));
    assert(latest.continue && !latest.enroll);
    const summary = await rpc('diagnostics/summary',base);
    assert.equal(summary.check,'ok');
    assert(summary.bluetooth.installationRegistered && summary.bluetooth.doorAllowed);
    assert(summary.recent.some(r=>r.kind==='delivery' && r.purpose==='continue' && r.result==='ok'));
    if (initial === 'enroll') {
      assert.equal(discovery, apple ? 'SIMULATED_DISCOVERY' : 'SIMULATED_ADDRESS');
      assert(summary.recent.some(r=>r.kind==='delivery' && r.steps.some(v=>v.stage==='issue')));
    } else assert.equal(discovery,undefined);
    for (const value of [car.vin,paired.token,paired.device_id,latest.grantId,'sealed','recipient','signature'])
      assert(!JSON.stringify(summary).includes(value));
    console.log('PASS',kind,apple?'ios':'android',initial,'scoped diagnostic report, no key material');
    assert.equal((await request('bluetooth/authorize',{...base,purpose:'enroll',
      grant_id:latest.grantId,request_id:crypto.randomUUID()})).error?.code,'conflict');
    await rpc('devices/revoke',{device_id:paired.device_id});
    let denied;
    try { denied = !!(await request('bluetooth/status',base)).error; } catch { denied = ha; }
    assert(denied);
    assert.equal(activations,initial==='enroll'?2:0);
    console.log('PASS',kind,initial,apple ? 'iOS Security + CryptoKit' : 'Android JCA',
      'transport, continued, duplicate blocked, revoked. Mock enrollments',activations);
  } finally {
    globalThis.fetch = nativeFetch;
    if (child.exitCode===null && !child.signalCode) {
      if (ha) child.kill('SIGTERM'); else child.stdin.end('stop\n');
    }
    const [code] = await end;
    await handset.close();
    await rm(dir,{recursive:true,force:true});
    assert.equal(code,0);
  }
}
for (const kind of process.argv.length>2 ? process.argv.slice(2) : ['server','ha']) {
  assert(['server','ha'].includes(kind));
  for (const purpose of ['enroll','continue']) await exercise(kind,purpose);
}
