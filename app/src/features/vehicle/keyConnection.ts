// The native phase owns its short timeout. This second deadline only covers a
// lost Capacitor callback. A user deciding which car to select has a separate
// budget. A grant or vehicle share can expire during any of these steps.
export const keyStages = {
  starting: ['正在检查蓝牙权限', '请保持应用在前台，并允许使用蓝牙。', 34],
  retrieving: ['正在查找已绑定的车辆', '找不到时会重新扫描附近的车辆。', 13],
  scanning: ['正在查找本车蓝牙', '请将手机靠近车辆。', 14],
  choosing: ['选择本车蓝牙', '请核对设备，信号强度仅供参考。', 64],
  connecting: ['正在连接车辆蓝牙', '已找到设备，正在等待 iPhone 建立连接。', 19],
  discovering: ['正在查找钥匙服务', '蓝牙已连接，正在检查车辆支持的服务。', 14],
  subscribing: ['正在开启车辆回执', '已找到钥匙服务，正在准备接收车辆回复。', 12],
  authenticating: ['正在验证蓝牙钥匙', '已建立通信，正在等待车辆认证。', 16],
  configuring: ['正在同步自动解闭锁设置', '钥匙已认证，正在等待车辆确认设置。', 12],
} as const;
export type KeyStage = keyof typeof keyStages;
export type KeyCandidate = { id: string; name: string; signal?: number; minor?: number };

export class KeyConnectionTimeout extends Error {}

export function watchKeyConnection(signal: AbortSignal, expires: number, changed: (stage: KeyStage) => void) {
  signal.throwIfAborted();
  if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error('本机蓝牙授权已失效。');
  let stage: KeyStage | undefined;
  let fallback = false;
  let selected = false;
  let authenticationAttempt = 1;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reject!: (reason: unknown) => void;
  const failure = new Promise<never>((_, no) => { reject = no; });
  function stop() {
    disposed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
  function fail(reason: unknown) {
    if (disposed) return;
    stop();
    reject(reason);
  }
  function onAbort() { fail(signal.reason); }
  function advance(next: KeyStage) {
    if (disposed || next === stage) return;
    stage = next;
    clearTimeout(timer);
    const [title, , seconds] = keyStages[next];
    timer = setTimeout(() => {
      if (Date.now() >= expires) fail(new Error('本机蓝牙授权已失效。'));
      else fail(new KeyConnectionTimeout(title.replace(/^正在/, '') + '超时，请重新连接。'));
    }, Math.max(0, Math.min(seconds * 1000, expires - Date.now())));
    changed(next);
  }
  const order = Object.keys(keyStages);
  function progress(value: unknown, attempt?: number) {
    if (disposed || typeof value !== 'string' || !Object.hasOwn(keyStages, value)) return;
    const next = value as KeyStage;
    // Only a new native write resets the watchdog. One ticket fallback, two
    // busy retries and one parameter retry are possible in a single session.
    if (stage === 'authenticating' && next === stage && attempt === authenticationAttempt + 1 && attempt <= 5) {
      authenticationAttempt = attempt;
      stage = undefined;
    } else if (stage === 'connecting' && next === 'scanning' && !selected && !fallback) {
      // An old iOS peripheral was unavailable. Allow one fresh foreground scan.
      fallback = true;
    } else if (stage && order.indexOf(next) <= order.indexOf(stage)) return;
    advance(next);
  }
  function offer() {
    if (disposed || selected || (stage && order.indexOf(stage) > order.indexOf('choosing'))) return false;
    advance('choosing');
    return true;
  }
  function select() {
    if (disposed || selected || stage !== 'choosing') return false;
    selected = true;
    advance('connecting');
    return true;
  }
  signal.addEventListener('abort', onAbort, { once: true });
  advance('starting');
  return { progress, offer, select, stop, fail, failure };
}
