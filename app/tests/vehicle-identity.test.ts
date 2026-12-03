import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { resolve } from 'node:path';
import { build } from 'vite';
import type * as Cloud from '../src/data/cloud/LiveClient.ts';

let client: typeof Cloud;
before(async () => {
  const bundle = await build({ configFile: false, publicDir: false, logLevel: 'silent',
    build: { write: false, lib: { entry: resolve('src/data/cloud/LiveClient.ts'), formats: ['es'] } } });
  const code = (Array.isArray(bundle) ? bundle[0] : bundle).output[0].code;
  client = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
});

test('vehicle identity is scoped to one login and survives a partial credential renewal', async t => {
  let loginId = 'account-one';
  let vehicleId: string | null | undefined = 'vehicle-one';
  let rejectFirstList = true;
  let exchanges = 0;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const path = new URL(input).pathname;
    let data: object, code = 0;
    if (path.endsWith('/check_login_with_phone')) {
      data = { token: 'fixture-account-token', accountId: loginId };
    } else if (path.endsWith('/account/v1/login')) {
      data = { accountId: vehicleId, accessToken: 'fixture.' + (++exchanges) + '.AQID',
        signParam: { r2: 'AQID', r3: 'AQID' } };
    } else if (path.endsWith('/vehicle/list')) {
      data = { sharedcars: [] };
      if (rejectFirstList) {
        rejectFirstList = false;
        code = 401;
        vehicleId = undefined;
      }
    } else {
      assert.fail('Unexpected fixture request');
    }
    return new Response(JSON.stringify({ code, data }));
  });

  const first = await client.connectLive('00000000000', 'fixture', 'device-one');
  assert.equal(exchanges, 2);
  assert.equal(first.car.userId, 'vehicle-one', 'second exchange within the same SMS login');
  assert.equal(new client.LiveVehicleClient(first.car, first.account, first.deviceId).vehicleIdentityMatchesLogin, false);

  for (const missing of [undefined, null, '', '  ']) {
    vehicleId = missing;
    const car = await client.renewVehicleCredentials(first, async () => assert.fail('Unexpected account refresh'));
    assert.ok(car);
    assert.equal(car.userId, 'vehicle-one');
    assert.notEqual(car.accessToken, first.car.accessToken);
  }
  vehicleId = 'vehicle-updated';
  const updated = await client.renewVehicleCredentials(first, async () => true);
  assert.equal(updated?.userId, 'vehicle-updated');

  loginId = 'account-two';
  vehicleId = undefined;
  const fresh = await client.connectLive('00000000000', 'fixture', 'device-one');
  assert.equal(fresh.account.userId, 'account-two');
  assert.equal(fresh.car.userId, undefined, 'fresh login on the same device has no previous vehicle identity');
  assert.equal(new client.LiveVehicleClient(fresh.car, fresh.account, fresh.deviceId).vehicleIdentityMatchesLogin, true);
  const legacy = await client.renewVehicleCredentials(fresh, async () => true);
  assert.equal(legacy?.userId, undefined, 'old sessions without a vehicle identity keep the account default');
});

test('vehicle expiry prefers the token timestamp, falls back to a positive TTL, and keeps unknown expiry usable', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const jwt = (exp: unknown) => 'fixture.' + Buffer.from(JSON.stringify({ exp, name: '测试' })).toString('base64url') + '.AQID';
  const futureSeconds = Math.floor(now / 1000) + 86400;
  const pastSeconds = Math.floor(now / 1000) - 100;
  let accessToken = '';
  let ttl: unknown;
  t.mock.method(globalThis, 'fetch', () => new Response(JSON.stringify({ code: 0,
    data: { accessToken, tokenExpireTime: ttl, signParam: { r2: 'AQID', r3: 'AQID' } },
  })));
  const cases: [string, unknown, number][] = [
    [jwt(futureSeconds), 0, futureSeconds * 1000],
    [jwt(pastSeconds), 7200, pastSeconds * 1000],
    [jwt(undefined), '120', now + 120000],
    [jwt(0), 0.5, now + 500],
    ['fixture.bad.AQID', 30, now + 30000],
    ...[0, undefined, null, -1, 'invalid', true].map((value): [string, unknown, number] => [jwt(undefined), value, 0]),
  ];
  for (const [token, duration, expected] of cases) {
    accessToken = token;
    ttl = duration;
    const car = await client.exchangeCarToken({ userId: 'account', token: 'account-token', expiresAt: 0 }, 'device');
    assert.equal(car.expiresAt, expected);
    assert.equal(client.vehicleRenewalDue(car, 60000), expected > 0 && expected <= now + 60000);
  }
  const oldCache = { accessToken: jwt(futureSeconds), expiresAt: now };
  assert.equal(client.vehicleRenewalDue(oldCache, 60000), false, 'upgrade uses JWT even if the old Android timestamp says expired');
  assert.equal(client.vehicleRenewalDue({ accessToken: jwt(pastSeconds), expiresAt: now + 7200000 }, 60000), true);
  assert.equal(client.vehicleRenewalDue({ accessToken: 'old', expiresAt: now - 1 }, 60000), true);
});

test('vehicle credential exchange rejection preserves a successfully refreshed account', async t => {
  const session = {
    account: { userId: 'account', token: 'old-account', refreshToken: 'refresh', accountNumber: 'fixture', expiresAt: 0 },
    car: { accessToken: 'old-car', hkdfKeyHex: 'fixture', expiresAt: 0 }, deviceId: 'device',
  };
  let accountRejected = false, saved = 0, exchanges = 0;
  t.mock.method(globalThis, 'fetch', (input: string) => {
    const path = new URL(input).pathname;
    if (path.endsWith('/getnewtoken')) {
      return new Response(JSON.stringify(accountRejected ? { code: 45 } : { code: 0, data: { token: 'new-account' } }));
    }
    assert.ok(path.endsWith('/account/v1/login'));
    exchanges++;
    return new Response(JSON.stringify({ code: 401 }));
  });
  const save = async (account: Cloud.AccountLogin) => {
    assert.equal(account.token, 'new-account');
    saved++;
    return true;
  };
  // Check both renewal orders: account due before exchange, and account refreshed after the first exchange rejection.
  for (const expiresAt of [0, Date.now() + 600000]) {
    session.account.expiresAt = expiresAt;
    await assert.rejects(client.renewVehicleCredentials(session, save),
      { kind: 'vehicleAuth', businessCode: 401, renewalStage: 'exchange' });
  }
  assert.equal(exchanges, 3);
  assert.equal(saved, 2);
  session.account.expiresAt = 0;
  accountRejected = true;
  await assert.rejects(client.renewVehicleCredentials(session, save),
    { kind: 'auth', businessCode: 45, renewalStage: 'account' });
  assert.equal(saved, 2);
});

test('shared B10 uses the login identity by default and can override each vehicle separately', async t => {
  const account = { userId: 'login', token: 'account-token', expiresAt: 0 };
  const car = { userId: 'service', accessToken: 'vehicle-token', hkdfKeyHex: '11'.repeat(32), expiresAt: 0 };
  const vins = ['TESTVIN0000000001', 'TESTVIN0000000002'];
  const saved = new Map<string, 'login' | 'vehicle'>();
  const paths: { identity: string | null; contentType: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (url.endsWith('/vehicle/list')) {
      assert.equal(headers.get('userId'), 'login');
      return Response.json({code:0,data:{sharedcars:vins.map(vin=>({carId:vin,vin,carType:'B10'}))}});
    }
    assert.ok(url.endsWith('/signal/info/query'));
    assert.equal(headers.get('token'), car.accessToken);
    paths.push({identity:headers.get('userId'),contentType:headers.get('Content-Type')});
    const vin = new URLSearchParams(String(init.body)).get('vin');
    assert.ok(vin && vins.includes(vin));
    if (vin === vins[0] && headers.get('userId') === car.userId) return Response.json({ code: 302010205 });
    return Response.json({code:0,data:{vin,signalMap:{1204:61}}});
  });
  const regular = new client.LiveVehicleClient(car,account,'device');
  await regular.getVehicles();
  assert.equal((await regular.getState(vins[0])).soc,61);
  const configured = new client.LiveVehicleClient(car,account,'device',[],async vin=>saved.get(vin) ?? 'login');
  await configured.getVehicles();
  saved.set(vins[0],'vehicle');
  await assert.rejects(configured.getState(vins[0]), { businessCode: 302010205 });
  assert.equal((await configured.getState(vins[1])).soc,61);
  saved.set(vins[0],'login');
  assert.equal((await configured.getState(vins[0],6000,true)).soc,61);
  assert.deepEqual(paths.map(x=>x.identity),['login','service','login','login']);
  assert.ok(paths.every(x=>x.contentType==='application/x-www-form-urlencoded'));
});
