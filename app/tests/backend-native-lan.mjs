// Load the delivered pages with a simulated Capacitor bridge. Real app crypto,
// HA JSON handling and device permissions run end to end. OS-specific I/O is
// confined to the fixture transport and a disposable local download directory.
import assert from 'node:assert/strict';
import { fixtureAddress } from './backend-lan-fixture.mjs';

function install({ platform, url, recovery, checkKey, standalone }) {
  const local = 'http://' + new URL(url).hostname;
  let attempts = 0, probes = 0;
  if (recovery) {
    // Simulate a WebView that predates Crypto.randomUUID.
    Object.defineProperty(window.crypto, 'randomUUID', {value:undefined});
    window.pairingAttempts = () => attempts;
    window.pairingProbes = () => probes;
  }
  const vault = new Map(), files = new Map(), releases = new Set();
  const harmony = platform === 'openharmony';
  if (platform === 'ios') window.webkit = {messageHandlers:{bridge:{}}};
  if (platform === 'android') window.androidBridge = {};
  let saves = 0, rejected = 0, messages = 0, callbacks = 0;
  window.testLANBridge = () => ({
    paired:vault.has('leapmore-backend'), direct:vault.has('leapmotor-session'),
    admin:vault.has('ha-credential'), files:files.size, saves, messages, rejected, releases:releases.size,
  });
  function require(test) {
    if (test) return;
    rejected++;
    throw new Error('unexpected native LAN fixture call');
  }
  function save(name, blob) {
    require(/^leapmore-archive-\d{8}-\d{6}\.txt$/.test(name) && blob.size > 0);
    const a = document.createElement('a');
    a.download = name;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    saves++;
    return {saved:true};
  }
  const plugins = {
    LeapVault:['get','set','remove'], App:['getInfo','getLaunchUrl','addListener','removeListener'],
    Browser:['addListener','removeListener','close'], LeapSettings:['setEdgeBackEnabled', 'saveTripFile', 'saveText'],
    Filesystem:['writeFile','appendFile','deleteFile'],
    ...(harmony ? {LeapNet:['request']} : {LeapLan:['post','probe'], CapacitorHttp:['request']}),
  };
  if (window.pairedLab) plugins.DelegatedVehicleBluetooth = window.pairedLab.methods;
  if (checkKey || window.pairedLab) {
    plugins.LeapSettings.push('checkBluetooth');
    plugins.LeapVault.push('pausedKeyStatus');
    window.radioReads = 0;
    window.savedKeyReads = 0;
  }
  window.Capacitor = {
    PluginHeaders:Object.entries(plugins).map(([name, methods]) => ({name, methods:methods.map(name =>
      ({name, rtype:name === 'addListener' ? 'callback' : 'promise'}))})),
    nativeCallback:() => 'fixture-' + String(++callbacks),
    async nativePromise(plugin, method, options) {
      const lab = window.pairedLab;
      if (lab && plugin === 'DelegatedVehicleBluetooth') {
        require(!vault.has('leapmotor-session') && !vault.has('ha-credential'));
        return lab.call(method,options,JSON.parse(vault.get('leapmore-backend') ?? 'null'));
      }
      if (lab && plugin === 'LeapSettings' && method === 'checkBluetooth') {
        window.radioReads++;
        return {state:'ready',permission:'granted',locationEnabled:true};
      }
      if (lab && plugin === 'LeapVault' && method === 'pausedKeyStatus') return {status:lab.record()};
      if (checkKey && plugin === 'LeapSettings' && method === 'checkBluetooth') {
        require(options.request === false && Object.keys(options).length === 1);
        window.radioReads++;
        return { state:'ready', permission:'granted' };
      }
      if (plugin === 'LeapVault') {
        if (checkKey && method === 'pausedKeyStatus') {
          const pairing = JSON.parse(vault.get('leapmore-backend'));
          require(Object.keys(options).sort().join(',') === 'scope,vehicleId' &&
            options.scope === pairing.accountScope && pairing.vehicles?.length === 1 &&
            options.vehicleId === pairing.vehicles[0].id);
          window.savedKeyReads++;
          return { status: platform === 'ios' ? 'paused' : 'none' };
        }
        if (method === 'get') return {value:vault.get(options.key)};
        if (method === 'set') vault.set(options.key, options.value);
        if (method === 'remove') vault.delete(options.key);
      }
      if (plugin === 'Filesystem') {
        const {directory, path, data} = options;
        require(directory === 'CACHE' && /^leapmore-export-[a-f0-9]{32}\.txt$/.test(path));
        if (method === 'deleteFile') { require(files.delete(path)); return {}; }
        require((method === 'appendFile') === files.has(path));
        const part = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        require(part.length > 0 && part.length <= 192 * 1024);
        files.set(path, new Blob([files.get(path) ?? '', part]));
      }
      if (plugin === 'LeapSettings' && method === 'saveTripFile') {
        const blob = files.get('leapmore-export-' + options.token + '.txt');
        require(blob && blob.size === options.bytes);
        return save(options.name, blob);
      }
      if (plugin === 'LeapSettings' && method === 'saveText')
        return save(options.name, new Blob([options.text], {type:'text/plain;charset=utf-8'}));
      if (plugin === 'LeapNet' || plugin === 'CapacitorHttp') {
        // Supply offline answers to the two public release checks. No credentials,
        // request body, extra headers or other external destinations are allowed.
        if (options.method === 'GET') {
          require((harmony ? options.noRedirect : options.disableRedirects) === true &&
            !options.body && !options.data && Object.keys(options.headers).join() === 'Accept' &&
            options.headers.Accept === 'application/json' &&
            ['https://api.github.com/repos/MiRaToo/LeapMore/releases?per_page=30',
             'https://api.gitcode.com/api/v5/repos/MiraRato/LeapMore/releases?direction=desc&per_page=30'].includes(options.url));
          releases.add(options.url);
          return {status:200, data:harmony ? '[]' : []};
        }
        if (standalone) {
          const target = new URL(options.url);
          require(harmony && plugin === 'LeapNet' && target.origin === url && target.hostname === '127.0.0.1' &&
            target.pathname.startsWith('/api/v1/') && options.method === 'POST' && options.noRedirect === true);
          messages++;
          const response = await fetch(target, { method:'POST', headers:options.headers,
            body:options.body, redirect:'error', credentials:'omit', cache:'no-store' });
          return {status:response.status, data:await response.text()};
        }
        require(plugin === 'LeapNet' && options.url === url + '/api/leapmotor/lan/v1' &&
          options.method === 'POST' && options.noRedirect === true);
      }
      if (plugin === 'LeapLan' || plugin === 'LeapNet') {
        if (plugin === 'LeapLan') {
          if (method === 'probe') {
            require(recovery && Object.keys(options).join() === 'base' && options.base === local + ':8123');
            if (++probes === 1) throw Object.assign(new Error('never display unverified text'), {code:'lan_clock'});
            return {reachable:true};
          }
          require(method === 'post' && Object.keys(options).sort().join() === 'base,body,timeoutMs');
          if (recovery) {
            attempts++;
            require(options.base === (attempts === 1 ? local : local + ':8123'));
            if (attempts <= 2) {
              await new Promise(resolve => setTimeout(resolve, 480));
              throw Object.assign(new Error('never display unverified text'), { code: attempts === 1 ? 'lan_redirect' : 'lan_rejected' });
            }
          } else require(options.base === url);
        }
        const headers = harmony ? options.headers : {'Content-Type':'application/json'};
        // routeFixtureLAN checks the encrypted envelope, headers and exact destination.
        messages++;
        const response = await fetch(url + '/api/leapmotor/lan/v1', {method:'POST', headers,
          body:options.body, redirect:'error', credentials:'omit', cache:'no-store'});
        return {status:response.status, data:await response.text()};
      }
      return {};
    },
  };
}

export async function installHarmonyServer(phone, url) {
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const options = { url, platform: 'openharmony', standalone: true };
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source:'(' + install.toString() + ')(' + JSON.stringify(options) + ')' });
}

export async function installNativeLAN(phone, platform, recovery = false, checkKey = false) {
  assert.ok(['ios', 'android', 'openharmony'].includes(platform));
  const options = {url:fixtureAddress, platform, recovery, checkKey};
  await phone.send('Page.addScriptToEvaluateOnNewDocument', {source:'(' + install.toString() + ')(' + JSON.stringify(options) + ')'});
}

export async function verifyNativeLAN(phone, platform) {
  assert.equal(await phone.run('window.Capacitor.getPlatform()'), platform);
  const state = await phone.run('window.testLANBridge()');
  assert.ok(state.messages > 0);
  assert.deepEqual(state, {paired:true, direct:false, admin:false, saves:1, files:0, rejected:0,
    messages:await phone.run('window.lanCount'), releases:2});
  console.log('PASS', platform, 'mock bridge, device-only vault, encrypted transport, saved archive and no temporary files');
}
