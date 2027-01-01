import { CapacitorPlugin, PluginCall, openVehicleCipher } from 'harmony-capacitor';
import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { preferences } from '@kit.ArkData';
import { Vault, observeVehicleKeys } from './LeapNative';
import { digest } from '../widget/WidgetDirect';
import { background } from './Background';
import { KeyRadio } from './KeyRadio';
import { KeyIssuer } from './KeyIssuer';
import { createKeyDriver, KeyDriver, KeyHost } from './KeyWorker';

let alive = true;
let current: KeyDriver | undefined;
export async function disposeVehicleKeys(): Promise<void> {
  const driver = current;
  current = undefined;
  observeVehicleKeys(undefined);
  if (driver) await driver.dispose();
}
interface KeyState { paused: boolean; }
export function keyVisibility(visible: boolean): void {
  alive = visible;
  current?.visibility(visible);
}

class VehicleBluetooth extends CapacitorPlugin {
  private driver: KeyDriver;
  private paired: boolean;
  constructor(driver: KeyDriver, paired: boolean) {
    super();
    this.driver = driver;
    this.paired = paired;
    const common = ['getSession', 'getKeyDiagnostics', 'getPassiveKey', 'disableKey', 'setKeyZone',
      'connectKey', 'disconnectKey', 'selectKeyDevice', 'setLock'];
    const extras = paired ? ['registration', 'beginAuthorization', 'finishAuthorization', 'cancelAuthorization',
      'suspendAuthorization'] : ['enrollKey'];
    common.concat(extras).forEach(method => this.registerMethod(method, call => { this.invoke(method, call); }));
  }
  private async invoke(method: string, call: PluginCall): Promise<void> {
    try { call.resolve(await this.driver.call(this.paired, method, call.getJsonArgs() ?? new Object())); }
    catch (err) {
      const detail = (err as Error).message;
      const code = ['upstream_auth', 'studio_auth', 'unauthorized', 'bluetooth_address', 'rate_limited',
        'binding_mismatch', 'bluetooth_signature', 'bluetooth_not_sent', 'delivery_unknown'].includes(detail) ? detail : 'vehicle_key';
      const message = /^[\u4e00-\u9fff，。]{4,80}$/.test(detail) ? detail : '蓝牙操作未完成，请核对授权并在车旁重试。';
      call.rejectMessage(code, message);
    }
  }
  publish(event: string, data: object): void { this.notifyListeners(event, data); }
}

export class VehicleKeys {
  direct: VehicleBluetooth;
  paired: VehicleBluetooth;
  constructor(context: common.UIAbilityContext) {
    const encoder = new util.TextEncoder();
    const decoder = util.TextDecoder.create('utf-8');
    const base64 = new util.Base64Helper();
    const vault = new Vault(context);
    const issuer = new KeyIssuer(vault);
    const radio = new KeyRadio();
    const key = 'vehicle-key-native-v1';
    // Only a deny flag may live outside Asset Store. It must survive a
    // process restart if revocation arrives with the device locked.
    const guard = preferences.getPreferencesSync(context, { name: 'vehicle_key_guard' });
    const host: KeyHost = {
      foreground: () => alive,
      uuid: () => util.generateRandomUUID(true),
      encode: value => encoder.encodeInto(value),
      decode: value => decoder.decodeToString(value),
      base64: value => base64.encodeToStringSync(value),
      bytes: value => base64.decodeSync(value),
      hash: digest, cipher: openVehicleCipher,
      read: async (name) => {
        const value = (await vault.get(name)) ?? '';
        if (name !== key || !value || guard.getSync('suspended', false) !== true) return value;
        const state = JSON.parse(value) as KeyState;
        state.paused = true;
        return JSON.stringify(state);
      },
      save: async value => {
        if (!value || (JSON.parse(value) as KeyState).paused) {
          guard.putSync('suspended', true);
          await guard.flush();
        }
        if (value) await vault.set(key, value);
        else await vault.remove(key);
        if (guard.hasSync('suspended')) {
          guard.deleteSync('suspended');
          await guard.flush();
        }
      },
      registration: create => issuer.registration(create),
      redeem: (target, session, raw) => issuer.redeem(target, session, raw),
      status: (target, session) => issuer.status(target, session),
      publish: (paired, event, result) => (paired ? this.paired : this.direct).publish(event, result),
      background: async on => {
        if (!on) {
          vault.endRuntime();
          return background(context, 'bluetoothInteraction');
        }
        await vault.beginRuntime();
        try {
          await background(context, 'bluetoothInteraction', () => {
            vault.endRuntime();
            current?.backgroundCancelled();
          });
        } catch { vault.endRuntime(); throw new Error('未能启动后台任务'); }
      },
      scan: (id, found) => radio.scan(id, found),
      stopScan: id => radio.stopScan(id),
      connect: (id, device, lost) => radio.connect(id, device, lost),
      discover: id => radio.discover(id),
      subscribe: (id, receive) => radio.subscribe(id, receive),
      write: (id, data) => radio.write(id, data),
      close: id => radio.close(id)
    };
    const driver = createKeyDriver(host);
    current = driver;
    this.direct = new VehicleBluetooth(driver, false);
    this.paired = new VehicleBluetooth(driver, true);
    observeVehicleKeys(driver);
    driver.reconcile().catch(() => {});
  }
}
