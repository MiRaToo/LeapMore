// Run from app/ with "node tests/native-lan/check.mjs". All traffic stays in memory.
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { android, harmony, ios } from './hosts.mjs';

const id = randomBytes(16).toString('hex');
const key = randomBytes(32);
const token = 'lmd1.' + id + '.' + key.toString('hex');
const target = ['backend:fixture:phone', 'fixture-id', 'SYNTHETIC00000002'];
const vehicle = { id: target[1], vin: target[2], year: 2026, model: 'C10', commandRights: ['110'],
  grants: { mileage: true, location: false, control: true } };
const connection = { kind: 'ha', lan: true, url: 'http://192.168.1.8:8123', token, vehicles: [vehicle],
  accountScope: target[0], deviceId: 'phone', instanceId: 'fixture' };
const state = { vehicleId: target[1], updatedAt: 100, freshness: 'fresh', charging: 'unplugged', locked: true,
  tirePressureKpa: [], mileageAllowed: true, locationAllowed: true, controlAllowed: true, latitude: 21, longitude: 110 };
const status = { operation: 'control/status', params: { vehicle_ref: target[1], request_id: 'only-this-call' } };
const success = { result: 'confirmed' };
const authHeader = 'X-LeapMore-Authorization';
const haAccess = 'synthetic-ha-access-only';
const denied = { error: { code: 'forbidden' } };
const failure = { error: { code: 'unavailable' } };
const json = (body, status = 200) => ({ body: JSON.stringify(body), status });
const b64 = value => value.toString('base64');
const sent = new Set();
function request(post, input, expected, name) {
  const endpoint = input.connection.url + '/api/leapmotor/lan/v1';
  // OkHttp removes a literal :80 in its canonical HTTP URL.
  assert.equal(post.url, name === 'android' ? new URL(endpoint).href : endpoint);
  assert.equal(post.method, 'POST');
  const headers = Object.fromEntries(Object.entries(post.headers).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(headers['content-type'], 'application/json');
  for (const field of ['cookie', 'authorization', 'proxy-authorization', authHeader.toLowerCase()]) assert(!Object.hasOwn(headers, field));
  for (const value of [token, key.toString('hex'), target[1], target[2], 'fixture-pin', 'fixture-command']) {
    assert(!post.body.includes(value), 'unexpected cleartext in envelope');
  }
  const packet = JSON.parse(post.body);
  assert.deepEqual(Object.keys(packet).sort(), ['data', 'id', 'iv']);
  assert.equal(packet.id, id);
  const nonce = Buffer.from(packet.iv, 'base64');
  const data = Buffer.from(packet.data, 'base64');
  assert.equal(nonce.length, 12);
  assert.equal(b64(nonce), packet.iv);
  assert.equal(b64(data), packet.data);
  assert(!sent.has(packet.iv), 'request reused an IV');
  sent.add(packet.iv);
  const cipher = createDecipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('LeapMore/lan/v1/request/' + id));
  cipher.setAuthTag(data.subarray(-16));
  const plain = JSON.parse(Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]).toString());
  assert(Number.isSafeInteger(plain.ts) && Math.abs(plain.ts - Date.now()) < 10000);
  assert.deepEqual(plain, { ts: plain.ts, op: expected.operation, params: expected.params });
  return packet.iv;
}

function encrypted(iv, value = success, nonce = randomBytes(12), padding = 0) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('LeapMore/lan/v1/response/' + id + '/' + iv));
  const data = Buffer.concat([cipher.update(JSON.stringify(value) + ' '.repeat(padding)), cipher.final(), cipher.getAuthTag()]);
  return { iv: b64(nonce), data: b64(data) };
}

function bridgePacket(req) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('LeapMore/lan/v1/request/' + id));
  const plain = JSON.stringify({ ts: Date.now(), op: req.operation, params: req.params });
  const data = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({ id, iv: b64(nonce), data: b64(data) });
}

async function verify(name, host) {
  let checks = 0, posts = 0;
  async function run({ patch = {}, req = status, count = 1, reply = iv => json(encrypted(iv)), reads = 0, ...options } = {}) {
    const input = { connection: { ...connection, ...patch }, request: req, target, ...options };
    let calls = 0, failed;
    const { output, reads: actual } = await host.run(input, post => {
      try {
        if (options.probe) {
          assert.equal(post.method, 'HEAD');
          assert.equal(post.url, connection.url + '/api/leapmotor/lan/v1');
          assert.equal(post.body, '');
          assert.deepEqual(Object.keys(post.headers).map(k => k.toLowerCase()), ['cache-control']);
          return reply(null, ++calls);
        }
        const expected = options.recorder && calls === 0 ? { operation: 'vehicles', params: {} } : req;
        if (options.mockHTTPS) {
          const ha = input.connection.kind === 'ha';
          const selected = !ha && input.connection.authHeader === authHeader ? authHeader : 'Authorization';
          const bearer = ha ? haAccess : input.connection.token;
          assert.equal(post.method, 'POST');
          assert.equal(post.url, input.connection.url + (ha ? '/api/leapmotor/app/v1/' : '/api/v1/') + expected.operation);
          const studio = input.connection.studioToken;
          const auth = Object.entries(post.headers).filter(([key, value]) => /authorization|cookie/i.test(key) ||
            String(value).includes(haAccess) || String(value).includes(input.connection.token) || studio && String(value).includes(studio));
          const lookup = Object.fromEntries(auth.map(([key, value]) => [key.toLowerCase(), value]));
          assert.equal(auth.length, studio ? 2 : 1);
          assert.ok(lookup[selected.toLowerCase()] === 'Bearer ' + bearer);
          if (studio) {
            assert.ok(lookup.authorization === 'Bearer ' + studio);
            assert.ok(!post.body.includes(studio));
          }
          assert.deepEqual(JSON.parse(post.body), ha ? { device_token: input.connection.token, params: expected.params } : expected.params);
          calls++;
          posts++;
          if (options.rejectBearer) return json({ error: { code: 'unauthorized' } }, 401);
          if (options.mockReply) return options.mockReply;
          return json(expected.operation === 'vehicles' ? { result: [vehicle] } :
            expected.operation === 'state' ? { result: state } : success);
        }
        const iv = request(post, input, expected, name);
        posts++;
        calls++;
        return reply(iv, calls);
      } catch (error) {
        failed = error;
        return json({}, 500);
      }
    });
    if (failed) throw failed;
    assert.equal(calls, count, name + ' POST count in case ' + checks);
    assert.equal(actual, reads, name + ' unexpected HA credential read');
    if (typeof patch.studioToken === 'string' && patch.studioToken) assert.ok(!output.includes(patch.studioToken));
    checks++;
    return JSON.parse(output);
  }

  if (name === 'ios') {
    const car = { ...vehicle, vin: 'TEST0000000000001', boundOwner: true, shared: false,
      grants: {mileage:false, location:false, control:false},
      backendAccess:{ historyOnly:false, media:false, bluetoothStatus:false } };
    const share = { ...car, boundOwner:false, shared:true, shareExpiresAt: Date.now() + 60_000 };
    const inspect = (vehicles, patch = {}) => run({patch:{vehicles,...patch}, count:0, diagnostic:true,
      target:[target[0],target[1],car.vin]});
    for (const valid of [car, share]) assert.deepEqual(await inspect([valid]), {selected:true});
    for (const rows of [[], [car,car], [car,{...car,id:'second'}], [car,{...car,vin:'TEST0000000000002'}],
      [{...car,shared:true}], [{...car,backendAccess:{historyOnly:true}}], [{...car,backendAccess:{}}],
      [{...share,shareExpiresAt:1}], [{...share,shareExpiresAt:undefined}]]) {
      assert.deepEqual(await inspect(rows),{selected:false});
    }
    for (const patch of [{accountScope:'backend:fixture:other'},{token:'x'.repeat(30)},{url:'http://127.0.0.1'}])
      assert.deepEqual(await inspect([car],patch), {selected:false});
  }
  for (const host of ['10.0.0.0:1', '10.255.255.255:80', '172.16.0.1', '172.31.255.255:65535', '192.168.1.2:8123',
    '100.64.0.1:8123', '100.127.255.254', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.169.0.1', '203.0.113.8']) {
    assert.deepEqual(await run({ patch: { url: 'http://' + host } }), success);
  }
  for (const host of ['192.168.1.8/', '192.168.1.8:8123/', '192.168.1.8/path', '10.0.0.1?query', '10.0.0.1#',
    '10.0.0.1@public.example', 'u:p@10.0.0.1', '10.0.0.1\\@evil', '10.0.0.1%00', '10.0.0.01', '010.0.0.1',
    '10.0.0.1:', '10.0.0.1:080', '10.0.0.1:+1', '10.0.0.1:0', '10.0.0.1:65536', '10.0.0.1:8123\n',
    '10.0.0.1 ', '10.0.0.256', '10.0.1', '10.1', '0xa.0.0.1', '167772161', '[::ffff:192.168.1.2]', '[::1]',
    '169.254.0.1', '127.0.0.1', '0.1.2.3', '224.0.0.1', '255.255.255.255', 'ha.local']) {
    assert.deepEqual(await run({ patch: { url: 'http://' + host }, count: 0 }), denied, name + ' ' + host);
  }
  for (const patch of [{ kind: 'server' }, { lan: false }, { lan: undefined }, { lan: 1 }, { lan: 'true' },
    { token: token.toUpperCase() }, { token: token.slice(0, -1) }, { token: token + '\n' }, { token: token + '0' },
    { token: token.replace('lmd1.', 'lmd1A') }, { url: 'https://192.168.1.2' }, { accountScope: 'backend:other:phone' },
    { vehicles: [{ ...vehicle, shared: true, shareExpiresAt: Date.now() - 1000 }] },
    { vehicles: [{ ...vehicle, grants: { ...vehicle.grants, control: false } }] }]) {
    assert.deepEqual(await run({ patch, count: 0 }), denied);
  }
  const https = { url: 'https://fixture.invalid', lan: undefined, token: 'ordinary-device-token-for-mock-connection' };
  for (const kind of ['ha', 'server']) {
    for (const change of [{ token }, { token: token.toUpperCase() }, { token: token.replace('lmd1.', 'lmi1.') },
      { token: token.replace('lmd1.', 'LmI1.') }, { lan: false }, { lan: null }, { lan: 'false' }, { lan: 0 }]) {
      assert.deepEqual(await run({ patch: { ...https, kind, ...change }, count: 0 }), denied);
    }
  }
  // HTTPS Home Assistant still requires its own OAuth authorization.
  assert.deepEqual(await run({ patch: https, count: 0, reads: 1 }),
    { error: { code: 'ha_auth' } });
  assert.deepEqual(await run({ patch: { authHeader } }), success, 'LAN stays sealed without bearer headers');
  assert.deepEqual(await run({ patch: { ...https, authHeader }, mockHTTPS: true, reads: 1,
    haCredential: JSON.stringify({ origin: https.url, access: haAccess }) }), success, 'HA keeps its OAuth bearer');
  const standalone = { ...https, kind: 'server' };
  for (const bad of ['', null, false, [authHeader], 'X-Other', 'Authorization', authHeader.toLowerCase(), authHeader + '\r\nX-Test: value']) {
    assert.deepEqual(await run({ patch: { ...standalone, authHeader: bad }, count: 0 }), denied);
  }
  for (const patch of [standalone, { ...standalone, authHeader }]) {
    assert.deepEqual(await run({ patch, mockHTTPS: true }), success);
    assert.deepEqual(await run({ patch, mockHTTPS: true, rejectBearer: true }), { error: { code: 'unauthorized' } },
      'never retry with the other header on a denial');
    if (name !== 'harmony') {
      const report = { operation: 'state', params: { vehicle_ref: target[1], refresh: true } };
      const sample = await run({ patch, mockHTTPS: true, recorder: true, req: report, count: 2 });
      assert.equal(sample.result.mileageAllowed, true);
    }
  }
  const origin = name => 'https://studio-' + name + '.api-inference.modelscope.net';
  const studioToken = 'ms-' + randomBytes(24).toString('hex');
  const studio = { ...standalone, url: origin('c10-fixture'), authHeader, studioToken };
  for (const patch of [studio, { ...studio, url: origin('a'), studioToken: 'ms-A._~-01234' },
    { ...studio, url: origin('1'.repeat(56)), studioToken: 'ms-' + 'b'.repeat(512) }]) {
    assert.deepEqual(await run({ patch, mockHTTPS: true }), success);
  }
  for (const url of [https.url, studio.url + '/', studio.url + ':443', studio.url + '?x=1', studio.url + '#',
    studio.url + '.invalid', studio.url + '@fixture.invalid', studio.url + '\n', origin(''), origin('a'.repeat(57)),
    origin('-a'), origin('a-'), origin('abc.D'), origin('C10'), origin('a_b'), origin('%61'),
    studio.url.replace('https:', 'http:'), studio.url.replace('https://', 'https://user@')]) {
    assert.deepEqual(await run({ patch: { ...studio, url }, count: 0 }), denied);
  }
  for (const change of [{ kind: 'ha' }, { authHeader: undefined }, { authHeader: 'authorization' }, { lan: true },
    { token: studioToken }, ...[undefined, null, false, [studioToken], '', 'ms-' + '0'.repeat(9),
      'ms-' + '9'.repeat(513), 'MS-' + '0'.repeat(12), studioToken + '\n', studioToken + '/', studioToken + ' ']
      .map(studioToken => ({ studioToken }))]) {
    assert.deepEqual(await run({ patch: { ...studio, ...change }, count: 0 }), denied);
  }
  assert.deepEqual(await run({ patch: { ...https, studioToken, authHeader }, count: 0 }), denied, 'no HA credential lookup');
  assert.deepEqual(await run({ patch: { studioToken, authHeader }, count: 0 }), denied, 'no LAN transport');
  const mockStudio = { patch: studio, mockHTTPS: true };
  const gateway = { error: { code: 'studio_auth' } };
  for (const status of [401, 403]) {
    for (const body of ['Access denied', '{}', 'null', JSON.stringify({ error: { message: studioToken, request_id: 'fixture' } }),
      JSON.stringify({ error: { code: 'InvalidAccessToken' } }), JSON.stringify({ error: { code: 401 } })]) {
      assert.deepEqual(await run({ ...mockStudio, mockReply: { status, body } }), gateway);
    }
  }
  for (const [status, code] of [[401, 'unauthorized'], [403, 'forbidden'], [403, 'history_only'], [409, 'upstream_auth']]) {
    assert.deepEqual(await run({ ...mockStudio, mockReply: json({ error: { code } }, status) }), { error: { code } });
  }
  for (const body of ['<html>login</html>', '{}', 'null', '[]', '{"result":null}', '{"error":{"message":"failed"}}',
    '{"result":"confirmed","error":{"code":"unauthorized"}}']) {
    assert.deepEqual(await run({ ...mockStudio, mockReply: { status: 200, body } }), { error: { code: 'invalid_response' } });
  }
  for (const status of [302, 307, 308]) {
    assert.deepEqual(await run({ ...mockStudio, mockReply: json(success, status) }), failure);
  }
  if (name !== 'harmony') {
    const report = { operation: 'state', params: { vehicle_ref: target[1], refresh: true } };
    const sample = await run({ ...mockStudio, recorder: true, req: report, count: 2 });
    assert.equal(sample.result.mileageAllowed, true);
    assert.deepEqual(await run({ ...mockStudio, recorder: true, req: report, mockReply: json({}, 403) }), gateway);
  }
  if (name === 'android') {
    for (const operation of ['bluetooth/status', 'bluetooth/complete']) {
      const req = { operation, params: { vehicle_ref: target[1] } };
      const mockReply = json({ result: { fixture: true } });
      assert.deepEqual(await run({ ...mockStudio, req, phoneBackend: true, mockReply }), { result: { fixture: true } });
      assert.deepEqual(await run({ ...mockStudio, req, phoneBackend: true, mockReply: json({}, 401) }), gateway);
      assert.deepEqual(await run({ patch: { ...studio, studioToken: undefined }, req, phoneBackend: true, count: 0 }), gateway);
      assert.deepEqual(await run({ patch: { ...studio, vehicles: [{ ...vehicle, grants: { ...vehicle.grants, control: false } }] },
        req, phoneBackend: true, count: 0 }), denied);
    }
    const c10 = { ...vehicle, vin: 'TEST0000000000002', carType: 'C10', shared: false, boundOwner: true, shareExpiresAt: 0,
      backendAccess: { historyOnly: false, bluetoothStatus: true } };
    const continuation = { ...mockStudio, patch: { ...studio, vehicles: [c10] }, target: [target[0], c10.id, c10.vin],
      phoneBackend: true, previousStudioToken: 'ms-' + randomBytes(24).toString('hex'),
      req: { operation: 'bluetooth/authorize', params: { vehicle_ref: c10.id, purpose: 'continue',
        request_id: randomUUID(), grant_id: randomUUID() } } };
    assert.deepEqual(await run({ ...continuation, mockReply: json({ result: { renewed: true } }) }), { result: { renewed: true } });
    assert.deepEqual(await run({ ...continuation, mockReply: json({}, 403) }), gateway);
    assert.deepEqual(await run({ ...continuation, patch: { ...continuation.patch, studioToken: undefined }, count: 0 }), gateway);
    assert.deepEqual(await run({ ...continuation, mockReply: json(denied, 403) }), denied);
  }
  for (const req of [{ operation: 'unknown', params: {} }, { operation: 'vehicles', params: { other: true } },
    { ...status, params: { vehicle_ref: 'other' } }, { operation: 'control/submit', params: { ...status.params, vin: 'wrong' } }]) {
    assert.deepEqual(await run({ req, count: 0 }), denied);
  }

  const cars = await run({ req: { operation: 'vehicles', params: {} }, reply: iv => json(encrypted(iv,
    { result: [{ ...vehicle, id: 'other' }, vehicle] })) });
  assert.deepEqual(cars.result.map(car => car.id), [target[1]]);
  const report = { operation: 'state', params: { vehicle_ref: target[1], refresh: true } };
  const projected = await run({ req: report, reply: iv => json(encrypted(iv, { result: state })) });
  assert(projected.result.locked && !projected.result.locationAllowed && !projected.result.mileageAllowed);
  assert(!('latitude' in projected.result) && !('longitude' in projected.result));
  const submit = { operation: 'control/submit', params: { ...status.params, vin: target[2],
    pin: 'fixture-pin', command: { name: 'fixture-command', value: '合成数据' } } };
  const accepted = { result: {
    vehicleId: target[1], vin: target[2], msgId: status.params.request_id, commandId: 110, sentAt: 123, before: state } };
  const receipt = await run({ req: submit, reply: iv => json(encrypted(iv, accepted)) });
  assert.equal(receipt.result.msgId, status.params.request_id);
  assert.equal(receipt.result.before.locationAllowed, false);
  assert.deepEqual(await run({ ...mockStudio, req: submit, mockReply: json(accepted) }), receipt);
  assert.deepEqual(await run({ ...mockStudio, req: submit, mockReply: json({}, 401) }), gateway);
  assert.deepEqual(await run({ ...mockStudio, req: submit, mockReply: json(accepted, 307) }), failure);

  let earlier;
  assert.deepEqual(await run({ reply: iv => { earlier = encrypted(iv); return json(earlier); } }), success);
  for (const reply of [() => json(earlier), () => json(success), () => json(denied), () => json(denied, 401),
    () => json(denied, 403), iv => json(encrypted(iv), 201), iv => json(encrypted(iv), 307),
    iv => json(encrypted(iv, denied), 401), iv => json(encrypted(iv, success, Buffer.from(iv, 'base64'))),
    iv => json({ ...encrypted(iv), ...denied }), iv => json(encrypted(iv, { ...success, ...denied })),
    iv => json(encrypted(iv, { ...success, other: 'ignored' })), iv => json(encrypted(iv, { error: {} })),
    iv => json({ ...encrypted(iv), iv: b64(randomBytes(11)) }), iv => json({ ...encrypted(iv), data: b64(randomBytes(16)) }),
    iv => { const packet = encrypted(iv); packet.data += '\n'; return json(packet); },
    iv => { const packet = encrypted(iv); const data = Buffer.from(packet.data, 'base64');
      data[data.length - 1] ^= 1; return json({ ...packet, data: b64(data) }); }]) {
    assert.deepEqual(await run({ reply }), failure, name + ' must reject unauthenticated replies');
  }
  for (const code of ['unauthorized', 'vehicle_unavailable', 'forbidden', 'pin_locked']) {
    const expected = { error: { code } };
    assert.deepEqual(await run({ reply: iv => json(encrypted(iv, expected)) }), expected);
  }
  // A valid, authenticated packet beyond the native background response limit
  // must still be rejected. Front-end history and media use a separate limit.
  const large = iv => encrypted(iv, success, randomBytes(12), 1_510_000);
  assert.deepEqual(await run({ reply: iv => json(large(iv)) }), failure);

  if (name !== 'harmony') {
    const samples = { req: report, recorder: true, count: 2 };
    const recording = await run({ ...samples,
      reply: (iv, n) => json(encrypted(iv, { result: n === 1 ? [vehicle] : state })) });
    assert(recording.result.mileageAllowed && !recording.result.locationAllowed);
    assert(!('latitude' in recording.result) && !('longitude' in recording.result));
    assert.deepEqual(await run({ ...samples,
      reply: (iv, n) => json(encrypted(iv, { result: n === 1 ? [vehicle] : { ...state, mileageAllowed: false } })) }), denied);
    assert.deepEqual(await run({ ...samples, count: 1, reply: () => json(denied, 401) }), failure);
    let expected;
    const forwarded = await run({ bridge: bridgePacket(status), reply: iv => { expected = large(iv); return json(expected); } });
    assert.equal(forwarded.iv, expected.iv);
    assert(forwarded.data === expected.data);
    assert.deepEqual(await run({ bridge: bridgePacket(status), reply: () => json(denied, 401) }), failure);
    if (name === 'android') {
      const probe = {probe:true, reply:() => ({ ...json({},405), allow:'OPTIONS,POST' })};
      assert.deepEqual(await run(probe), {reachable:true});
      for (const [status, allow, code, date] of [
        [307, 'POST', 'lan_redirect'], [404, 'POST', 'lan_endpoint'], [200, 'POST', 'lan_unconfirmed'],
        [405, 'GET', 'lan_unconfirmed'], [405, 'POSTFIX', 'lan_unconfirmed'], [405, undefined, 'lan_unconfirmed'],
        [405, 'OPTIONS, POST', 'lan_clock', new Date(Date.now() + 120000).toUTCString()],
        [405, 'POST', 'lan_clock', new Date(Date.now() - 120000).toUTCString()],
      ]) {
        assert.deepEqual(await run({probe:true, reply:() => ({...json({},status),allow,date})}), {error:{code}});
      }
      for (const url of ['http://127.0.0.1:8123','https://192.168.1.8:8123','http://10.0.0.1@external.test','http://10.1.1.1/?code=abc']) {
        assert.deepEqual(await run({...probe,patch:{url},count:0}), {error:{code:'lan_address'}});
      }
      for (const [http, code] of [[307, 'lan_redirect'], [400, 'lan_rejected'], [404, 'lan_endpoint'], [405, 'lan_endpoint']]) {
        assert.deepEqual(await run({ bridge: bridgePacket(status), reply: () => json(denied, http) }), { error: { code } });
      }
    }
    for (const bridge of ['{}', JSON.stringify({ id, ...encrypted('unused'), token }),
      JSON.stringify({ id: 'bad', ...encrypted('unused') }), JSON.stringify({ id, iv: 'bad', data: 'bad' }),
      JSON.stringify({ id, iv: b64(randomBytes(12)), data: 'A'.repeat(160 * 1024) })]) {
      assert.deepEqual(await run({ bridge, count: 0 }), failure);
    }
  }
  console.log('PASS', name, checks, 'cases,', posts, 'authenticated requests checked in memory');
}

// Optional offline integration with the actual Python transport, ACL and replay journal.
async function verifyService(name, host, root) {
  const server = spawn(process.env.LEAPMORE_PYTHON ?? 'python3',
    ['-B', fileURLToPath(new URL('service.py', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(server, 'exit');
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  async function read() {
    const row = await lines.next();
    assert(!row.done, 'simulated service exited early');
    return JSON.parse(row.value);
  }
  try {
    const { device, cars, command } = await read();
    const accountScope = 'backend:' + encodeURIComponent(device.instance_id) + ':' + encodeURIComponent(device.device_id);
    const connection = { kind: 'ha', lan: true, url: 'http://100.84.5.10:8123', token: device.token, vehicles: cars,
      instanceId: device.instance_id, deviceId: device.device_id, accountScope };
    const target = [accountScope, cars[0].id, cars[0].vin];
    let count = 0;
    async function call(operation, params, recorder = false, revoke = false) {
      const input = { connection, request: { operation, params }, target, recorder };
      const { output, reads } = await host.run(input, async ({ url, method, headers, body }) => {
        assert.equal(url, connection.url + '/api/leapmotor/lan/v1');
        assert.equal(method, 'POST');
        assert(!Object.keys(headers).some(k => /cookie|authorization/i.test(k)));
        assert(!body.includes(device.token) && !body.includes(target[2]));
        server.stdin.write(JSON.stringify({ body, revoke }) + '\n');
        count++;
        return json(await read());
      });
      assert.equal(reads, 0);
      return JSON.parse(output);
    }
    assert.deepEqual((await call('vehicles', {})).result.map(car => car.id), [target[1]]);
    const report = { vehicle_ref: target[1], refresh: true };
    assert.equal((await call('state', report)).result.vehicleId, target[1]);
    if (name !== 'harmony') assert.equal((await call('state', report, true)).result.mileageAllowed, true);
    assert.equal((await call('control/submit', command)).result.msgId, command.request_id);
    const status = { vehicle_ref: target[1], request_id: command.request_id };
    assert.deepEqual(await call('control/status', status), success);
    assert.deepEqual(await call('vehicles', {}, false, true), { error: { code: 'unauthorized' } });
    assert.equal(count, name === 'harmony' ? 5 : 7);
    console.log('PASS', name, 'Python service, checked', count, 'replay denials, simulated command and revocation');
  } finally {
    server.stdin.end();
    const [code] = await exited;
    assert.equal(code, 0, 'simulated service failed');
  }
}

const platforms = { ios, android, harmony };
assert(process.argv.slice(2).every(name => Object.hasOwn(platforms, name)), 'Expected ios, android or harmony');
const dir = mkdtempSync(join(tmpdir(), 'leapmore-lan-'));
try {
  for (const [name, setup] of Object.entries(platforms)) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue;
    const host = setup(dir);
    try {
      await verify(name, host);
      if (process.env.LEAPMORE_SERVICE_ROOT) await verifyService(name, host, process.env.LEAPMORE_SERVICE_ROOT);
    } finally { await host.close(); }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
