import { CapacitorPlugin, PluginCall } from 'harmony-capacitor';
import { abilityAccessCtrl, bundleManager, shortcutManager, common, Permissions } from '@kit.AbilityKit';
import { util, url } from '@kit.ArkTS';
import { image } from '@kit.ImageKit';
import { WidgetValues } from '../widget/WidgetValues';
import { BusinessError, deviceInfo, screenLock } from '@kit.BasicServicesKit';
import { asset } from '@kit.AssetStoreKit';
import { connection, http, socket } from '@kit.NetworkKit';
import { rcp } from '@kit.RemoteCommunicationKit';
import { preferences } from '@kit.ArkData';
import { formBindingData, formInfo, formProvider } from '@kit.FormKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { userAuth } from '@kit.UserAuthenticationKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { access } from '@kit.ConnectivityKit';
import type { KeyDriver } from './KeyWorker';

function reject(call: PluginCall, message: string): void { call.rejectMessage('LEAPMORE', message); }
const utf8 = new util.TextEncoder();
const decoder = util.TextDecoder.create('utf-8');
interface SaveResult { saved: boolean }
interface DiagnosticEnvironment {
  os: string; sdk: number; activeNetwork?: boolean; wifi?: boolean; cellular?: boolean; ethernet?: boolean;
  vpn?: boolean; validated?: boolean; networkInfoError?: number;
}
interface AppIconStatus { icon: string; canChange: boolean; }
interface BluetoothStatus { state: string; permission?: string; permissionKind?: string; }

interface BackState { canGoBack: boolean; }
interface AppFocus { isActive: boolean; }
export class LeapSettings extends CapacitorPlugin {
  private handlesBack: boolean | undefined;
  // undefined leaves fallback handling to the WebView during startup. At
  // the root return false so the launcher, not old WebView history, wins.
  handleBack(): boolean | undefined {
    if (this.handlesBack === undefined || !this.hasListeners('backButton')) return undefined;
    if (!this.handlesBack) return false;
    const state: BackState = { canGoBack: false };
    this.notifyListeners('backButton', state);
    return true;
  }
  pageFocus(active: boolean): void {
    const state: AppFocus = { isActive: active };
    this.notifyListeners('appStateChange', state);
  }
  private readonly context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    super();
    this.context = context;
    this.registerMethod('setBackState', call => {
      this.handlesBack = call.getBoolean('handled');
      call.resolve();
    });
    this.registerMethod('setSystemBarAppearance', call => {
      const top = call.getString('top'), bottom = call.getString('bottom');
      if (!/^#[0-9a-f]{6}$/i.test(top) || !/^#[0-9a-f]{6}$/i.test(bottom)) {
        reject(call, '无效的系统栏颜色');
        return;
      }
      try {
        // ArkWeb paints the background and modal scrims behind both bars.
        // Only change icon contrast here, leaving the system theme intact.
        const main = this.context.windowStage.getMainWindowSync();
        main.setWindowBackgroundColor(bottom);
        main.setWindowSystemBarProperties({
          statusBarColor: '#00000000', statusBarContentColor: call.getBoolean('darkStatus') ? '#ffffff' : '#000000',
          navigationBarColor: '#00000000', navigationBarContentColor: call.getBoolean('dark') ? '#ffffff' : '#000000',
        }).then(() => call.resolve()).catch(() => reject(call, '无法设置系统栏颜色'));
      } catch { reject(call, '无法设置系统栏颜色'); }
    });
    this.registerMethod('open', call => {
      if (call.getString('target') !== 'app') { reject(call, '请进入系统设置'); return; }
      abilityAccessCtrl.createAtManager().requestPermissionOnSetting(this.context, ['ohos.permission.ACCESS_BLUETOOTH'])
        .then(() => call.resolve()).catch(() => reject(call, '请在系统设置中为 LeapMore 允许蓝牙权限'));
    });
    this.registerMethod('diagnosticEnvironment', call => { this.diagnosticEnvironment(call); });
    this.registerMethod('checkBluetooth', call => { this.checkBluetooth(call); });
    this.registerMethod('saveCsv', call => { this.saveText(call); });
    this.registerMethod('saveText', call => { this.saveText(call); });
    this.registerMethod('downloadPackage', call => { this.downloadPackage(call); });
    this.registerMethod('saveTripFile', call => { this.saveTripFile(call); });
    this.registerMethod('saveModelFile', call => { this.saveModelFile(call); });
    this.registerMethod('saveRewardImage', call => {
      this.saveDocument(call, 'LeapMore-微信赞赏码.png', () =>
        this.context.resourceManager.getRawFileContentSync('www/assets/wechat-reward-qr.png'));
    });
    this.registerMethod('openAmap', call => { this.openAmap(call); });
    this.registerMethod('openRelease', call => {
      const address = call.getString('url');
      const isReleaseSite = /^https:\/\/(github\.com|gitcode\.com)\//.test(address);
      const isInstaller = /^https:\/\/leapmore\.mirato66\.cloud\/downloads\/[a-z0-9][a-z0-9._%-]*\.hap\?v=[a-f0-9]{16}$/i.test(address);
      if (!isReleaseSite && !isInstaller && address !== 'https://leapmore.mirato66.cloud/' && address !== 'https://pan.quark.cn/s/9e6168a73f21' &&
          address !== 'https://afdian.com/a/mirato' && address !== 'https://lbs.amap.com/' &&
          address !== 'https://console.amap.com/dev/key/app') {
        reject(call, '无效外部链接'); return;
      }
      this.context.startAbility({ action: 'ohos.want.action.viewData', uri: address, entities: ['entity.system.browsable'] })
        .then(() => call.resolve()).catch(() => reject(call, '无法打开系统浏览器'));
    });
    this.registerMethod('getAppIcon', call => { this.getAppIcon(call); });
    this.registerMethod('setAppIcon', call => { this.setAppIcon(call); });
  }

  private async checkBluetooth(call: PluginCall): Promise<void> {
    const status: BluetoothStatus = { state: 'unavailable', permissionKind: 'nearby' };
    try {
      const permission: Permissions = 'ohos.permission.ACCESS_BLUETOOTH';
      const manager = abilityAccessCtrl.createAtManager();
      const app = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION).appInfo;
      const granted = abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
      if (manager.checkAccessTokenSync(app.accessTokenId, permission) !== granted) {
        if (!call.getBoolean('request')) {
          status.state = 'unauthorized';
          status.permission = 'requestable';
          call.resolve(status);
          return;
        }
        const result = await manager.requestPermissionsFromUser(this.context, [permission]);
        if (result.authResults[0] !== granted) {
          status.state = 'unauthorized';
          status.permission = 'settings';
          call.resolve(status);
          return;
        }
      }
      status.permission = 'granted';
      const state = access.getState();
      if (state === access.BluetoothState.STATE_ON || state === access.BluetoothState.STATE_BLE_ON) status.state = 'ready';
      else if (state === access.BluetoothState.STATE_OFF) status.state = 'off';
    } catch (error) {
      const code = (error as BusinessError).code;
      if (code === 201) status.state = 'unauthorized';
      else if (code === 801) status.state = 'unsupported';
    }
    call.resolve(status);
  }

  private async diagnosticEnvironment(call: PluginCall): Promise<void> {
    const facts: DiagnosticEnvironment = { os: deviceInfo.osFullName, sdk: deviceInfo.sdkApiVersion };
    try {
      const net = await connection.getDefaultNet();
      facts.activeNetwork = net.netId !== 0;
      if (facts.activeNetwork) {
        const caps = await connection.getNetCapabilities(net);
        facts.wifi = caps.bearerTypes.includes(connection.NetBearType.BEARER_WIFI);
        facts.cellular = caps.bearerTypes.includes(connection.NetBearType.BEARER_CELLULAR);
        facts.ethernet = caps.bearerTypes.includes(connection.NetBearType.BEARER_ETHERNET);
        facts.vpn = caps.bearerTypes.includes(connection.NetBearType.BEARER_VPN);
        facts.validated = caps.networkCap?.includes(connection.NetCap.NET_CAPABILITY_VALIDATED);
      }
    } catch (error) {
      facts.networkInfoError = (error as BusinessError).code;
    }
    call.resolve(facts);
  }

  private async getAppIcon(call: PluginCall): Promise<void> {
    const result: AppIconStatus = { icon: 'simple', canChange: false };
    if (deviceInfo.sdkApiVersion >= 26) {
      try {
        const icons = await bundleManager.getAlternateIcons();
        const original = icons.find(icon => icon.iconName === 'original');
        result.canChange = !!original;
        if (original?.enabled) result.icon = 'original';
      } catch { reject(call, '无法读取系统图标'); return; }
    }
    call.resolve(result);
  }

  private async setAppIcon(call: PluginCall): Promise<void> {
    const icon = call.getString('icon');
    if (icon !== 'simple' && icon !== 'original') { reject(call, '应用图标无效'); return; }
    if (deviceInfo.sdkApiVersion < 26) { reject(call, '当前系统不支持更换桌面图标'); return; }
    try {
      await bundleManager.setAlternateIcon(icon === 'original' ? 'original' : '');
      call.resolve();
    } catch { reject(call, '系统未能切换应用图标'); }
  }

  private async openAmap(call: PluginCall): Promise<void> {
    const app = call.getString('app');
    const web = call.getString('web');
    if (!app.startsWith('amapuri://route/plan/?') || !web.startsWith('https://uri.amap.com/navigation?')) {
      reject(call, '导航地址无效');
      return;
    }
    try { await this.context.startAbility({ action: 'ohos.want.action.viewData', uri: app }); }
    catch {
      try { await this.context.startAbility({ action: 'ohos.want.action.viewData', uri: web }); }
      catch { reject(call, '无法打开高德地图'); return; }
    }
    call.resolve();
  }

  private async saveText(call: PluginCall): Promise<void> {
    const name = call.getString('name');
    if (!/^[a-zA-Z0-9_-]+\.(csv|txt)$/.test(name)) { reject(call, '文件名或文本无效'); return; }
    await this.saveDocument(call, name, () => utf8.encodeInto(call.getString('text')));
  }

  private validModelHeader(header: DataView, bytes: number, name: string): boolean {
    if (name.endsWith('.zip')) return header.getUint32(0, true) === 0x04034b50;
    if (name.endsWith('.fbx')) {
      const magic = 'Kaydara FBX Binary  \x00\x1a\x00';
      for (let i = 0; i < magic.length; i++) {
        if (header.getUint8(i) !== magic.charCodeAt(i)) return false;
      }
      return true;
    }
    const jsonLength = header.getUint32(12, true);
    return header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 &&
      header.getUint32(8, true) === bytes && bytes % 4 === 0 && header.getUint32(16, true) === 0x4e4f534a &&
      jsonLength > 0 && jsonLength % 4 === 0 && jsonLength <= bytes - 20;
  }

  private downloadingPackage: boolean = false;

  private async downloadPackage(call: PluginCall): Promise<void> {
    const address = call.getString('url');
    const name = hapName(address);
    if (!name || this.downloadingPackage) { reject(call, '安装包地址无效或正在下载'); return; }
    this.downloadingPackage = true;
    try {
      const path = this.context.cacheDir + '/leapmore-update-' + util.generateRandomUUID() + '.hap';
      const source = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.NOFOLLOW);
      const result: SaveResult = { saved: false };
      try {
        const size = await fetchHap(address, name, source.fd);
        await checkHap(source.fd, size);
        const options = new picker.DocumentSaveOptions();
        options.newFileNames = [name];
        const targets = await new picker.DocumentViewPicker(this.context).save(options);
        if (targets.length > 0) {
          fileIo.lseek(source.fd, 0);
          const dest = await fileIo.open(targets[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
          try {
            await fileIo.copyFile(source.fd, dest.fd);
            if ((await fileIo.stat(dest.fd)).size !== size) throw new Error('写入不完整');
            result.saved = true;
          } finally { await fileIo.close(dest); }
        }
      } finally {
        try { await fileIo.close(source); } finally { await fileIo.unlink(path); }
      }
      call.resolve(result);
    } catch { reject(call, '下载或保存安装包失败'); }
    finally { this.downloadingPackage = false; }
  }

  private async saveTripFile(call: PluginCall): Promise<void> {
    const name = call.getString('name');
    const token = call.getString('token');
    const bytes = call.getNumber('bytes');
    const archive = /^leapmore-archive-[0-9]{8}-[0-9]{6}\.txt$/.test(name);
    const png = /^leapmore-track-[0-9]{8}-[0-9]{6}\.png$/.test(name) && bytes >= 45;
    if ((!archive && !png) || !/^[0-9a-f]{32}$/.test(token) || !Number.isSafeInteger(bytes) || bytes <= 0) {
      reject(call, '导出文件参数无效');
      return;
    }
    await this.copyCachedFile(call, name, token, bytes, false);
  }

  private async saveModelFile(call: PluginCall): Promise<void> {
    const name = call.getString('name');
    const token = call.getString('token');
    const bytes = call.getNumber('bytes');
    if (typeof name !== 'string' || typeof token !== 'string' ||
      !/^leapmore-model-[0-9]{8}-[0-9]{6}\.(fbx|glb|zip)$/.test(name) || !/^[0-9a-f]{32}$/.test(token) ||
      !Number.isInteger(bytes) || bytes > (name.endsWith('.zip') ? 65 : 32) * 1024 * 1024 ||
      bytes < (name.endsWith('.zip') ? 30 : name.endsWith('.glb') ? 24 : 28)) {
      reject(call, '模型文件参数无效');
      return;
    }
    await this.copyCachedFile(call, name, token, bytes, true);
  }

  private async copyCachedFile(call: PluginCall, name: string, token: string, bytes: number, model: boolean): Promise<void> {
    try {
      const cache = this.context.getApplicationContext().cacheDir;
      const path = cache + '/leapmore-export-' + token + name.slice(-4);
      const source = await fileIo.open(path, fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW);
      const result: SaveResult = { saved: false };
      try {
        const info = await fileIo.stat(source.fd);
        if (!info.isFile() || info.size !== bytes) throw new Error('缓存文件无效');
        if (name.endsWith('.png')) {
          const header = new ArrayBuffer(16);
          const expected = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
          const read = await fileIo.read(source.fd, header);
          const bytesRead = new Uint8Array(header);
          if (read !== expected.length || !expected.every((b, i) => bytesRead[i] === b)) throw new Error('行程图片格式无效');
          fileIo.lseek(source.fd, 0);
        } else if (model) {
          const header = new ArrayBuffer(23);
          if (await fileIo.read(source.fd, header) !== header.byteLength ||
            !this.validModelHeader(new DataView(header), bytes, name)) throw new Error('模型文件无效');
          fileIo.lseek(source.fd, 0);
        }
        const options = new picker.DocumentSaveOptions();
        options.newFileNames = [name];
        const targets = await new picker.DocumentViewPicker(this.context).save(options);
        if (targets.length > 0) {
          if ((await fileIo.stat(source.fd)).size !== bytes) throw new Error('缓存文件已变更');
          const file = await fileIo.open(targets[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
          try {
            await fileIo.copyFile(source.fd, file.fd);
            if ((await fileIo.stat(file.fd)).size !== bytes) throw new Error('写入不完整');
          } finally { await fileIo.close(file); }
          result.saved = true;
        }
      } finally { await fileIo.close(source); }
      call.resolve(result);
    } catch { reject(call, model ? '无法保存模型文件' : name.endsWith('.png') ? '无法保存行程长图' : '无法保存档案文件'); }
  }

  private async saveDocument(call: PluginCall, name: string, contents: () => Uint8Array): Promise<void> {
    try {
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = [name];
      const targets = await new picker.DocumentViewPicker(this.context).save(options);
      if (targets.length > 0) {
        const bytes = contents();
        const file = fileIo.openSync(targets[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          let offset = 0;
          while (offset < bytes.byteLength) {
            const remaining = bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + bytes.byteLength);
            const count = fileIo.writeSync(file.fd, remaining);
            if (count <= 0) throw new Error('写入不完整');
            offset += count;
          }
        }
        finally { fileIo.closeSync(file); }
      }
      const result: SaveResult = { saved: targets.length > 0 };
      call.resolve(result);
    } catch { reject(call, '无法保存文件'); }
  }
}

// Accept only the HAP destinations constructed by releases.ts. Never use a server-provided filename.
function hapName(address: string): string {
  if (typeof address !== 'string' || address.length > 512) return '';
  const match = /^https:\/\/(?:leapmore\.mirato66\.cloud\/downloads\/|(?:github\.com\/MiRaToo\/LeapMore|gitcode\.com\/MiraRato\/LeapMore)\/releases\/download\/v?\d+\.\d+\.\d+[a-zA-Z0-9.+-]*\/)([a-zA-Z0-9][a-zA-Z0-9._+-]{0,180}\.[hH][aA][pP])(?:\?v=[a-f0-9]{16})?$/.exec(address.replace(/%2B/g, '+'));
  return match ? match[1] : '';
}

async function fetchHap(address: string, name: string, fd: number): Promise<number> {
  const max = 256 * 1024 * 1024;
  for (let hop = 0; hop <= 4; hop++) {
    const transport = rcp.createSession({ requestConfiguration: { transfer: {
      autoRedirect: false, timeout: { connectMs: 15000, transferMs: 600000 }
    } }, headers: { 'accept-encoding': 'identity' } });
    try {
      let bytes = 0;
      let failed = false;
      const receive: rcp.IncomingDataCallback = (chunk: ArrayBuffer): void => {
        if (failed) return;
        try {
          if (bytes + chunk.byteLength > max) throw new Error('安装包过大');
          let offset = 0;
          while (offset < chunk.byteLength) {
            const count = fileIo.writeSync(fd, offset === 0 ? chunk : chunk.slice(offset));
            if (count <= 0) throw new Error('写入不完整');
            offset += count;
          }
          bytes += offset;
        } catch {
          failed = true;
          transport.cancel();
        }
      };
      const reply = await transport.get(address, receive);
      if (failed) throw new Error('安装包写入失败');
      if ([301, 302, 303, 307, 308].includes(reply.statusCode)) {
        const next = reply.headers.location || '';
        const asset = address.startsWith('https://github.com/') &&
          /^https:\/\/release-assets\.githubusercontent\.com\/github-production-release-asset\/[^\s#\\]+$/.test(next);
        if (!asset && hapName(next) !== name) throw new Error('无效的下载地址');
        await fileIo.truncate(fd, 0);
        fileIo.lseek(fd, 0);
        address = next;
        continue;
      }
      const length = reply.headers['content-length'];
      if (reply.statusCode !== 200 || reply.headers['content-range'] !== undefined ||
        (length !== undefined && Number(length) !== bytes)) throw new Error('安装包下载不完整');
      return bytes;
    } finally { transport.close(); }
  }
  throw new Error('下载重定向次数过多');
}

// Check the ZIP header and end-of-directory so HTML errors and truncated transfers are not exported.
async function checkHap(fd: number, size: number): Promise<void> {
  if (size < 52 || (await fileIo.stat(fd)).size !== size) throw new Error('安装包大小异常');
  const header = new ArrayBuffer(4);
  fileIo.lseek(fd, 0);
  if (await fileIo.read(fd, header) !== 4 || new DataView(header).getUint32(0, true) !== 0x04034b50) {
    throw new Error('安装包格式异常');
  }
  const tail = new ArrayBuffer(Math.min(size, 65535 + 22));
  fileIo.lseek(fd, size - tail.byteLength);
  if (await fileIo.read(fd, tail) !== tail.byteLength) throw new Error('安装包读取失败');
  const view = new DataView(tail);
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50 && view.getUint16(i + 10, true) > 0 &&
      view.getUint16(i + 20, true) === tail.byteLength - i - 22 &&
      view.getUint32(i + 12, true) + view.getUint32(i + 16, true) === size - tail.byteLength + i) return;
  }
  throw new Error('安装包格式异常');
}

interface SessionKind { kind?: string; lan?: boolean; }
export class Vault {
  // Only the two running services opt in to this in-process session. Assets
  // remain DEVICE_UNLOCKED. Never retain PINs, biometric data or key material.
  private static running: Set<Vault> = new Set();
  private session: Map<string, string | undefined> = new Map();
  private context?: common.Context;
  private static cacheable(key: string): boolean {
    return key === 'leapmotor-session' || key === 'leapmore-backend' || key === 'ha-credential' ||
      key.startsWith('state-identity:');
  }
  private static changed(key: string): void {
    if (Vault.cacheable(key)) Vault.running.forEach(vault => { vault.session.delete(key); });
  }

  async beginRuntime(): Promise<void> {
    this.endRuntime();
    Vault.running.add(this);
    try {
      // Cache absence too, so mutual exclusion between direct and paired
      // accounts can still be verified on a locked screen.
      await this.get('leapmotor-session');
      const paired = await this.get('leapmore-backend');
      const connection: SessionKind = paired ? JSON.parse(paired) as SessionKind : {};
      if (connection.kind === 'ha' && !connection.lan) {
        await this.get('ha-credential');
      }
    } catch {
      this.endRuntime();
      throw new Error('请解锁手机后重新开启后台任务');
    }
  }
  endRuntime(): void {
    Vault.running.delete(this);
    this.session.clear();
  }
  constructor(context?: common.Context) { this.context = context; }

  private async withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    if ((key !== 'leapmotor-session' && key !== 'ha-credential' && key !== 'leapmore-backend') || !this.context) return work();
    const file = fileIo.openSync(this.context.filesDir + '/vehicle-session.lock', fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE);
    try {
      await file.lock(true);
      return await work();
    } finally { fileIo.closeSync(file); }
  }

  private match(key: string): asset.AssetMap {
    return new Map<asset.Tag, asset.Value>([[asset.Tag.ALIAS, utf8.encodeInto('leapmore:' + key)]]);
  }
  private async item(key: string): Promise<Uint8Array | null> {
    const query = this.match(key);
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = await asset.query(query);
      return rows[0]?.get(asset.Tag.SECRET) as Uint8Array ?? null;
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) return null;
      throw new Error('安全存储操作失败');
    }
  }
  private async put(key: string, bytes: Uint8Array): Promise<void> {
    const entry = this.match(key);
    entry.set(asset.Tag.SECRET, bytes);
    entry.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED);
    entry.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(entry);
  }
  private async drop(key: string): Promise<void> {
    try { await asset.remove(this.match(key)); }
    catch (error) { if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw new Error('安全存储操作失败'); }
  }
  private async index(key: string): Promise<string[]> {
    const root = await this.item(key);
    return root ? decoder.decodeToString(root).split(':') : [];
  }
  async get(key: string): Promise<string | undefined> {
    return this.withLock(key, async () => {
      if (!Vault.running.has(this) || !Vault.cacheable(key)) return this.read(key);
      if (this.session.has(key) && await screenLock.isScreenLocked()) return this.session.get(key);
      const value = await this.read(key);
      if (Vault.running.has(this)) this.session.set(key, value);
      return value;
    });
  }
  private async read(key: string): Promise<string | undefined> {
    const info = await this.index(key);
    if (!info.length) return undefined;
    const data = new Uint8Array(Number(info[2]));
    let offset = 0;
    for (let index = 0; index < Number(info[1]); index++) {
      const part = await this.item(key + ':' + info[0] + ':' + index);
      if (part === null) throw new Error('安全存储不完整');
      data.set(part, offset);
      offset += part.length;
    }
    return decoder.decodeToString(data);
  }
  async set(key: string, value: string): Promise<void> {
    return this.withLock(key, () => this.write(key, value));
  }
  private async write(key: string, value: string): Promise<void> {
    const current = await this.index(key);
    const generation = current[0] === 'a' ? 'b' : 'a';
    const data = utf8.encodeInto(value);
    const count = Math.ceil(data.length / 768);
    if (count > 200) throw new Error('数据超限');
    for (let i = 0; i < count; i++) await this.put(key + ':' + generation + ':' + i, data.slice(i * 768, (i + 1) * 768));
    await this.put(key, utf8.encodeInto(generation + ':' + count + ':' + data.length));
    Vault.changed(key);
    await this.dropParts(key, current).catch(() => {});
  }
  async remove(key: string): Promise<void> {
    return this.withLock(key, async () => {
      const current = await this.index(key);
      await this.drop(key);
      Vault.changed(key);
      await this.dropParts(key, current);
    });
  }
  async replaceSession(previous: string, next: string, key: string = 'leapmotor-session'): Promise<boolean> {
    return this.withLock(key, async () => {
      if (await this.read(key) !== previous) return false;
      await this.write(key, next);
      return true;
    });
  }
  private async dropParts(key: string, info: string[]): Promise<void> {
    if (!info.length) return;
    for (let i = 0; i < Number(info[1]); i++) await this.drop(key + ':' + info[0] + ':' + i);
  }
}

interface VaultValue { value?: string; }
interface BiometricAvailability { available: boolean; }
const biometricPrefix = 'remote-control-biometric:';
let keyDriver: KeyDriver | undefined;
export function observeVehicleKeys(driver?: KeyDriver): void { keyDriver = driver; }
function webKey(call: PluginCall): string {
  const key = call.getString('key');
  if (!key || key.startsWith('vehicle-key-native-v1')) throw new Error('private');
  return key;
}
function sessionChanged(key: string): void {
  if (key === 'leapmotor-session' || key === 'leapmore-backend') keyDriver?.reconcile().catch(() => {});
}
export class LeapVault extends CapacitorPlugin {
  private vault: Vault;
  private jobs: Promise<void> = Promise.resolve();
  constructor(context: common.Context) {
    super();
    this.vault = new Vault(context);
    this.registerMethod('get', call => this.queue(async () => {
      if (call.getString('key').startsWith(biometricPrefix)) { reject(call, '无法读取安全存储'); return; }
      const value = await this.vault.get(webKey(call));
      const output: VaultValue = { value: value };
      call.resolve(output);
    }, call));
    this.registerMethod('set', call => this.queue(async () => {
      const key = webKey(call);
      await this.vault.set(key, call.getString('value'));
      sessionChanged(key);
      call.resolve();
    }, call));
    this.registerMethod('remove', call => this.queue(async () => {
      const key = webKey(call);
      await this.vault.remove(key);
      sessionChanged(key);
      call.resolve();
    }, call));
    this.registerMethod('pausedKeyStatus', call => this.queue(async () => {
      if (!keyDriver) throw new Error('unavailable');
      call.resolve(await keyDriver.call(true, 'pausedKeyStatus', call.getJsonArgs()));
    }, call));
    this.registerMethod('biometricsAvailable', call => {
      const result: BiometricAvailability = { available: this.biometricTypes().length > 0 };
      call.resolve(result);
    });
    this.registerMethod('getWithBiometrics', call => this.queue(async () => {
      const key = call.getString('key');
      if (!key.startsWith(biometricPrefix)) { reject(call, '无法读取操作密码'); return; }
      const resultCode = await this.authenticate(call.getString('action'));
      if (resultCode === userAuth.UserAuthResultCode.CANCELED) {
        call.rejectMessage('BIOMETRIC_CANCELLED', '已取消验证');
        return;
      }
      if (resultCode !== userAuth.UserAuthResultCode.SUCCESS) { reject(call, '生物识别未通过'); return; }
      const value = await this.vault.get(key);
      const result: VaultValue = { value };
      call.resolve(result);
    }, call));
  }

  private biometricTypes(): userAuth.UserAuthType[] {
    const modes = [userAuth.UserAuthType.FINGERPRINT, userAuth.UserAuthType.FACE];
    return modes.filter(type => {
      try { userAuth.getAvailableStatus(type, userAuth.AuthTrustLevel.ATL3); return true; }
      catch { return false; }
    });
  }

  private authenticate(action: string): Promise<number> {
    const authType = this.biometricTypes();
    if (!authType.length) return Promise.resolve(userAuth.UserAuthResultCode.GENERAL_ERROR);
    return new Promise<number>(resolve => {
      try {
        const params: userAuth.AuthParam = { challenge: cryptoFramework.createRandom().generateRandomSync(16).data,
          authType, authTrustLevel: userAuth.AuthTrustLevel.ATL3 };
        const widget: userAuth.WidgetParam = { title: action ? '验证后' + action : '验证身份以控车', navigationButtonText: '改用操作密码' };
        const instance = userAuth.getUserAuthInstance(params, widget);
        instance.on('result', {
          onResult(result: userAuth.UserAuthResult): void {
            resolve(result.result);
            instance.off('result');
          }
        });
        instance.start();
      } catch { resolve(userAuth.UserAuthResultCode.GENERAL_ERROR); }
    });
  }
  private queue(task: () => Promise<void>, call: PluginCall): void {
    if (!call.getString('key')) { reject(call, '安全存储参数不完整'); return; }
    this.jobs = this.jobs.then(task).catch(() => { reject(call, '系统安全存储操作失败'); });
  }
}

interface Redirect { redirect: string; }
interface AuthValue { url?: string; }
export class LeapAuth extends CapacitorPlugin {
  private listener: socket.TCPSocketServer | null = null;
  private callback: string | undefined;
  private timer: number = -1;
  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) {
    super();
    this.context = context;
    this.registerMethod('begin', call => { this.begin(call); });
    this.registerMethod('take', call => { const output: AuthValue = { url: this.callback }; this.callback = undefined; call.resolve(output); });
    this.registerMethod('open', call => {
      const address = call.getString('url');
      if (!/^https?:\/\//.test(address)) { reject(call, '无效授权地址'); return; }
      this.context.startAbility({ action: 'ohos.want.action.viewData', uri: address, entities: ['entity.system.browsable'] })
        .then(() => call.resolve()).catch(() => reject(call, '无法打开系统浏览器'));
    });
  }
  private async begin(call: PluginCall): Promise<void> {
    const expected = call.getString('state');
    if (!/^[0-9a-f]{64}$/.test(expected)) { reject(call, '无效授权参数'); return; }
    this.stop();
    this.callback = undefined;
    const server = socket.constructTCPSocketServerInstance();
    this.listener = server;
    try {
      await server.listen({ address: '127.0.0.1', port: 0, family: 1 });
      const local = await server.getLocalAddress();
      const redirect = 'http://127.0.0.1:' + local.port + '/leapmore-ha';
      server.on('connect', client => this.listen(client, server, redirect, expected));
      this.timer = setTimeout(() => this.stop(), 600_000);
      const value: Redirect = { redirect: redirect };
      call.resolve(value);
    } catch { this.stop(); reject(call, '无法启动授权回调'); }
  }
  private listen(client: socket.TCPSocketConnection, server: socket.TCPSocketServer, redirect: string, expected: string): void {
    let request = '';
    let done = false;
    const timeout = setTimeout(() => { client.close().catch(() => {}); }, 2500);
    client.on('message', data => {
      if (done) return;
      request += decoder.decodeToString(new Uint8Array(data.message));
      if (request.length > 8192) { done = true; client.close().catch(() => {}); return; }
      const newline = request.indexOf('\n');
      if (newline < 0) return;
      done = true;
      const parts = request.slice(0, newline).trim().split(' ');
      let ok = false;
      if (this.listener === server && parts.length === 3 && parts[0] === 'GET' && parts[1].startsWith('/leapmore-ha?')) {
        try {
          const uri = url.URL.parseURL(redirect + parts[1].substring('/leapmore-ha'.length));
          ok = uri.params.get('state') === expected && (uri.params.has('code') || uri.params.has('error'));
          if (ok) this.callback = uri.href;
        } catch {}
      }
      const html = ok ? '<meta charset=utf-8><title>返回 LeapMore</title><p>授权完成，请返回 LeapMore。</p>' : 'Not found';
      const size = utf8.encodeInto(html).length;
      const packet = 'HTTP/1.1 ' + (ok ? '200 OK' : '404 Not Found') + '\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ' + size + '\r\nConnection: close\r\n\r\n' + html;
      client.send({ data: packet }).catch(() => {}).finally(() => {
        clearTimeout(timeout);
        client.close().catch(() => {});
        if (ok) this.stop();
      });
    });
  }
  private stop(): void {
    if (this.timer !== -1) clearTimeout(this.timer);
    if (this.listener) this.listener.close().catch(() => {});
    this.listener = null;
  }
}

interface NetResult { status: number; data: string; allow?: string; date?: string; }
export class LeapNet extends CapacitorPlugin {
  constructor() {
    super();
    this.registerMethod('request', call => { this.request(call); });
  }
  private async request(call: PluginCall): Promise<void> {
    const address = call.getString('url');
    const input = call.getString('method');
    if (!/^https?:\/\//.test(address) || !['GET', 'POST', 'HEAD'].includes(input)) { reject(call, '无效请求'); return; }
    const binary = call.getBoolean('binary');
    const probe = call.getBoolean('probe');
    let client: http.HttpRequest | undefined = undefined;
    try {
      const timeout = call.getNumber('timeoutMs');
      if (call.getBoolean('noRedirect')) {
        const config: rcp.Configuration = { transfer: {
          autoRedirect: false, timeout: { connectMs: probe ? 6000 : 10000, transferMs: timeout > 0 ? Math.min(timeout, 120000) : 20000 }
        } };
        if (address.endsWith('/api/leapmotor/lan/v1')) config.proxy = 'no-proxy';
        const transport = rcp.createSession({ requestConfiguration: config });
        try {
          const headers = call.getObject('headers') as rcp.RequestHeaders;
          const body = call.getString('body');
          const reply = await transport.fetch(new rcp.Request(address, input as rcp.HttpMethod, headers,
            input === 'POST' && body.length > 0 ? body : undefined));
          if (address.endsWith('/api/leapmotor/lan/v1') && reply.body && reply.body.byteLength > 17 * 1024 * 1024) {
            reject(call, '响应过大');
            return;
          }
          if (input === 'HEAD' && probe && address.endsWith('/api/leapmotor/lan/v1')) {
            const result: NetResult = { status: reply.statusCode, data: '',
              allow: String(reply.headers['allow'] ?? reply.headers['Allow'] ?? ''),
              date: String(reply.headers['date'] ?? reply.headers['Date'] ?? '') };
            call.resolve(result);
            return;
          }
          const result: NetResult = { status: reply.statusCode, data: reply.body ?
            decoder.decodeToString(new Uint8Array(reply.body)) : '' };
          call.resolve(result);
        } finally { transport.close(); }
        return;
      }
      client = http.createHttp();
      const options: http.HttpRequestOptions = {
        method: input === 'POST' ? http.RequestMethod.POST : input === 'HEAD' ? http.RequestMethod.HEAD : http.RequestMethod.GET,
        header: call.getObject('headers'), usingCache: false, connectTimeout: timeout > 0 ? Math.min(timeout, 20000) : probe ? 6000 : 10000,
        readTimeout: timeout > 0 ? Math.min(timeout, 120000) : probe ? 6000 : 20000,
        expectDataType: binary ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING
      };
      // The default 5 MiB limit truncates full 3D vehicle packages.
      if (binary) options.maxLimit = 100 * 1024 * 1024;
      const body = call.getString('body');
      // ArkTS HTTP rejects an explicit empty string for POST. Login sends its parameters in the URL.
      if (input === 'POST' && body.length > 0) options.extraData = body;
      const reply = await client.request(address, options);
      const value = reply.result instanceof ArrayBuffer && binary
        ? new util.Base64Helper().encodeToStringSync(new Uint8Array(reply.result))
        : typeof reply.result === 'string' ? reply.result : '';
      const data: NetResult = { status: reply.responseCode, data: value };
      call.resolve(data);
    } catch (error) {
      const code = (error as BusinessError).code;
      const safeCode = Number.isSafeInteger(code) ? code : 0;
      call.rejectMessage('HARMONY_HTTP_' + safeCode, 'HARMONY_HTTP_' + safeCode);
    } finally { client?.destroy(); }
  }
}

interface WidgetTuning {
  upperScale: number;
  upperRatio: number;
  buttonScale: number;
  fields?: string[];
}
export interface VehicleSummary {
  upperScale?: number;
  layouts?: Record<string, WidgetTuning>;
  vehicle?: string; mapImage?: string; mapSource?: string;
  vehicleName?: string; vehicleArt?: string; reportTime?: string; tireBars?: string[]; tireAlert?: boolean;
  electricRange?: string; fuelRange?: string;
  range?: string; rangeLabel?: string; soc?: string; fuel?: string; charging?: string; chargeStatus?: string;
  colorScheme?: string; climateOn?: boolean; trunkOpen?: boolean; sentry?: boolean;
  state?: string; power?: string; locked?: string; inside?: string; odometer?: string;
  lockAction?: string; simulated?: boolean; canLocate?: boolean; canLock?: boolean; canControl?: boolean; canTrunk?: boolean; canFind?: boolean;
  directTarget?: string; directActions?: Record<string, string>; directFeedback?: string;
}
interface WidgetState {
  extensionPresent: boolean; shared: boolean; configurationKnown: boolean; configured: boolean;
  read: boolean; updatedAt: number; issue: string; rangeMissing: boolean;
}
interface LargeForm { active: boolean; }
interface PreviewResult { image: string; width: number; height: number; actual: boolean; }
type PreviewSnapshot = (data: WidgetValues, width: number, height: number) => Promise<image.PixelMap>;
interface WidgetAction { action?: string; invitation?: string; slot?: string; receivedAt?: number; }
let pendingWidget: WidgetAction | undefined;

// The system can launch an exported ability. Accept only a route hint, never
// a vehicle, a preset, a PIN or an instruction to perform a command.
export function acceptWidgetAction(action?: string, uri?: string, slot?: string): void {
  const receivedAt = Date.now();
  if (uri) {
    if (uri.length > 4096 || !uri.startsWith('com.leapmore.app://pair#')) return;
    pendingWidget = { invitation: uri, receivedAt: receivedAt };
  } else if (slot && /^[a-z0-9-]{1,32}$/.test(slot)) {
    pendingWidget = { slot: slot, receivedAt: receivedAt };
  } else if (action && ['open', 'location', 'lock', 'climate', 'trunk', 'find'].includes(action)) {
    pendingWidget = { action: action, receivedAt: receivedAt };
  }
}
export function widgetPrefs(context: common.Context): preferences.Preferences {
  return preferences.getPreferencesSync(context, { name: 'leapmore_widget' });
}
export function widgetSummary(prefs: preferences.Preferences): VehicleSummary {
  const at = prefs.getSync('updated', 0) as number;
  const key = at > 0 && at === prefs.getSync('direct-result-at', 0) ? 'direct-result' : 'summary';
  let value: VehicleSummary = {};
  try {
    const stored = JSON.parse(prefs.getSync(key, '{}') as string) as VehicleSummary;
    if (stored && typeof stored.vehicleName === 'string' && stored.vehicleName.trim()) value = stored;
  } catch {} // Incomplete writes must not prevent the launcher from adding a form.
  // A pending direct-action result and the last report share the same presentation.
  value.colorScheme = prefs.getSync('color-scheme', value.colorScheme ?? 'system') as string;
  value.upperScale = prefs.getSync('upper-scale', value.upperScale ?? 1) as number;
  try {
    value.layouts = JSON.parse(prefs.getSync('layouts', '{}') as string) as Record<string, WidgetTuning>;
  } catch { value.layouts = undefined; }
  return value;
}
interface CardBinding { snapshot: string; formImages?: Record<string, number>; }

function cardBinding(values: WidgetValues, images?: Record<string, number>): formBindingData.FormBindingData {
  const binding: CardBinding = { snapshot: JSON.stringify(values) };
  if (images) binding.formImages = images;
  return formBindingData.createFormBindingData(binding);
}

export function widgetData(prefs: preferences.Preferences, dimension: number,
  fontScale: number = 1): formBindingData.FormBindingData {
  const value = widgetSummary(prefs);
  const updated = prefs.getSync('updated', 0) as number;
  return cardBinding(widgetValues(value, dimension, updated, fontScale));
}

// The card host receives only a small, pre-rendered JPEG. Don't put image
// bytes, coordinates or tile credentials into the shared vehicle summary.
function mapFile(name: string): boolean {
  return /^leap-map-[a-f0-9-]{36}\.jpg$/.test(name);
}
function saveMap(context: common.Context, prefs: preferences.Preferences, value?: VehicleSummary): void {
  const oldName = prefs.getSync('map-cache', '') as string;
  let name = '';
  if (value?.vehicle && value.canLocate && !value.simulated && value.mapImage && value.mapImage.length <= 180000) {
    const key = 'leap-map-' + util.generateRandomUUID(true).toLowerCase() + '.jpg';
    const path = context.cacheDir + '/' + key;
    try {
      const bytes = new util.Base64Helper().decodeSync(value.mapImage);
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9) {
        const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
        try {
          if (fileIo.writeSync(file.fd, bytes.buffer) !== bytes.byteLength) throw new Error('地图缓存未写完');
          name = key;
        } finally { fileIo.closeSync(file); }
      }
    } catch {
      try { fileIo.unlinkSync(path); } catch {}
    }
  }
  prefs.putSync('map-cache', name);
  if (mapFile(oldName)) {
    try { fileIo.unlinkSync(context.cacheDir + '/' + oldName); } catch {}
  }
}

export async function refreshWidget(context: common.UIAbilityContext | common.FormExtensionContext, prefs: preferences.Preferences, id: string): Promise<void> {
  const dimension = prefs.getSync('widget-' + id, 2) as number;
  const values = widgetValues(widgetSummary(prefs), dimension, prefs.getSync('updated', 0) as number,
    context.config.fontSizeScale ?? 1);
  let images: Record<string, number> | undefined;
  let file: fileIo.File | undefined;
  const name = prefs.getSync('map-cache', '') as string;
  if (dimension === 4 && values.canLocate && !values.simulated && mapFile(name)) {
    try {
      file = fileIo.openSync(context.cacheDir + '/' + name, fileIo.OpenMode.READ_ONLY);
      images = {};
      images[name] = file.fd;
      values.mapImage = 'memory://' + name;
    } catch {} // Evicted caches fall back to the normal two-column readings.
  }
  try {
    await formProvider.updateForm(id, cardBinding(values, images));
  } finally { if (file) fileIo.closeSync(file); }
}

function widgetValues(value: VehicleSummary, dimension: number, updated: number, fontScale: number): WidgetValues {
  const age = Date.now() - updated;
  const stale = !value.vehicleName || !updated || !Number.isFinite(age) || age < 0 || age > 900_000;
  // Older and partial snapshots must keep the combined range intact.
  const distance = /^\d+(?:[.,]\d+)? km$/;
  const splitRange = distance.test(value.electricRange ?? '') && distance.test(value.fuelRange ?? '');
  const tuning = value.layouts?.[dimension === 2 ? 'small' : dimension === 4 ? 'large' : 'medium'];
  const requested = tuning && Array.isArray(tuning.fields) ? tuning.fields :
    (dimension === 4 ? ['tires', 'doors', 'temperature', 'mileage'] : []);
  const fields: string[] = [];
  for (const key of requested) {
    if (fields.includes(key)) continue;
    if (key === 'doors' || key === 'temperature' || (key === 'mileage' && !!value.odometer) ||
        (key === 'tires' && (!!value.tireBars?.length || value.tireAlert === true))) fields.push(key);
  }
  return {
    fields: fields,
    upperScale: tuning?.upperScale ?? value.upperScale ?? 1,
    upperRatio: tuning?.upperRatio ?? 0,
    buttonScale: tuning?.buttonScale ?? 1,
    dimension: dimension,
    fontScale: fontScale > 0 ? fontScale : 1,
    stale: stale,
    sentry: !stale && value.sentry === true,
    simulated: value.simulated === true,
    canLocate: value.canLocate === true,
    mapImage: dimension === 4 && value.canLocate && !value.simulated && value.mapImage && value.mapImage.length <= 180000
      ? 'data:image/jpeg;base64,' + value.mapImage : '',
    vehicleName: value.vehicleName ?? '',
    vehicleArt: value.vehicleArt === 'c10' || value.vehicleArt === 'b10' ? value.vehicleArt : '',
    reportTime: value.reportTime ?? '',
    tireBars: value.tireBars ?? [],
    tireAlert: value.tireAlert === true,
    range: value.range ?? '— km',
    electricRange: splitRange ? value.electricRange ?? '' : '',
    fuelRange: splitRange ? value.fuelRange ?? '' : '',
    rangeLabel: value.rangeLabel ?? '续航',
    colorScheme: value.colorScheme ?? 'system',
    climateOn: value.climateOn === true,
    trunkOpen: value.trunkOpen === true,
    soc: value.soc ?? '—',
    fuel: value.fuel ?? '',
    charging: value.charging ?? '状态未知',
    chargeStatus: value.chargeStatus ?? '',
    state: !updated ? '待同步' : stale ? '缓存车况' : value.directFeedback ?? value.state ?? '状态未知',
    power: value.power ?? '',
    locked: value.locked ?? '—',
    inside: value.inside ?? '—',
    odometer: value.odometer ?? '',
    lockAction: value.lockAction ?? '解锁',
    canLock: !stale && value.canLock === true,
    canControl: !stale && value.canControl === true,
    canTrunk: !stale && (value.canTrunk ?? value.canControl) === true,
    canFind: !stale && (value.canFind ?? value.canControl) === true,
    directTarget: stale ? '' : value.directTarget ?? '',
    directFeedback: stale ? '' : value.directFeedback ?? '',
    directLock: value.directActions?.['lock'] ?? '',
    directClimate: value.directActions?.['climate'] ?? '',
    directTrunk: value.directActions?.['trunk'] ?? '',
    directFind: value.directActions?.['find'] ?? '',
  };
}

// Builds through 0.2.4 stored the resolved palette in the vehicle report.
function withoutLegacyTheme(report: string): string {
  try {
    const value = JSON.parse(report) as VehicleSummary;
    value.colorScheme = undefined;
    return JSON.stringify(value);
  } catch { return ''; }
}

export class LeapWidget extends CapacitorPlugin {
  private context: common.UIAbilityContext;
  private snapshot: PreviewSnapshot;
  private visibility: Promise<void> = Promise.resolve();
  private updates: Promise<void> = Promise.resolve();

  // The launcher can add, remove or resize a form in a different process.
  // Use the current inventory when available and the local list on IPC errors.
  private async installed(prefs: preferences.Preferences): Promise<Map<string, number>> {
    const result: Map<string, number> = new Map();
    try {
      const forms = await formProvider.getPublishedRunningFormInfos();
      for (const form of forms) {
        if (form.formName === 'LeapMoreVehicle' && form.formId) result.set(form.formId, form.dimension);
      }
    } catch {
      for (const key of Object.keys(prefs.getAllSync())) {
        if (key.startsWith('widget-')) result.set(key.substring(7), prefs.getSync(key, 2) as number);
      }
    }
    return result;
  }
  private async publishQuick(call: PluginCall): Promise<void> {
    try {
      const selected = call.getString('slots').split(',').filter(id => id.length > 0);
      const shortcuts = await shortcutManager.getAllShortcutInfoForSelf();
      for (const shortcut of shortcuts) {
        if (!shortcut.id.startsWith('leap-')) continue;
        const id = shortcut.id.substring(5);
        const show = selected.length ? selected.includes(id) : ['prepare', 'climate-on', 'lock-only', 'find'].includes(id);
        if (shortcut.visible !== show) await shortcutManager.setShortcutVisibleForSelf(shortcut.id, show);
      }
      call.resolve();
    } catch { reject(call, '无法更新系统快捷方式'); }
  }
  constructor(context: common.UIAbilityContext, snapshot: PreviewSnapshot) {
    super();
    this.context = context;
    this.snapshot = snapshot;
    this.registerMethod('publishQuick', call => {
      this.visibility = this.visibility.then(() => this.publishQuick(call));
    });
    this.registerMethod('hasLargeWidget', async call => {
      const prefs = widgetPrefs(this.context);
      const forms = await this.installed(prefs);
      const result: LargeForm = { active: Array.from(forms.values()).includes(4) };
      call.resolve(result);
    });
    this.registerMethod('widgetStatus', async call => {
      const prefs = widgetPrefs(this.context);
      const forms = await this.installed(prefs);
      const at = prefs.getSync('updated', 0) as number;
      const summary = widgetSummary(prefs);
      const result: WidgetState = {
        extensionPresent: true, shared: true, configurationKnown: true,
        configured: forms.size > 0,
        read: false, updatedAt: at, issue: at === 0 ? 'empty' : !summary.vehicleName ? 'unreadable' :
          prefs.getSync('refresh-pending', false) ? 'partial' : '',
        rangeMissing: !summary.range || summary.range === '— km',
      };
      call.resolve(result);
    });
    this.registerMethod('preview', call => { this.preview(call); });
    this.registerMethod('update', call => { this.updates = this.updates.then(() => this.store(call, false)); });
    this.registerMethod('clear', call => { this.updates = this.updates.then(() => this.store(call, true)); });
    this.registerMethod('take', call => {
      const age = Date.now() - (pendingWidget?.receivedAt ?? 0);
      const result: WidgetAction = pendingWidget && age >= 0 && age < 300000 ? pendingWidget : {};
      pendingWidget = undefined;
      call.resolve(result);
    });
  }
  private async preview(call: PluginCall): Promise<void> {
    let pixels: image.PixelMap | undefined;
    let packer: image.ImagePacker | undefined;
    try {
      const size = call.getString('size');
      const family = size === 'small' ? 2 : size === 'medium' ? 3 : size === 'large' ? 4 : 0;
      if (!family) throw new Error();
      const custom = call.getBoolean('custom');
      let width = call.getNumber('width'), height = call.getNumber('height');
      let actual = false;
      if (!custom) {
        // API 20 reports launcher dimensions in vp. Ignore its x/y coordinates.
        const forms = await formProvider.getPublishedRunningFormInfos().catch((): formInfo.RunningFormInfo[] => []);
        for (const form of forms) {
          if (form.formName !== 'LeapMoreVehicle' || form.dimension !== family) continue;
          const rect = await formProvider.getFormRect(form.formId).catch(() => undefined);
          if (rect && rect.width >= 60 && rect.height >= 60 && rect.width <= 640 && rect.height <= 640) {
            width = rect.width;
            height = rect.height;
            actual = true;
            break;
          }
        }
      }
      if (!(width >= 60 && width <= 640 && height >= 60 && height <= 640)) throw new Error();
      const config = this.context.config;
      const font = custom ? call.getNumber('fontScale') : config.fontSizeScale ?? 1;
      const summary = call.getObject('summary') as VehicleSummary;
      const values = widgetValues(summary, family, Date.now(), font);
      pixels = await this.snapshot(values, width, height);
      packer = image.createImagePacker();
      const bytes = await packer.packToData(pixels, { format: 'image/png', quality: 100 });
      const result: PreviewResult = {
        image: 'data:image/png;base64,' + new util.Base64Helper().encodeToStringSync(new Uint8Array(bytes)),
        width: width, height: height, actual: actual,
      };
      call.resolve(result);
    } catch {
      reject(call, '无法生成小组件预览');
    } finally {
      if (packer) await packer.release().catch(() => {});
      if (pixels) await pixels.release().catch(() => {});
    }
  }

  private async store(call: PluginCall, clear: boolean): Promise<void> {
    try {
      const prefs = widgetPrefs(this.context);
      const forms = await this.installed(prefs);
      for (const key of Object.keys(prefs.getAllSync())) {
        if (key.startsWith('widget-') && !forms.has(key.substring(7))) prefs.deleteSync(key);
      }
      forms.forEach((size, id) => { prefs.putSync('widget-' + id, size); });
      if (clear) {
        saveMap(this.context, prefs);
        prefs.deleteSync('direct-result');
        prefs.deleteSync('direct-result-at');
        prefs.putSync('summary', '{}');
        prefs.putSync('updated', 0);
        prefs.deleteSync('color-scheme');
        prefs.deleteSync('upper-scale');
        prefs.deleteSync('layouts');
      } else {
        const summary = call.getObject('summary') as VehicleSummary;
        const scale = summary.upperScale ?? 1;
        const layouts = summary.layouts ? JSON.stringify(summary.layouts) : '{}';
        saveMap(this.context, prefs, summary);
        summary.mapImage = undefined;
        summary.mapSource = undefined;
        summary.layouts = undefined;
        summary.upperScale = undefined;
        prefs.putSync('color-scheme', summary.colorScheme ?? 'system');
        summary.colorScheme = undefined;
        const report = JSON.stringify(summary);
        // Resizing cannot turn an expired snapshot into a fresh control grant
        // or discard feedback from a direct action made after the last report.
        prefs.putSync('upper-scale', scale);
        prefs.putSync('layouts', layouts);
        const previous = prefs.getSync('summary', '') as string;
        if (report !== previous && report !== withoutLegacyTheme(previous)) {
          prefs.deleteSync('direct-result');
          prefs.deleteSync('direct-result-at');
          prefs.putSync('summary', report);
          prefs.putSync('updated', Date.now());
        }
      }
      await prefs.flush();
      let failed = false;
      for (const id of Array.from(forms.keys())) {
        try { await refreshWidget(this.context, prefs, id); } catch { failed = true; }
      }
      prefs.putSync('refresh-pending', failed);
      await prefs.flush();
      if (failed) throw new Error('部分卡片刷新失败');
      call.resolve();
    } catch { reject(call, '桌面卡片更新失败'); }
  }
}
