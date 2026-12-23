// Usage: browser-standalone.mjs --devices, with a second disposable CDP profile.
// The first phone has no Leapmotor login. The second has the synthetic direct
// login and an independent record-only grant for the same car.
import assert from 'node:assert/strict';
import { browser } from './cdp.mjs';
import { checkHybrid, input, lockEnabled, openPhoneRecords, pressButton, shows, until } from './backend-integration.mjs';

export async function checkDevices({ primary, base, origin, admin }) {
  const endpoint = process.env.LEAPMORE_SECOND_CDP_ORIGIN;
  assert.match(endpoint || '', /^http:\/\/127\.0\.0\.1:\d+$/, 'pass a second, fresh local Chromium CDP endpoint');
  assert.notEqual(endpoint, process.env.LEAPMORE_CDP_ORIGIN);
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const manage = async (action, params = {}) => {
    const response = await fetch(base + '/admin/v1/' + action, {
      method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    assert.equal(response.status, 200, action);
    return (await response.json()).result;
  };
  const first = await manage('status');
  assert.ok(first.simulated && first.signed_in);
  assert.equal(first.devices.length, 1);
  const full = first.devices[0];
  const { vehicle_ref: ref } = first.vehicles.find(row => row.suffix === '0002');
  assert.ok(!full.history_only && full.grants[ref].includes('control'));
  const { code } = await manage('invite', { grants: { [ref]: ['state', 'mileage'] }, purpose: 'history' });
  const second = await browser('about:blank', 390, 844, endpoint);
  const operations = [];
  const sessionPresent = 'import("/src/platform/secure.ts").then(async m=>Boolean(await m.secureGet("leapmotor-session")))';
  try {
    await second.send('Network.enable');
    await second.send('Network.setBlockedURLs', { urls: ['https://*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
    second.on('Network.requestWillBeSent', ({request}) => {
      const prefix = base + '/api/v1/';
      if (request.method === 'POST' && request.url.startsWith(prefix)) operations.push(request.url.slice(prefix.length));
    });
    // Refuse an already used profile. No existing site data is cleared.
    await second.navigate(origin + '/#/login');
    await until(second, '!!document.querySelector("#login-phone")', 'separate fresh browser');
    assert.equal(await second.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), null);
    assert.equal(await second.run(sessionPresent), false);
    assert.equal(await second.run('import("/src/platform/secure.ts").then(async m=>Boolean(await m.secureGet("leapmore-backend")))'), false);
    await openPhoneRecords(second, origin, 'TEST0000000000002');
    await pressButton(second, 'Docker');
    await input(second, '#backend-address', base);
    await input(second, '#backend-code', code);
    await checkHybrid(second, operations, 'hybrid');
    const paired = await manage('status');
    assert.equal(paired.devices.length, 2);
    const reader = paired.devices.find(item => item.history_only);
    assert.ok(reader && reader.device_id !== full.device_id);
    assert.deepEqual(Object.keys(reader.grants), [ref]);
    assert.ok(reader.grants[ref].includes('mileage') && !reader.grants[ref].includes('control'));
    assert.equal(await primary.run(sessionPresent), false);
    assert.equal(await second.run(sessionPresent), true);
    await shows(primary, '70%');
    await shows(second, '55%');
    console.log('PASS two separate phones, same vehicle, independent sources and scoped grants');

    const revoked = await manage('revoke', { device_id: reader.device_id });
    assert.ok(revoked.revoked);
    await second.run('location.hash="/backend?use=records"');
    await pressButton(second, '检查连接');
    await shows(second, '设备授权已撤销');
    await second.run('location.hash="/home"');
    await shows(second, '55%');
    assert.equal(await second.run(sessionPresent), true);
    assert.equal(await second.run('JSON.parse(localStorage.getItem("leapmore.mode"))'), 'cloud');
    assert.ok(operations.every(op => ['info', 'vehicles','pair'].includes(op) || op.startsWith('history/')), '仅允许配对、版本信息、已授权的只读操作及历史同步');
    assert.equal(operations.filter(op => op === 'pair').length, 1);
    assert.deepEqual(second.errors, []);

    await primary.reload();
    await lockEnabled(primary, true, 'other phone retains control');
    await shows(primary, '70%');
    assert.equal(await primary.run(sessionPresent), false);
    const remaining = await manage('status');
    assert.ok(remaining.signed_in);
    assert.deepEqual(remaining.devices.map(row => row.device_id), [full.device_id]);
    console.log('PASS revoking one reader preserves direct login and the other phone control after reload');
  } finally {
    await second.close();
  }
}
