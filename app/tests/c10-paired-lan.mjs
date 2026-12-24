// Browser-facing test doubles cover only Keystore persistence and the vehicle.
// The Java sender, signed native receipt and HA LAN API run over the exact
// delivered protocol. A fake account and a loopback server are mandatory.
import assert from 'node:assert/strict';
import { android } from './native-lan/hosts.mjs';
import { fixtureAddress } from './backend-lan-fixture.mjs';
import { capture, pressButton, shows, until } from './backend-integration.mjs';

function install() {
  let request,session;
  let state = {enabled:false,paused:false,pending:false};
  const events = [], waiters = new Map();
  window.simulatedPhoneResult = (id,result) => {
    waiters.get(id)(result);
    waiters.delete(id);
  };
  function native(method,options,connection) {
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      waiters.set(id,resolve);
      window.simulatedPhone(JSON.stringify({id,phone:method,options,connection}));
    });
  }
  window.pairedLab = {
    methods:['registration','getPassiveKey','getSession','beginAuthorization','finishAuthorization','cancelAuthorization',
      'disableKey','connectKey','disconnectKey','addListener','removeListener','suspendAuthorization','setKeyZone'],
    events,
    failConnection() { state.connectionIssue = true; document.dispatchEvent(new Event('visibilitychange')); },
    record:()=> !state.paused ? 'none' : state.resumePending ? 'pending' : 'paused',
    async call(method,options,connection) {
      if (method==='getPassiveKey') return {...state};
      if (method==='getSession') return session ?? {};
      if (method==='removeListener' || method==='disconnectKey') return {};
      if (method==='registration') return native(method,undefined,null);
      if (method==='beginAuthorization') {
        if (state.enabled || (state.paused ? 'continue' : 'enroll') !== options.purpose) throw Error('wrong purpose');
        events.push('begin-'+options.purpose);
        request = await native(method,options,connection);
        return request;
      }
      if (method==='finishAuthorization') {
        if (!request || options.requestId !== request.requestId) throw Error('wrong request');
        const result = await native(method,options,connection);
        const {vin,vehicleId,scope,sessionId,purpose,zone,autoUnlock,autoLock} = options;
        if (result.renewed !== (purpose==='continue') || result.grantId !== options.grantId) throw Error('wrong result');
        events.push('accepted-'+purpose);
        state = {enabled:true,paused:false,pending:true,grantId:result.grantId,validUntil:result.validUntil,
          zone,autoUnlock,autoLock,running:true};
        return {...state,vin,vehicleId,scope,sessionId,purpose};
      }
      if (method==='disableKey') {
        if (!state.enabled || options.grantId !== state.grantId) throw Error('missing active grant');
        events.push('pause');
        session = undefined;
        state = {enabled:false,paused:true,pending:false,resumePending:state.pending,
          zone:state.zone,autoUnlock:state.autoUnlock,autoLock:state.autoLock};
        return {...state};
      }
      if (method==='connectKey') {
        if (!state.enabled || !options.usePairedKey || options.grantId !== state.grantId) throw Error('missing grant');
        state.pending = state.connectionIssue = false;
        events.push('mock-vehicle');
        session = {accountId:options.accountId,vin:options.vin,sessionId:options.sessionId,authenticated:true,
          connected:true,locked:true,features:['key'],passiveKey:{...state}};
        return session;
      }
      events.push('unexpected-'+method);
      throw Error('unexpected method');
    },
  };
}

export async function installPairedPhone(tab,url,directory) {
  assert.equal(url,'http://127.0.0.1:18123');
  const host = android(directory);
  await tab.send('Runtime.addBinding',{name:'simulatedPhone'});
  await tab.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+install.toString()+')()'});
  let failure;
  tab.on('Runtime.bindingCalled',({name,payload,executionContextId})=>{
    if (name !== 'simulatedPhone') return;
    const msg = JSON.parse(payload);
    void host.run(msg,async post=>{
      assert.equal(post.url,fixtureAddress+'/api/leapmotor/lan/v1');
      assert.equal(post.method,'POST');
      assert.deepEqual(Object.keys(JSON.parse(post.body)).sort(),['data','id','iv']);
      const reply = await fetch(url+'/api/leapmotor/lan/v1',{method:'POST',body:post.body,redirect:'error',
        headers:{'Content-Type':'application/json'}});
      return {status:reply.status,body:await reply.text()};
    }).then(result=>tab.send('Runtime.evaluate',{contextId:executionContextId,expression:
      'window.simulatedPhoneResult('+JSON.stringify(msg.id)+','+JSON.stringify(result)+')'})).catch(e=>{failure=e;});
  });
  return {
    close:()=>host.close(),
    async verify(operations) {
      try {
        assert(!operations.includes('bluetooth/authorize'));
        await tab.run('location.hash="/home?panel=control"');
        const open = '.control-menu [aria-label="蓝牙钥匙"]';
        await until(tab,'!!document.querySelector('+JSON.stringify(open)+')','key menu');
        await tab.click(open);
        const toggle = '.bluetooth-key-card [role=switch]';
        async function approve(label) {
          const completed = operations.filter(op => op === 'bluetooth/complete').length;
          await until(tab,'document.querySelector('+JSON.stringify(toggle)+')?.disabled===false','enabled C10 offer');
          await tab.click(toggle);
          await shows(tab,label);
          assert.equal(operations.filter(op => op === 'bluetooth/authorize').length, completed,
            'opening the confirmation sheet must not request a new key or renewal');
          assert.equal(await tab.run('pairedLab.events.filter(event=>event.startsWith("begin-")).length'), completed,
            'native authorization starts only after explicit confirmation');
          assert.equal(await tab.run('document.querySelector(\'input[aria-label="关闭自动解闭锁"]\').checked'), true);
          await capture(tab,label === '开通蓝牙钥匙'?'android-apply':'android-continue');
          await pressButton(tab,label);
          await until(tab, '!!document.querySelector(".bluetooth-key-card [aria-checked=true]")', 'saved key');
          assert.doesNotMatch(await tab.run('document.body.innerText'), /本机授权至|已保存钥匙|连接本车蓝牙|蓝牙未连接/);
          assert.equal(await tab.run('document.querySelector('+JSON.stringify(toggle)+').getAttribute("aria-checked")'),'true');
          assert.equal(await tab.run('document.body.innerText.includes("已通过车辆蓝牙认证")'),false);
        }
        await approve('开通蓝牙钥匙');
        await capture(tab,'android-awaiting-vehicle');
        await tab.click(toggle);
        await pressButton(tab,'暂停本机钥匙');
        await approve('续用本机钥匙');
        await tab.run('pairedLab.failConnection()');
        await shows(tab,'车辆蓝牙连接失败');
        await tab.click('.bluetooth-key-card > .row');
        await until(tab,'pairedLab.events.includes("mock-vehicle") && !document.querySelector(".bluetooth-key-card dialog[open]")','vehicle confirmed');
        await tab.click(toggle);
        await pressButton(tab,'暂停本机钥匙');
        await approve('续用本机钥匙');
        assert.deepEqual(await tab.run('pairedLab.events'),['begin-enroll','accepted-enroll','pause',
          'begin-continue','accepted-continue','mock-vehicle','pause','begin-continue','accepted-continue']);
        const state = await tab.run('testLANBridge()');
        assert(state.paired && !state.admin && !state.direct && !state.rejected);
        for (const op of ['bluetooth/authorize','bluetooth/complete']) assert.equal(operations.filter(x=>x===op).length,3,op);
      } catch (e) {
        await capture(tab,'paired-stalled',false);
        throw failure ?? e;
      }
    },
  };
}
