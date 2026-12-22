// Simulator/browser only. This file never enters the app's assets or native targets.
import { installFixture as directFixture } from '../browser-ios-bluetooth.mjs';
import { installFixture as backendFixture } from '../browser-backend-bluetooth.mjs';

function installRadio(backend, scenario, delay, direct, paired, kind) {
  const state = window.keyLab = { events: [], forbidden: [], attempts: 0, phase: 'idle' };
  const listeners = new Map();
  const oldDevice = ['known', 'rediscover', 'rescan'].includes(scenario);
  const mode = { autoUnlock: false, autoLock: false };
  const grant = { grantId: crypto.randomUUID(), validUntil: Date.now() + 3600000 };
  const record = { enabled: true, paused: false, pending: !oldDevice, firstDiscovery: !oldDevice, running: true,
    ...mode, zone: 'default', ...(backend && grant) };
  const fixtures = [
    { id: '00000000-0000-4000-8000-000000111111', name: '模拟 C10', signal: -48, minor: 9 },
    { id: '00000000-0000-4000-8000-000000222222', name: '模拟车辆 2', signal: -82, minor: 8 },
  ];
  let current, session = {};
  const labels = {
    scanning:'开始扫描', choosing:'等待选择设备，候选数', retrieving:'尝试连接已记住的设备', connecting:'已向系统发起蓝牙连接',
    discovering:'系统已确认蓝牙连接', subscribing:'已发现数据通道，订阅回执',
    authenticating:'已订阅回执，准备认证', configuring:'已验证车辆认证回执',
  };
  function emit(event, value) {
    for (const [type, callback] of listeners.values()) if (type === event) callback(value);
  }
  function listen(options, callback) {
    const id = crypto.randomUUID();
    listeners.set(id, [options.eventName, callback]);
    return id;
  }
  function note(step) {
    state.events.push({ step, ms: Math.round(performance.now() - state.start) });
  }
  function stage(a, next) {
    if (a !== current) return;
    state.phase = next;
    note(labels[next]);
    emit('keyProgress', { sessionId: a.sessionId, stage: next });
  }
  const wait = factor => new Promise(resolve => setTimeout(resolve, delay * factor));
  function fail(a, message) {
    if (a !== current) return;
    current = undefined;
    state.phase = 'failed';
    note(message);
    a.reject(new Error(message));
  }
  async function connect(a) {
    if (a !== current) return;
    stage(a, 'connecting');
    if (a.scenario === 'lost') return;
    for (const next of ['discovering','subscribing','authenticating','configuring']) {
      await wait(1);
      if (current !== a) return;
      if (a.scenario === 'timeout' && next === 'discovering') return fail(a,'连接车辆蓝牙超时，请靠近车辆后重试。');
      if (a.scenario === 'reject' && next === 'configuring') return fail(a,'车辆拒绝了蓝牙钥匙认证。');
      stage(a, next);
    }
    await wait(1);
    if (current !== a) return;
    const incomplete = a.scenario === 'settings' || a.scenario === 'settingsRejected';
    const configurationIssue = a.scenario === 'settingsRejected' ? 'rejected' : 'timeout';
    Object.assign(record, { firstDiscovery: false, pending: false, configurationPending: incomplete,
      autoUnlock: a.autoUnlock, autoLock: a.autoLock, zonePending: false, running: !incomplete && (a.autoUnlock || a.autoLock) });
    session = { accountId: a.accountId, vin: a.vin, sessionId: a.sessionId, features:['key'], connected: true,
      authenticated: true, passiveKey: { ...record, ...(incomplete && { configurationIssue }) } };
    state.phase = incomplete ? 'settingsPending' : 'ready';
    note(incomplete ? '钥匙已认证，自动解闭锁设置待确认' : '蓝牙钥匙已就绪');
    current = undefined;
    a.resolve(session);
    emit('sessionChanged', {});
  }
  async function search(a) {
    if (!a.rescan && !record.firstDiscovery) {
      stage(a, 'retrieving');
      await wait(1);
      if (a !== current) return;
      if (a.scenario !== 'rediscover') return connect(a);
      stage(a, 'connecting');
      await wait(1);
      if (a !== current) return;
      note('原设备未连接，重新扫描');
    }
    stage(a, 'scanning');
    await wait(1);
    if (a !== current) return;
    stage(a, 'choosing');
    emit('keyCandidates', { sessionId: a.sessionId, candidates: fixtures });
  }
  function invalid(method) {
    state.forbidden.push(method);
    throw new Error('模拟器不支持这项操作');
  }
  async function driver(method, options) {
    if (method === 'removeListener') return listeners.delete(options.callbackId);
    if (method === 'getSession') return session;
    if (method === 'getPassiveKey') return { ...record };
    if (method === 'getKeyDiagnostics') return { runs: state.at ? [{ at: state.at, automatic: false, events: state.events }] : [] };
    if (method === 'connectKey') {
      if (current || !options.usePairedKey || options.vin !== 'TEST0000000000000' ||
          options.accountId !== (backend ? 'backend:fixture:phone' : 'owner') ||
          (backend && options.grantId !== grant.grantId)) return invalid(method);
      state.at = Date.now(); state.start = performance.now(); state.events = []; session = {};
      state.attempts++;
      // An event from the previous operation must not consume the new selection.
      emit('keyProgress', { sessionId: 'stale', stage: 'configuring' });
      emit('keyCandidates', { sessionId: 'stale', candidates: [{ id: 'stale', name: '已失效的设备' }] });
      return new Promise((resolve, reject) => {
        current = { ...options, resolve, reject, scenario: state.attempts === 1 ? scenario : 'success' };
        void search(current);
      });
    }
    if (method === 'selectKeyDevice') {
      if (!current || current.sessionId !== options.sessionId || !fixtures.some(item => item.id === options.candidateId))
        return invalid(method);
      state.picked = Math.round(performance.now()-state.start);
      note('已收到设备选择');
      if (options.candidateId !== fixtures[0].id) current.scenario = 'reject';
      void connect(current);
      return;
    }
    if (method === 'disconnectKey') {
      if (current?.sessionId === options.sessionId) fail(current, '蓝牙连接已关闭。');
      if (session.sessionId === options.sessionId) session = {};
      return;
    }
    if (method === 'setKeyZone') {
      Object.assign(record, {zone: options.zone, zonePending: true});
      return { ...record };
    }
    return invalid(method);
  }
  if (backend) {
    window.c10Fixture = { listener: listen, driver,
      methods: ['getSession','getKeyDiagnostics','getPassiveKey','connectKey','selectKeyDevice','disconnectKey','addListener','removeListener','setKeyZone'],
      dispatch(op) {
        if (op !== 'bluetooth/status') return invalid(op);
        return { result:{delegation:'issuer-v1', door_access:'allowed', enrollment:'available', continuation:'available',
          grant_id:grant.grantId, valid_until:grant.validUntil} };
      } };
    paired('ios',kind);
  } else {
    direct(null);
    const bridge = window.Capacitor;
    const callback = bridge.nativeCallback, promise = bridge.nativePromise;
    bridge.nativeCallback = (plugin,method,args,cb) => plugin === 'VehicleBluetooth' ? listen(args,cb) : callback(plugin,method,args,cb);
    bridge.nativePromise = (plugin,method,args) => plugin === 'VehicleBluetooth' ? driver(method,args) : promise(plugin,method,args);
  }
}

// The two test-only bridges never read the system's credentials or use a vehicle transport.
export function fixtureCode(backend, scenario, delay, kind = 'server') {
  return '('+installRadio.toString()+')('+JSON.stringify(backend)+','+JSON.stringify(scenario)+','+delay+','+
    directFixture.toString()+','+backendFixture.toString()+','+JSON.stringify(kind)+');';
}
