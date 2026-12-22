import type { Vehicle } from '../../data/types.ts';

const direct = [
  ['basic', 'lock', '基础授权', '解锁、闭锁车辆'],
  ['control', 'car', '车辆控制', '快捷控车、充电、温控与备车'],
  ['location', 'locate', '车辆定位', '车辆位置与驻车照片'],
  ['mileage', 'chart', '里程能耗', '查看车辆里程和能耗'],
] as const;

const backend = [
  ['state', 'signal', '车辆状态', '电量、续航、门锁与充电状态'],
  ['control', 'car', '车辆控制', '含解锁、闭锁。可用操作以车辆权限为准'],
  ['location', 'locate', '车辆定位', '查看车辆位置'],
  direct[3],
] as const;

// With a history-only connection the vehicle, state and controls still belong to the phone account.
export function vehicleAccessRows(fullBackend: boolean, car: Vehicle, canSee: (grant: keyof NonNullable<Vehicle['grants']>) => boolean,
  uncertain = false, checkingControl = false) {
  const access = car.backendAccess;
  const rows = fullBackend && access ? [
    ...backend,
    ['media', 'camera', '车图和媒体', '车模与外观图。驻车照片还需定位授权'] as const,
    ['bluetoothStatus', 'bluetooth', '蓝牙资格查询', '仅查询开通资格'] as const,
  ] : fullBackend ? backend : direct;
  return rows.map(([key, icon, label, description]) => {
    const granted = key === 'state' ? access?.historyOnly !== true :
      key === 'media' || key === 'bluetoothStatus' ? access?.[key] === true :
      key === 'basic' || canSee(key);
    const pending = fullBackend && (uncertain && granted || key === 'control' && checkingControl);
    return { key, icon, label, description, granted: granted && !pending,
      status: pending ? '待核实' : key === 'basic' ? '必选' : granted ? '已授权' : '未授权' };
  });
}

export function controlAccessSummary(options: {
  device?: boolean | null; deviceChecking: boolean; deviceReadFailed?: boolean; forbidden: boolean; listFailed: boolean;
  listPending: boolean; upstreamFailed: boolean; upstreamDenied: boolean; control: boolean;
  stale: boolean; offline: boolean;
}) {
  const { device, deviceChecking, forbidden, listFailed, listPending, upstreamFailed, upstreamDenied, control } = options;
  const title = deviceChecking ? '正在读取本机控车授权…' : device === true ? '后端已允许本机控车' :
    device === false ? '后端未允许本机控车' :
    options.deviceReadFailed && !forbidden ? '暂时未读到本机控车授权，请刷新授权。' : '';
  const awaitingGrant = device === true && !control && !upstreamDenied;
  const blocked = device === false || forbidden;
  const checking = !blocked && (deviceChecking || listFailed || listPending || awaitingGrant);
  const notice = listFailed ? (upstreamFailed ? '零跑云暂时无法核实车辆权限' : '暂时无法核实车辆权限') +
    '，远程控制已暂停。请稍后刷新授权。' :
    forbidden ? '未获本机权限查询许可，请检查后端的设备授权。' :
    listPending ? '正在核实零跑账号的车辆权限…' :
    awaitingGrant ? '尚未核实有效控车权限，请点「刷新授权」重新检查。' :
    !blocked && control && options.offline ? '暂时无法读取车况，远程控制已暂停。' :
    !blocked && control && options.stale ? '车辆上报有延迟，后端会在发送前自动查询车况。需要最新状态的操作仍会单独核对。' : '';
  return { title, notice, checking, upstreamDenied: !blocked && !listFailed && !listPending && upstreamDenied };
}

export function backendControlHint(kind: 'ha' | 'server' | undefined, upstreamUnavailable: boolean) {
  if (upstreamUnavailable) return '后端已授权，当前零跑账号暂无可用的控车权限，请检查车辆分享授权。';
  return (kind === 'ha' ? '在 HA「零跑汽车」中打开这辆车的配置' :
    '在后端管理页打开「已配对设备」，找到这辆车') +
    '，分别调整本机的远程控制、位置、车图和媒体权限。保存后点「刷新授权」，无需重新配对。';
}
