// Exercise actual package transport without downloading or executing a real model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browser, wait } from './cdp.mjs';
import { routeFixtureLAN, fixtureAddress } from './backend-lan-fixture.mjs';
import { until } from './backend-integration.mjs';

const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5280/').origin;
const root = process.env.LEAPMORE_SERVICE_ROOT;
const lan = process.argv.includes('--lan');
const ha = lan || process.argv.includes('--ha');
const python = ha ? process.env.LEAPMORE_HA_PYTHON : process.env.LEAPMORE_PYTHON;
assert.ok(root && python, 'Set LEAPMORE_SERVICE_ROOT and the corresponding Python executable');
assert.equal(new URL(origin).hostname, '127.0.0.1');
assert.equal(new URL(process.env.LEAPMORE_CDP_ORIGIN ?? 'http://127.0.0.1:9337').hostname, '127.0.0.1');
const dir = await mkdtemp(join(tmpdir(), 'leapmore-local-packages-'));
const file = join(dir, 'local-only.json');
const args = ha ? ['tools/check_app_ha.py', '--serve', '--packages', '--duration', '180'] : ['tools/check_package_media.py'];
if (lan) args.push('--lan');
const child = spawn(python, ['-B', ...args, '--origin', origin, '--credentials', file], {
  cwd:root, env:{PATH:process.env.PATH, HOME:dir, TMPDIR:dir}, stdio:['ignore','pipe','inherit'],
});
let output = '', phone;
child.stdout.on('data', chunk => { output += chunk; });
try {
  const deadline = Date.now() + 45_000;
  while (!output.includes('READY ')) {
    if (Date.now() > deadline || child.exitCode != null || child.signalCode) throw Error('Media fixture unavailable');
    await wait(100);
  }
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const {url, code, ha_token, packages} = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(new URL(url).hostname, '127.0.0.1');
  assert.ok(packages && !!ha_token === (ha && !lan));
  phone = await browser('about:blank', 375, 812);
  await phone.send('Network.enable');
  await phone.send('Network.setBlockedURLs', {urls:['https://*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*']});
  await phone.send('Storage.clearDataForOrigin', {origin, storageTypes:'all'});
  if (lan) await routeFixtureLAN(phone, url);
  await phone.navigate(origin + '/#/login');
  await until(phone, '!!document.querySelector("#login-phone")', 'login');
  let count = 0, maxFrame = 0;
  const sockets = new Set();
  phone.on('Network.requestWillBeSent', ({request}) => {
    if (request.method === 'POST' && request.url === url + '/api/v1/media/packages') count++;
  });
  phone.on('Network.webSocketFrameSent', ({requestId, response}) => {
    try {
      const {type} = JSON.parse(response.payloadData);
      if (type === 'leapmotor/app/v1/media/packages') { count++; sockets.add(requestId); }
    } catch { /* unrelated dev socket */ }
  });
  phone.on('Network.webSocketFrameReceived', ({requestId, response}) => {
    if (sockets.has(requestId)) maxFrame = Math.max(maxFrame, response.payloadData.length);
  });
  const result = await phone.run(`(async () => {
    const {url,code,token,ha,lan} = ${JSON.stringify({url:lan ? fixtureAddress : url,code,token:ha_token,ha,lan})};
    const { pairBackend, requestBackend } = await import('/src/data/ha/backend.ts');
    const { BackendVehicleClient } = await import('/src/data/backend/client.ts');
    const { secureSet, secureRemove } = await import('/src/platform/secure.ts');
    const { HA_KEY } = await import('/src/data/ha/schema.ts');
    if (ha && !lan) {
      const { saveSetting } = await import('/src/data/localDatabase.ts');
      saveSetting('haSettings', {url, auto:false, days:7, auth:'manual', mappings:{}});
      await secureSet(HA_KEY, {origin:url, access:token});
    }
    const connection = await pairBackend(ha ? 'ha' : 'server', url, code, undefined, undefined, lan);
    try {
      const client = new BackendVehicleClient(connection);
      const started = performance.now();
      const files = await client.get3DPackages(connection.vehicles[0].id);
      const ms = Math.round(performance.now() - started);
      const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
        byte => byte.toString(16).padStart(2,'0')).join('');
      return { hashes:{h5:await digest(files.h5),src:await digest(files.src)}, model:files.modelParam.carType, ms,
        size: files.h5.byteLength + files.src.byteLength };
    } finally {
      await requestBackend(connection, 'devices/revoke', {device_id:connection.deviceId});
      if (ha && !lan) await secureRemove(HA_KEY);
    }
  })()`);
  assert.deepEqual(result.hashes, packages);
  assert.equal(result.model, 'C10');
  assert.ok(result.size > 23 * 1024 * 1024);
  if (lan) {
    count = output.split('\n').filter(line => line === 'LAN_TEST {"op":"media/packages"}').length;
    assert.equal(sockets.size, 0);
    assert.ok(await phone.run('window.lanCount') >= count + 3);
  }
  assert.equal(count, Math.ceil(result.size / (512 * 1024)));
  if (ha && !lan) {
    assert.equal(sockets.size,1);
    assert.ok(maxFrame > 600_000 && maxFrame < 710_000);
  }
  assert.deepEqual(phone.errors, []);
  console.log('PASS two inert packages', JSON.stringify({transport:lan?'HA encrypted LAN':ha?'HA WS':'HTTP', bytes:result.size,
    pages:count, ms:result.ms, sockets:sockets.size, maxWsLength:maxFrame, hashesMatch:true}));
} finally {
  if (phone) {
    await phone.send('Storage.clearDataForOrigin', {origin, storageTypes:'all'}).catch(() => {});
    await phone.close().catch(() => {});
  }
  if (child.exitCode === null && !child.signalCode) {
    const exited = once(child,'exit');
    child.kill('SIGTERM');
    await exited;
  }
  await rm(dir, {recursive:true, force:true});
}
