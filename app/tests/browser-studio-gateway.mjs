// A synthetic gateway runs inside a fresh CDP target. The App sees the exact
// Studio API origin. The browser only sends requests to our loopback service.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import md5 from 'blueimp-md5';
import { input, pressButton, shows, until } from './backend-integration.mjs';

const api = 'https://studio-local-demo.api-inference.modelscope.net';
const deviceHeader = 'X-LeapMore-Authorization';

// Stringified for Page.addScriptToEvaluateOnNewDocument. Keep credentials inside
// the closure and report only method names and verdicts, including across reloads.
function intercept({ origin, base, api, deviceHeader, tokens }) {
  if (location.origin !== origin) return;
  const fetch = window.fetch.bind(window);
  let device, expireAt, expired = false;
  window.expireStudioAt = op => { expireAt = op; };
  window.fetch = async (resource, init = {}) => {
    const url = new URL(resource instanceof Request ? resource.url : resource, location.href);
    const headers = new Headers(init.headers ?? resource.headers);
    const report = (op, phase, slot) => window.studioCheck(JSON.stringify({ op, phase, slot }));
    const fail = kind => {
      report(kind, 'invalid');
      throw Error('unexpected Studio request');
    };
    const sensitive = text => tokens.some(t => text.includes(t));
    if (sensitive(url.href) || sensitive(String(init.body))) return fail('credential outside headers');
    if (url.origin !== api) {
      if (url.origin === base || [...headers].some(([, value]) => sensitive(value))) return fail('unexpected origin');
      if (url.origin !== origin && /^https?:$/.test(url.protocol)) {
        if (['api.github.com', 'api.gitcode.com'].includes(url.hostname) && url.pathname.endsWith('/releases')) return Response.json([]);
        throw new TypeError('External traffic disabled in Studio tests');
      }
      return fetch(resource, init);
    }
    const op = /^\/api\/v1\/([a-z][a-z0-9_-]*(?:\/[a-z0-9_-]+)*)$/.exec(url.pathname)?.[1];
    if (!op || url.href !== api + '/api/v1/' + op || init.method !== 'POST' ||
        init.redirect !== 'error' || init.credentials !== 'omit' || init.cache !== 'no-store' ||
        init.referrerPolicy !== 'no-referrer') return fail('request options');
    const slot = tokens.findIndex(t => 'Bearer ' + t === headers.get('Authorization'));
    const bearer = headers.get(deviceHeader);
    if (slot < 0 || [...headers].some(([key, value]) => key !== 'authorization' && sensitive(value))) return fail('platform header');
    if (op === 'pair' ? bearer !== null :
      !/^Bearer [A-Za-z0-9._~-]{24,512}$/.test(bearer) || (device && bearer !== device)) return fail('device header');
    if (op === expireAt) { expired = true; expireAt = undefined; }
    if (!slot || expired && slot === 1) {
      report(op, 'rejected', slot);
      return Response.json({ error: { message: 'Synthetic gateway rejection', request_id: 'fake' } },
        { status: slot ? 403 : 401 });
    }
    report(op, 'forwarded', slot);
    headers.delete('Authorization');
    const response = await fetch(base + url.pathname, { ...init, headers });
    if (op === 'pair' && response.ok) {
      const result = (await response.clone().json()).result;
      if (!result?.token || result.auth_header !== deviceHeader) return fail('pairing response');
      device = 'Bearer ' + result.token;
    } else if (op !== 'pair' && !device) device = bearer;
    return response;
  };
}

export async function studioGateway(phone, { origin, base, packaged }) {
  assert.ok([origin, base].every(value => /^http:\/\/127\.0\.0\.1:\d+$/.test(value)));
  const tokens = Array.from({ length: 3 }, () => 'ms-' + randomBytes(24).toString('hex'));
  const events = [];
  await phone.send('Runtime.addBinding', { name: 'studioCheck' });
  phone.on('Runtime.bindingCalled', event => {
    if (event.name === 'studioCheck') events.push(JSON.parse(event.payload));
  });
  await phone.send('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + intercept.toString() + ')(' + JSON.stringify({ origin, base, api, deviceHeader, tokens }) + ')',
  });
  const press = label => pressButton(phone, label);
  const count = (op, phase, slot) => events.filter(row => row.op === op &&
    (!phase || row.phase === phase) && (slot === undefined || row.slot === slot)).length;
  const assertClean = async () => {
    assert.deepEqual(events.filter(e => e.phase === 'invalid'), []);
    assert.ok(await phone.run(`!${JSON.stringify(tokens)}.some(t =>
      JSON.stringify([localStorage, sessionStorage, location.href, document.body.innerText]).includes(t))`),
    'platform secrets stay out of preferences, visible messages and addresses');
  };
  async function fill(code, records = false, reject = true) {
    const invitation = 'com.leapmore.app://pair#' + new URLSearchParams({ kind: 'server', url: api, code });
    await input(phone, '#backend-address', records ? 'https://local-demo.ms.show' : invitation);
    if (records) await input(phone, '#backend-code', code);
    await shows(phone, '魔搭访问令牌');
    await shows(phone, records ? '当前只同步记录' : '完整连接仍可控车');
    assert.ok(await phone.run('document.querySelector("#studio-token[type=password][autocomplete=off]") !== null'));
    if (reject) {
      const attempts = count('pair'), denials = count('pair', 'rejected', 0);
      const verify = () => press(records ? '配对并同步记录' : '验证并查看车辆');
      if (!records) {
        await input(phone, '#studio-token', tokens[1]);
        await input(phone, '#backend-address', api + '.invalid');
        assert.ok(await phone.run('document.querySelector("#studio-token").value === ""'), 'clear token on host change');
        await input(phone, '#studio-token', tokens[1]);
        await verify();
        await shows(phone, '请粘贴魔搭创空间');
        assert.equal(count('pair'), attempts);
        await input(phone, '#backend-address', invitation);
      }
      await input(phone, '#studio-token', 'ms-short');
      await verify();
      await shows(phone, '请填写以 ms- 开头');
      assert.equal(count('pair'), attempts);
      await input(phone, '#studio-token', tokens[0]);
      await verify();
      await shows(phone, '魔搭没有通过访问验证');
      assert.equal(count('pair'), attempts + 1);
      assert.equal(count('pair', 'rejected', 0), denials + 1);
      assert.ok(await phone.run('document.querySelector("#backend-code").value===' + JSON.stringify(code)));
      await assertClean();
    }
    await input(phone, '#studio-token', tokens[reject ? 1 : 2]);
  }
  async function rotate(records = false) {
    const attempts = count('pair'), submits = count('control/submit'), verified = count('vehicles', 'forwarded', 2);
    const key = records ? 'backend-records:' + md5('sample') : 'leapmore-backend';
    const saved = async slot => {
      if (packaged) return;
      assert.ok(await phone.run(`import('/src/platform/secure.ts').then(async store => {
        const value = await store.secureGet(${JSON.stringify(key)});
        return value?.url === ${JSON.stringify(api)} && value.studioToken === ${JSON.stringify(tokens[slot])}
          && value.authHeader === ${JSON.stringify(deviceHeader)} && value.token !== value.studioToken;
      })`), 'vault contains the expected Studio credential');
    };
    await phone.run('location.hash=' + JSON.stringify(records ? '/backend?use=records' : '/backend'));
    await shows(phone, new URL(api).host);
    if (records) {
      const probe = count('vehicles', 'rejected', 1);
      await phone.run('window.expireStudioAt("vehicles")');
      await press('检查连接');
      await shows(phone, '魔搭没有通过访问验证');
      assert.ok(count('vehicles', 'rejected', 1) > probe);
      await shows(phone, '只读');
    } else {
      await shows(phone, '原设备配对已保留');
      assert.equal(count('control/submit', 'rejected'), 1);
      assert.equal(count('control/submit', 'forwarded'), 0);
    }
    await saved(1);
    await press('更新魔搭令牌');
    const rejected = count('vehicles', 'rejected', 0);
    await input(phone, '#studio-token', tokens[0]);
    await press('验证并更新令牌');
    await shows(phone, '魔搭没有通过访问验证');
    await until(phone, '!!document.querySelector(".studio-renew [type=submit]:enabled")', 'rejected token update');
    assert.equal(count('vehicles', 'rejected', 0), rejected + 1);
    await saved(1);
    await input(phone, '#studio-token', tokens[2]);
    await press('验证并更新令牌');
    await shows(phone, '魔搭令牌已更新，原配对已保留');
    await until(phone, '!document.querySelector("#studio-token")', 'closed token editor');
    await saved(2);
    assert.ok(count('vehicles', 'forwarded', 2) > verified);
    assert.equal(count('pair'), attempts);
    assert.equal(count('control/submit'), submits);
    await assertClean();
    console.log('PASS Studio', records ? 'history' : 'full', 'gateway rejection, validated credential update and retained pairing');
  }
  async function rejectedControl() {
    await phone.run('window.expireStudioAt("control/submit")');
    await phone.click('.lock-state');
    await input(phone, '[aria-label="零跑操作密码"]', '246810');
    await press('确认发送');
    await until(phone, '/魔搭/.test(document.body.innerText)', 'gateway denial');
    await rotate();
    await phone.run('location.hash="/home"');
    await until(phone, '!!document.querySelector(".lock-state:not([disabled])")', 'state after gateway recovery');
    await shows(phone, '车门已锁');
    assert.equal(count('control/submit'), 1, 'no automatic replay of a denied command');
  }
  async function verify(submits) {
    await assertClean();
    assert.equal(count('control/submit', 'forwarded'), submits);
    assert.equal(count('control/submit'), submits + 1);
    assert.ok(count('state', 'forwarded', 2) > 0);
    assert.ok(count('pair', 'rejected') > 0);
    console.log('PASS Studio App dual headers, no command replay, simulated state readback');
  }
  return { fill, rotate, rejectedControl, verify };
}
