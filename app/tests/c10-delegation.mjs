// Full AppService policy via a pipe. Mobile hardware and issuer are test doubles.
// Start a local Vite preview and set LEAPMORE_SERVICE_ROOT and LEAPMORE_PYTHON.
// node tests/browser-backend-bluetooth.mjs --delegation
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { browser, wait } from './cdp.mjs';
import { capture, pressButton, shows, until } from './backend-integration.mjs';

function installLab(platform, purpose, scenario, boot) {
  const local = { enabled: false, paused: purpose === 'continue', pending: false,
    zone: purpose === 'continue' ? 'far' : 'default', autoUnlock: false, autoLock: true };
  const events = window.keyEvents = [];
  const waiting = new Map();
  let sequence = 0, saved, connection, request, offline = false;
  const listeners = new Map();
  function pipe(op, params) {
    return new Promise(resolve => {
      const id = ++sequence;
      waiting.set(id, resolve);
      window.c10Pipe(JSON.stringify({ id, op, params }));
    });
  }
  window.c10Result = row => {
    waiting.get(row.id)?.(row.error ? {error:row.error} : {result:row.result});
    waiting.delete(row.id);
  };
  const scope = boot ? 'backend:' + boot.instance_id + ':' + boot.device_id : 'backend:fixture:phone';
  const vin = 'TEST0000000000000';
  function expect(ok) {
    if (!ok) { window.forbiddenCalls.push('invalid-mobile-operation'); throw new Error('fixture assertion'); }
  }
  function update(options) {
    Object.assign(local, { enabled:true, paused:false, pending:false, firstDiscovery:false, connectionIssue:false, running:true,
      autoUnlock: options.autoUnlock, autoLock: options.autoLock });
    connection = { accountId:scope, vin, connected:true, authenticated:true,
      features:['key'], sessionId:options.sessionId, passiveKey:{...local}, locked:true };
    events.push('vehicle-confirmed');
    return connection;
  }
  const lab = window.c10Fixture = {
    backend: boot && { accountScope:scope, deviceId:boot.device_id, instanceId:boot.instance_id,
      token:boot.token, url:'http://192.168.5.10:8123', lan:true, kind:'ha' },
    async lan(options) {
      expect(boot && options.base === lab.backend.url && Object.keys(options).sort().join(',') === 'base,body,timeoutMs');
      expect(Object.keys(JSON.parse(options.body)).sort().join(',') === 'data,id,iv');
      expect(events.length < 100);
      events.push('sealed-packet');
      const response = await pipe('test/lan',options.body);
      expect(typeof response.result === 'string');
      return {data:response.result};
    },
    metadata: local.paused ? 'paused' : 'none',
    methods: ['beginAuthorization', 'finishAuthorization', 'cancelAuthorization', 'suspendAuthorization', 'getSession', 'getPassiveKey',
      'setKeyZone', 'connectKey', 'disconnectKey', 'selectKeyDevice', 'disableKey', 'addListener', 'removeListener'],
    listener(options, callback) {
      const id = crypto.randomUUID();
      if (options.eventName === 'keyCandidates') listeners.set(id, callback);
      return id;
    },
    dispatch: async (op, params) => {
      events.push(op);
      if (offline) return {error:{code:'unavailable'}};
      if (op === 'bluetooth/authorize' && scenario === 'revoked') await pipe('test/revoke', {});
      if (op === 'bluetooth/authorize' && scenario === 'grant-changed') await pipe('test/change-grant', {});
      if (op === 'bluetooth/authorize' && scenario === 'owner-changed') await pipe('test/change-owner', {});
      return pipe(op, params);
    },
    revoke: async () => (await pipe('test/revoke', {})).result,
    setOffline(value) { offline = value; },
    replaceSession() { connection.passiveKey.grantId = crypto.randomUUID(); local.connectionIssue = true; },
    near() {
      if (platform === 'ios') local.connectionIssue = true; // unidentified peripheral
      else update({ ...local, sessionId:crypto.randomUUID() }); // native automatic connection
      document.dispatchEvent(new Event('visibilitychange'));
    },
    align: async () => (await pipe('test/align', {})).result,
    result: async () => (await pipe('test/finish', {})).result,
    get state() { return { ...local }; },
    async driver(method, options) {
      if (method === 'removeListener') return listeners.delete(options.callbackId);
      if (method === 'getSession' || method === 'getPassiveKey') {
        expect(options.accountId === scope && options.vin === vin);
        return method === 'getSession' ? connection ?? {} : { ...local };
      }
      events.push(method);
      if (method === 'beginAuthorization') {
        expect(!local.enabled && options.purpose === purpose && options.scope === scope && options.vin === vin &&
          options.vehicleId === 'second' && Object.keys(options).length === 5);
        const start = await pipe('test/begin', { purpose });
        request = { sessionId:options.sessionId, requestId:start.result.request_id, purpose };
        return request;
      }
      if (method === 'finishAuthorization') {
        expect(request && options.sessionId === request.sessionId && options.requestId === request.requestId &&
          options.purpose === purpose && options.scope === scope && options.vin === vin && options.vehicleId === 'second' &&
          !options.autoUnlock && options.autoLock && Object.keys(options).length === 12);
        const check = await pipe('test/redeem', { purpose, request_id:request.requestId, receipt_id:options.receiptId,
          grant_id:options.grantId, valid_until:options.validUntil });
        expect(check.result?.grantId && check.result.validUntil > Date.now());
        Object.assign(local, check.result, { enabled:true, paused:false, pending:true, firstDiscovery: platform === 'ios',
          running:true, zone:options.zone, autoUnlock:options.autoUnlock, autoLock:options.autoLock });
        if (scenario === 'expires') local.validUntil = Date.now() + 4500;
        request = undefined;
        return { scope, vin, vehicleId:'second', purpose, sessionId:options.sessionId, ...local };
      }
      if (method === 'cancelAuthorization') { request = undefined; return; }
      if (method === 'suspendAuthorization') {
        expect(options.grantId === local.grantId && options.scope === scope && options.vehicleId === 'second' &&
          options.vin === vin && Object.keys(options).length === 4);
        local.enabled = false;
        local.paused = true;
        connection = undefined;
        return;
      }
      if (method === 'connectKey') {
        expect(options.vin === vin && options.accountId === scope && options.usePairedKey && local.enabled &&
          !local.paused && options.grantId === local.grantId);
        if (platform === 'ios' && local.firstDiscovery) return new Promise((resolve, reject) => {
          saved = { options, resolve, reject };
          for (const cb of listeners.values()) cb({ sessionId:options.sessionId, candidates:[{ id:'phone-candidate-1', name:'模拟 C10 蓝牙' }] });
        });
        return update(options);
      }
      if (method === 'selectKeyDevice') {
        expect(saved && options.sessionId === saved.options.sessionId && options.candidateId === 'phone-candidate-1');
        saved.resolve(update(saved.options));
        saved = undefined;
        return;
      }
      if (method === 'disconnectKey') {
        if (saved?.options.sessionId === options.sessionId) {
          if (scenario !== 'cancel') saved.reject(Error('cancelled'));
          saved = undefined;
        }
        if (connection?.sessionId === options.sessionId) connection = undefined;
        return;
      }
      if (method === 'setKeyZone') {
        expect(options.vin === vin && options.accountId === scope && local.enabled && options.grantId === local.grantId);
        local.zone = options.zone;
        return { ...local };
      }
      if (method === 'disableKey') {
        expect(options.vin === vin && options.accountId === scope && local.enabled);
        local.enabled = false;
        connection = undefined;
        return { ...local };
      }
      expect(false);
    },
  };
  if (scenario === 'no-driver') delete lab.driver;
}

async function caseFor(installFixture, platform, kind, purpose, scenario) {
  const origin = new URL(process.env.LEAPMORE_DEMO_ORIGIN);
  assert.equal(origin.hostname, '127.0.0.1');
  const tab = await browser('about:blank', platform === 'android' ? 360 : 390, 810);
  const worker = spawn(process.env.LEAPMORE_PYTHON, ['-B', 'tests/c10_authority_fixture.py', purpose, ...(kind === 'lan' ? ['--lan'] : []), ...(scenario === 'wrong-vin' ? ['--wrong-vehicle'] : [])], {
    cwd:process.env.LEAPMORE_SERVICE_ROOT, stdio:['pipe','pipe','inherit'],
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
  });
  const closed = once(worker, 'close');
  const input = createInterface({input:worker.stdout});
  const label = [platform, kind, purpose, scenario].join('-');
  try {
    const [first] = await Promise.race([once(input, 'line'), closed.then(()=>{throw Error('issuer exited');})]);
    const {boot} = JSON.parse(first);
    assert.equal(!!boot, kind === 'lan');
    const contextIds = new Map();
    await tab.send('Runtime.addBinding', { name: 'c10Pipe' });
    tab.on('Runtime.bindingCalled', ({name, payload, executionContextId}) => {
      if (name !== 'c10Pipe') return;
      const req = JSON.parse(payload);
      contextIds.set(req.id, executionContextId);
      worker.stdin.write(JSON.stringify(req) + '\n');
    });
    input.on('line', line => {
      const reply = JSON.parse(line);
      const id = contextIds.get(reply.id);
      contextIds.delete(reply.id);
      void tab.send('Runtime.evaluate', { contextId:id, expression:'window.c10Result(' + JSON.stringify(reply) + ')' });
    });
    await tab.send('Network.enable');
    await tab.send('Network.setBlockedURLs', {urls:['https://*','http://192.*','http://*.leapmotor.com/*','http://*.leapmotor.cn/*']});
    await tab.send('Storage.clearDataForOrigin', { origin:origin.origin, storageTypes:'all' });
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source:
      '('+installLab.toString()+')('+[platform,purpose,scenario,boot].map(s=>JSON.stringify(s)).join(',')+');'+
      '('+installFixture.toString()+')('+[platform,kind].map(s=>JSON.stringify(s)).join(',')+');' });
    await tab.navigate(origin.href+'#/home?panel=control');
    if (scenario === 'wrong-vin') {
      await shows(tab,'未找到已授权车辆');
      await wait(900);
      const count = await tab.run('keyEvents.length');
      assert.ok(count > 0 && count < 16, 'a rejected frame immediately re-requested the car list ' + count + ' times');
      assert.equal(await tab.run('c10Fixture.state.enabled'), false);
      assert.equal(await tab.run('c10Fixture.align()'), true);
      await pressButton(tab,'重新检查车辆');
      await until(tab,'!!document.querySelector(".vcard") || !!document.querySelector(".control-menu")','manual vehicle recovery');
      assert.equal((await tab.run('c10Fixture.result()')).approvals, 0);
      assert.deepEqual(await tab.run('forbiddenCalls'), []);
      console.log('PASS',label,'mismatched state denied; bounded request count', count,'then manual list recovery');
      return;
    }
    const open = '.control-menu [aria-label="蓝牙钥匙"]';
    await until(tab,'!!document.querySelector('+JSON.stringify(open)+')','open');
    await tab.click(open);
    const toggle = '.bluetooth-key-card [role=switch]';
    if (scenario === 'no-driver') {
      await shows(tab,'尚无法验证');
      assert.equal(await tab.run('document.querySelector('+JSON.stringify(toggle)+').disabled'), true);
      assert.deepEqual(await tab.run('keyEvents'), ['bluetooth/status']);
    } else {
      await until(tab,'document.querySelector('+JSON.stringify(toggle)+')?.disabled === false','issuer offer');
      await tab.click(toggle);
      const submit = purpose === 'continue' ? '续用本机钥匙' : '开通蓝牙钥匙';
      await shows(tab,submit);
      await tab.click('input[aria-label="仅自动闭锁"]');
      if (platform === 'android' && kind === 'ha' && scenario === 'ok') await capture(tab, 'sim-c10-' + purpose);
      await pressButton(tab,submit);
      if (['revoked','owner-changed','grant-changed'].includes(scenario)) {
        await shows(tab,'未申请新钥匙');
        assert.equal(await tab.run('c10Fixture.state.paused && !c10Fixture.state.enabled'), true);
        assert.deepEqual(await tab.run('keyEvents'),['bluetooth/status','beginAuthorization','bluetooth/authorize','cancelAuthorization']);
      } else {
        await until(tab,'document.querySelector(".bluetooth-key-card [role=switch]")?.getAttribute("aria-checked")==="true"','saved, switch on');
        assert.doesNotMatch(await tab.run('document.body.innerText'), /本机已保存|本机授权至|连接本车蓝牙|蓝牙未连接|手动选择本车蓝牙/);
        const state = await tab.run('c10Fixture.state');
        assert.equal(state.pending, true);
        assert.equal(state.zone, purpose === 'continue' ? 'far' : 'default');
        assert.equal(await tab.run('document.body.innerText.includes("本机已通过车辆蓝牙认证")'), false);
        await tab.run('c10Fixture.near()');
        if (platform === 'ios') {
          await shows(tab,'手动选择本车蓝牙');
          await tab.click('.bluetooth-key-card > .row');
        }
        if (platform === 'ios') {
          await shows(tab,'模拟 C10 蓝牙');
          if (scenario === 'cancel') {
            await pressButton(tab,'取消连接');
            await shows(tab,'重新连接');
            assert.equal(await tab.run('keyEvents.includes("vehicle-confirmed")'),false);
            await pressButton(tab,'重新连接');
            await shows(tab,'模拟 C10 蓝牙');
          }
          await tab.run('[...document.querySelectorAll("button")].find(e=>e.innerText.includes("模拟 C10 蓝牙")).click()');
        }
        await until(tab,'!c10Fixture.state.pending && !document.querySelector(".bluetooth-key-card dialog[open]")','native vehicle confirmed');
        assert.doesNotMatch(await tab.run('document.body.innerText'), /本机已通过|蓝牙已连接|本机授权至|连接本车蓝牙/);
        if (platform === 'android' && kind === 'ha') await capture(tab, 'sim-c10-connected-' + purpose);
        assert.equal(await tab.run('c10Fixture.state.pending'), false);
        if (scenario === 'stale') {
          await tab.run('c10Fixture.replaceSession(); document.dispatchEvent(new Event("visibilitychange"))');
          await shows(tab,'车辆蓝牙连接失败');
          await tab.click('.bluetooth-key-card > .row');
          await until(tab,'!c10Fixture.state.connectionIssue && !document.querySelector(".bluetooth-key-card dialog[open]")','retry succeeded');
        }
        await tab.click('[aria-label="感应区设置"]');
        const full = scenario === 'ok';
        for (const [zone, title] of (full ? [['near','近'], ['far','远'], ['default','默认']] : [['near','近']])) {
          await pressButton(tab, title);
          await until(tab,'c10Fixture.state.zone==='+JSON.stringify(zone)+
            ' && document.querySelector(\'[aria-label="感应区"] [aria-pressed=true]\')?.innerText==='+JSON.stringify(title),'zone acknowledgement');
        }
        await tab.run('[...document.querySelectorAll("dialog[open] [aria-label=关闭]")].at(-1).click()');
        const modes = full ? [['自动解锁和闭锁',true,true],['仅自动解锁',true,false],['仅自动闭锁',false,true]] : [];
        modes.push(['关闭自动解闭锁',false,false]);
        for (const [name,unlock,lock] of modes) {
          await tab.click('[aria-label="解闭锁方式"]');
          await shows(tab,'应用到车辆');
          await tab.click('input[aria-label="'+name+'"]');
          await pressButton(tab,'应用到车辆');
          await until(tab,'c10Fixture.state.autoLock==='+lock+' && c10Fixture.state.autoUnlock==='+unlock+
            ' && !document.body.innerText.includes("应用到车辆")', 'mode acknowledgement');
        }
        if (scenario === 'suspended' || scenario === 'expires') {
          if (scenario === 'suspended') {
            assert.equal(await tab.run('c10Fixture.revoke()'), true);
            await tab.run('document.dispatchEvent(new Event("visibilitychange"))');
          }
          await until(tab,'keyEvents.includes("suspendAuthorization")', 'suspend on lost lease');
          await until(tab,'!document.querySelector(".bluetooth-key-card [aria-checked=true]")', 'no stale BLE UI');
          assert.equal(await tab.run('c10Fixture.state.paused && !c10Fixture.state.enabled'),true);
          assert.equal(await tab.run('keyEvents.filter(e=>e==="suspendAuthorization").length'),1);
          assert.equal(await tab.run('keyEvents.includes("disableKey")'),false);
        } else if (scenario === 'offline') {
          const original = await tab.run('c10Fixture.state.validUntil');
          const reads = await tab.run('keyEvents.filter(v=>v==="bluetooth/status").length');
          await tab.run('c10Fixture.setOffline(true); document.dispatchEvent(new Event("visibilitychange"))');
          await until(tab,'keyEvents.filter(v=>v==="bluetooth/status").length>'+reads,'offline lease check');
          await wait(240);
          assert.equal(await tab.run('c10Fixture.state.validUntil'),original);
          assert.equal(await tab.run('keyEvents.includes("suspendAuthorization")'),false);
          assert.equal(await tab.run('document.querySelector(".bluetooth-key-card [role=switch]")?.getAttribute("aria-checked")'), 'true');
        }
        const events = await tab.run('keyEvents');
        assert.equal(events.filter(e=>e==='vehicle-confirmed').length, 1 + modes.length + (scenario === 'stale' ? 1 : 0));
        for (const step of ['beginAuthorization','finishAuthorization']) assert.equal(events.filter(e=>e===step).length,1);
        if (boot) {
          assert.equal(events.includes('bluetooth/authorize'), false);
          assert.ok(events.filter(e=>e==='sealed-packet').length >= 2);
        } else assert.equal(events.filter(e=>e==='bluetooth/authorize').length,1);
      }
    }
    const result = await tab.run('c10Fixture.result()');
    assert.equal(result.approvals, ['no-driver','revoked','grant-changed'].includes(scenario) ? 0 : 1);
    assert.equal(result.other_owner, scenario === 'owner-changed');
    if (purpose === 'continue') assert.equal(result.existing,true);
    assert.deepEqual(await tab.run('forbiddenCalls'), []);
    assert.deepEqual(tab.errors, []);
    console.log('PASS',label,'only simulated vehicle and issuer, no phone login or remote control');
  } catch (error) {
    console.error('FAIL',label,await tab.run('document.body.innerText.slice(-520)'),await tab.run('keyEvents'));
    throw error;
  } finally {
    worker.stdin.end();
    await tab.close();
    assert.equal((await closed)[0], 0);
  }
}

export async function checkDelegation(installFixture) {
  for (const [platform,kind,purpose,scenario] of [
    ['android','lan','enroll','wrong-vin'],
    ['android','lan','enroll','ok'], ['android','lan','continue','ok'],
    ['android','ha','enroll','ok'], ['android','ha','continue','ok'],
    ['ios','server','enroll','ok'], ['ios','ha','continue','ok'],
    ['ios','lan','enroll','ok'], ['ios','lan','continue','ok'], ['ios','ha','enroll','ok'],
    ['ios','server','continue','revoked'], ['ios','server','enroll','no-driver'],
    ['android','server','continue','revoked'], ['android','ha','enroll','no-driver'],
    ['android','lan','continue','suspended'], ['ios','server','continue','offline'],
    ['android','server','enroll','expires'], ['android','ha','continue','owner-changed'],
    ['ios','server','enroll','cancel'], ['android','lan','continue','stale'], ['ios','ha','continue','grant-changed'],
  ]) await caseFor(installFixture, platform, kind, purpose, scenario);
}
