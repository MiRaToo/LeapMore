import { currentLease, eligibleForDelegation, keyOffer, type KeyOffer, type KeyPurpose } from './keyAuthorization.ts';
import type { Vehicle } from '../../data/types.ts';
import type { BluetoothCheck } from '../../platform/settings.ts';
import type { SavedKeyStatus } from '../../platform/secure.ts';
import { bluetoothKeyIssue, bluetoothShareIssue } from '../../data/cloud/bluetoothAccess.ts';

// A backend's accountScope identifies a service installation and a paired phone.
// It is never a Leapmotor account, even if a provider supplies a matching string.
export function directBluetoothAccount(mode: string | null, scope: string) {
  return mode === 'cloud' ? /^cloud:([A-Za-z0-9_-]{1,80})$/.exec(scope)?.[1] ?? '' : '';
}

export interface BluetoothStatusProvider {
  bluetoothStatus(vehicleId: string, signal?: AbortSignal, recovery?: boolean): Promise<unknown>;
}

export const localKeyMessage: Record<SavedKeyStatus, string> = {
  none: '本机未找到这辆车的 LeapMore 钥匙。官方 App 的钥匙由它单独保管。',
  paused: '已保留本车钥匙，切换后端后已暂停。请保留本机数据，避免丢失原钥匙。',
  pending: '本机保留了未完成的开通记录。尚未收到车端确认，钥匙已暂停。',
  unknown: '暂时无法确认本机记录。请解锁手机后重试，保留原有 App 数据。',
};

// A continuation can never fall back to first-time enrollment. Both local
// readers must agree on which action the user can explicitly confirm.
export function keyRequestPurpose(offer: KeyOffer | undefined, saved: SavedKeyStatus | undefined,
  key: { enabled: boolean; paused?: boolean; pending?: boolean; resumePending?: boolean } | null): KeyPurpose | undefined {
  if (!offer || !currentLease(offer) || !key || key.enabled !== false || key.pending) return;
  // A prior paired approval can be resumed while awaiting the first BLE confirmation.
  // A pending direct-login attempt has no matching phone approval.
  if (key.resumePending) return key.paused && saved === 'pending' && offer.continue ? 'continue' : undefined;
  if (key.paused) return saved === 'paused' && offer.continue ? 'continue' : undefined;
  if (saved === 'none' && offer.enroll) return 'enroll';
}

export function recoveryHelp(stage: NonNullable<KeyOffer['recovery']>['stage']) {
  const transfer = stage === 'transfer';
  return {
    status: transfer ? '原手机配对已解除。可为这部手机重新申请钥匙。' :
      stage === 'submitted' ? '上次同步结果未确认，本机未找到钥匙。可以重新同步。' :
      '本机未找到钥匙。后端保留了上次记录，可以重新同步。',
    confirm: (transfer ? '将重新绑定到这部手机。' : '将再次向零跑云同步本车钥匙。') +
      '这可能影响其他手机上的钥匙。请备好其他解锁方式，完成近车认证后再使用。',
    action: transfer ? '确认换机并申请钥匙' : '重新同步钥匙',
    wait: '正在同步本机钥匙…',
  };
}

export const requestHelp = {
  enroll: {
    status: '已配对后端，可以为本机申请钥匙。确认申请后，还需靠近车辆完成蓝牙认证。',
    confirm: '首次开通会申请新钥匙。尚不确定是否会影响其他设备上的钥匙，请备好其他解锁方式。',
    action: '开通蓝牙钥匙',
    wait: '正在申请本机钥匙…',
  },
  continue: {
    status: '已配对后端，可以在这部手机上续用原钥匙。续用不会重新签发钥匙。',
    confirm: '只核验原手机和原钥匙，不重新签发。若核验失败，本机仍会保留原记录。',
    action: '续用本机钥匙',
    wait: '正在核验原钥匙…',
  },
} satisfies Record<KeyPurpose, { status: string; confirm: string; action: string; wait: string }>;

// Readiness of the phone's radio says nothing about a digital key or a car.
// Render only our own labels. Do not expose platform errors or identifiers.
export function phoneRadioMessage(check?: BluetoothCheck): string {
  if (check?.state === 'unsupported') return '系统未检测到低功耗蓝牙。';
  if (check?.state === 'off') return '手机蓝牙已关闭。';
  if (check?.state === 'unauthorized' || check?.permission === 'requestable' || check?.permission === 'settings') {
    if (check?.permissionKind === 'nearby') return 'LeapMore 尚无「附近的设备」权限。';
    if (check?.permissionKind === 'location') return '此系统需定位权限才能查找蓝牙设备，LeapMore 尚未获准。';
    return 'LeapMore 尚无蓝牙权限。';
  }
  if (check?.state !== 'ready' || check.permission !== 'granted') return '暂时无法读取蓝牙状态，请稍后重试。';
  if (check.locationEnabled === false) return '蓝牙已开启，此系统查找蓝牙设备还需要开启定位服务。';
  return '蓝牙已开启，LeapMore 已有蓝牙权限。';
}

const unsupported = '当前后端暂不支持为这部手机开通蓝牙钥匙。';
const unavailable = '暂时无法核实蓝牙钥匙授权，请检查网络或稍后重试。';
type BackendKind = 'ha' | 'server';

function keyPairing(kind?: BackendKind) {
  const options = kind === 'ha' ? '「远程控制」「仅查看蓝牙开通状态」' :
    kind === 'server' ? '「远程控车」「检查蓝牙绑定资格」' : '「车控」「蓝牙资格查询」';
  const permission = kind === 'server' ? '允许申请蓝牙钥匙' : '蓝牙钥匙授权';
  return '请在后端同时勾选' + options + '和「' + permission + '」，再用新配对码重新配对。';
}

// Only translate known status codes. Never display the provider's free text.
function unsupportedReason(reason: unknown, kind?: BackendKind) {
  switch (reason) {
    case 'pairing_scope_required': return '本次配对缺少钥匙授权。' + keyPairing(kind);
    case 'phone_binding_required': return '本次配对缺少手机绑定信息。请使用新版 LeapMore，在后端生成新配对码并用原手机重新配对。';
    case 'phone_already_bound': return '当前账号已为本车指定手机。请在原手机上续用钥匙。换机前请管理员在后端撤销旧手机配对，再用新手机重新检查。';
    case 'account_unavailable': return '请在后端更新本车的零跑授权，再点「重新检查」。';
    case 'model_unsupported': return '当前后端不支持为这辆车开通或续用蓝牙钥匙。请检查后端版本和车辆能力。';
  }
}

function eligibility(vehicle: Vehicle) {
  const issue = bluetoothKeyIssue(vehicle);
  if (vehicle.backendAccess?.bluetoothStatus && vehicle.shared === true && vehicle.boundOwner === false) {
    // The status operation can explain a missing door scope without giving
    // this device any control permission.
    return bluetoothShareIssue(vehicle);
  }
  return issue;
}

const unpaired = '本机的后端授权已失效，请重新配对。';

// Status is informational. It contains neither a target-phone grant nor a key.
// Never pass a service response, including its free-text reason, to the native driver.
export function backendBluetoothIssue(provider: BluetoothStatusProvider | null, vehicle: Vehicle | undefined,
  vehicleId: string, signal: AbortSignal): Promise<string>;
export function backendBluetoothIssue(provider: BluetoothStatusProvider | null, vehicle: Vehicle | undefined,
  vehicleId: string, signal: AbortSignal, verifiedPlugin: boolean, pairingBackend?: BackendKind): Promise<string | KeyOffer>;
export async function backendBluetoothIssue(provider: BluetoothStatusProvider | null, vehicle: Vehicle | undefined,
  vehicleId: string, signal: AbortSignal, verifiedPlugin = false, pairingBackend?: BackendKind) {
  signal.throwIfAborted();
  if (!provider) return unpaired;
  if (!vehicleId || vehicle?.id !== vehicleId || !vehicle.vin) return '该车辆不在本机的后端授权范围内。';
  if (vehicle.backendAccess?.historyOnly) return '当前配对仅用于记录同步。';
  if (vehicle.backendAccess?.bluetoothStatus === false) return '本次配对未授权查询蓝牙资格。' +
    (pairingBackend ? keyPairing(pairingBackend) : '请在后端开启蓝牙资格查询，再用新配对码重新配对。');
  const issue = eligibility(vehicle);
  if (issue) return issue;
  const {vin, shared, boundOwner} = vehicle;
  try {
    const recovery = verifiedPlugin && vehicle.backendAccess?.keyRecovery === 'manual-v1';
    const reply = await provider.bluetoothStatus(vehicleId, signal, recovery);
    signal.throwIfAborted();
    if (vehicle.id !== vehicleId || vehicle.vin !== vin || vehicle.shared !== shared ||
        vehicle.boundOwner !== boundOwner || vehicle.backendAccess?.historyOnly) return unavailable;
    const changed = eligibility(vehicle);
    if (changed) return changed;
    if (!reply || typeof reply !== 'object' || !('enrollment' in reply)) return unavailable;
    if (verifiedPlugin && eligibleForDelegation(vehicle, vehicleId)) {
      const offer = keyOffer(reply);
      if (offer) return offer.recovery && !recovery ? unavailable : offer;
    }
    if (reply.enrollment === 'unsupported') {
      const reason = 'reason' in reply ? unsupportedReason(reply.reason, pairingBackend) : undefined;
      const door = 'door_access' in reply ? reply.door_access : undefined;
      if (door === 'not_paired') return '本机未获后端车控权限。' +
        (reason ?? (pairingBackend ? keyPairing(pairingBackend) : '补充授权后，仍需单独验证这部手机。'));
      if (door === 'allowed' && vehicle.grants?.control && vehicle.commandRights?.includes('110'))
        return '本机已获远程门锁权限。' + (reason ?? '后端暂不支持为这部手机开通或续用蓝牙钥匙。');
      if (reason) return reason;
      if (door === 'not_granted') return '零跑账号当前未授予本车门锁权限。请先核对车辆共享范围。';
    }
    const missing = bluetoothKeyIssue(vehicle);
    if (missing) return missing;
    if (reply.enrollment === 'unsupported') return unsupported;
    if (reply.enrollment === 'available') return '尚无法验证零跑对这部手机的蓝牙钥匙授权，暂不能开通。';
    return unavailable;
  } catch (error) {
    signal.throwIfAborted();
    const code = error && typeof error === 'object' ? ('code' in error ? error.code :
      'kind' in error && error.kind === 'rate' ? 'rate_limited' : undefined) : undefined;
    switch (code) {
      case 'unauthorized': return unpaired;
      case 'ha_auth': return '请在本机检查 Home Assistant 授权，再检查蓝牙钥匙。';
      case 'studio_auth': return '请先更新魔搭令牌，无需重新配对或开通钥匙。';
      case 'upstream_auth': return '请在后端重新授权零跑账号，再检查蓝牙钥匙。';
      case 'vehicle_unavailable': return '该车辆不在本机的后端授权范围内。';
      case 'forbidden': return '后端未授权这部手机使用本车的蓝牙钥匙。';
      case 'unsupported': return unsupported;
      case 'rate_limited': return '检查蓝牙钥匙授权过于频繁，请稍后重试。';
      default: return unavailable;
    }
  }
}
