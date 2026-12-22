import { secureUUID } from '../../src/platform/secureUUID';
import type { LiveVehicleClient } from '../../src/data/cloud/LiveClient';
import { encodeRemote, OperationPinRejected, RemoteCommandError } from '../../src/data/cloud/remote';
import { backendState, backendVehicles, shareExpired, type BackendState } from '../../src/data/backend/protocol';
import type { Vehicle } from '../../src/data/types';
import type { QuickHost } from './worker';

type Receipt = Awaited<ReturnType<LiveVehicleClient['sendCommand']>>;

const failures: Record<string, string> = {
  forbidden: '当前后端未授权这项操作', unauthorized: '设备授权已失效，请打开 App 重新配对',
  upstream_auth: '请在个人后端重新登录', ha_auth: '请重新授权 Home Assistant',
  studio_auth: '请在 App 检查魔搭令牌和空间访问权限', history_only: '当前连接只允许同步记录',
  pin_locked: '车辆操作密码已锁定，请在官方 App 中处理', pin_unset: '请先在官方 App 设置车辆操作密码',
  stale_state: '车况过期，请先刷新', rate_limited: '操作频繁，请稍后再试',
  vehicle_unavailable: '绑定车辆已不可用', unsupported: '后端暂不支持此操作',
  expired: '操作已过期，请查看车况', conflict: '操作状态已变化，请查看车况',
  invalid_format: '操作参数无效，请检查车辆或预设',
};

function fresh(state: BackendState, now: number) {
  const at = state.reportedAt ?? state.recordingFallbackAt;
  return state.freshness === 'fresh' && typeof at === 'number' && Number.isSafeInteger(at)
    && now - at >= -5000 && now - at <= 30 * 60_000;
}

export function quickPaired(host: QuickHost, id: string, vin: string, check: () => void):
  Pick<LiveVehicleClient, 'getVehicles' | 'getState' | 'sendCommand' | 'queryCommand'> {
  let vehicle: Vehicle | undefined;
  let accepted: string | undefined;
  const current = () => {
    if (!vehicle?.grants?.control || !vehicle.commandRights?.length || shareExpired(vehicle)
      || vehicle.shared && !Number.isSafeInteger(vehicle.shareExpiresAt)) throw new RemoteCommandError(failures.forbidden);
    return vehicle;
  };
  async function request<T>(operation: string, params: Record<string, unknown>): Promise<T> {
    check();
    if (!host.backend) throw new RemoteCommandError('请更新 LeapMore 后再使用后端快捷控车');
    const response = await host.backend(JSON.stringify({ operation, params }));
    const envelope = JSON.parse(response || 'null');
    const code = envelope?.error?.code;
    if (operation !== 'control/submit' && code === 'invalid_response') throw new RemoteCommandError('后端返回的数据不完整，请检查服务');
    if (operation === 'control/submit' && code === 'pin_rejected') throw new OperationPinRejected('车辆操作密码错误');
    if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(failures, code)) throw new RemoteCommandError(failures[code]);
    if (envelope?.error || envelope?.result == null) throw new Error();
    check();
    return envelope.result as T;
  }
  return {
    async getVehicles() {
      const vehicles = backendVehicles(await request<Vehicle[]>('vehicles', {}));
      vehicle = vehicles.find(row => row.id === id && row.vin === vin);
      return [current()];
    },
    async getState(vehicleId) {
      if (vehicleId !== id) throw new RemoteCommandError(failures.vehicle_unavailable);
      const state = backendState(await request<BackendState>('state', { vehicle_ref: id, refresh: true }), current());
      if ('vin' in state && state.vin !== vin) throw new RemoteCommandError(failures.vehicle_unavailable);
      if (state.controlAllowed !== true) throw new RemoteCommandError(failures.forbidden);
      if (!fresh(state, Date.now())) throw new RemoteCommandError(failures.stale_state);
      return state;
    },
    async sendCommand(vehicleId, command, pin, signal, preparing, _pinVerified, expectedVin) {
      signal.throwIfAborted();
      const car = current();
      if (vehicleId !== id || expectedVin !== vin) throw new RemoteCommandError(failures.vehicle_unavailable);
      if (command.kind === 'preheat' || command.kind === 'prepareSchedule') throw new RemoteCommandError(failures.unsupported);
      const commandId = encodeRemote(command, {}, car).id;
      if (commandId == null || !car.commandRights?.includes(String(commandId))) throw new RemoteCommandError(failures.forbidden);
      const rid = secureUUID();
      const expires = Date.now() + 30_000;
      preparing();
      const result = await request<Receipt>('control/submit', { vehicle_ref: id, vin, command, pin, request_id: rid,
        expires_at: expires });
      // A mismatched receipt may follow a genuine submission. Never resubmit it or display a confirmation.
      if (result?.msgId !== rid || result.vehicleId !== id || result.vin !== vin || result.commandId !== commandId
        || !Number.isSafeInteger(result.sentAt) || result.sentAt >= expires || result.sentAt < expires - 90_000) throw new Error();
      const before = backendState(result.before, current());
      if ('vin' in before && before.vin !== vin || before.controlAllowed !== true || !fresh(before, result.sentAt)) throw new Error();
      accepted = rid;
      return { ...result, before };
    },
    async queryCommand(receipt) {
      current();
      if (!accepted || receipt.msgId !== accepted || receipt.vehicleId !== id || receipt.vin !== vin) throw new Error();
      const result = await request<string>('control/status', { vehicle_ref: id, request_id: receipt.msgId });
      current();
      return result === 'confirmed' || result === 'failed' ? result : 'pending';
    },
  };
}
