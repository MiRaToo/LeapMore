// From app/: node scripts/native.mjs ios, then node tests/ios-key-lab/build.mjs <output-directory>
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureCode } from './fixture.mjs';

const app = fileURLToPath(new URL('../../', import.meta.url));
const out = resolve(process.argv[2]);
const bundle = resolve(out, 'BluetoothLab.app');
const xcrun = (...args) => execFileSync('xcrun', ['--sdk', 'iphonesimulator', ...args], { encoding: 'utf8' }).trim();
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const id = 'com.leapmore.lab.bluetooth';
const project = resolve(app, 'ios/App/App');
if (out.startsWith(project)) throw Error('The test host must be outside of the native app.');
mkdirSync(out, { recursive: true });
// Use a fresh directory on each build. Never silently merge old production assets.
mkdirSync(bundle);
cpSync(resolve(project, 'public'), resolve(bundle, 'public'), { recursive: true });
const html = resolve(bundle, 'public/index.html');
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
writeFileSync(html, readFileSync(html, 'utf8').replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">'));

function launch(auto) {
  // Open only the key sheet by default. For a screenshot smoke test an opt-in
  // launch argument also selects the simulated device once.
  let step = 0;
  const timer = setInterval(() => {
    const button = text => [...document.querySelectorAll('button:enabled')].find(el => el.innerText.includes(text));
    const next = step === 0 ? document.querySelector('.control-menu [aria-label="蓝牙钥匙"]') :
      step === 1 ? button('手动选择本车蓝牙') ?? button('连接本车蓝牙') : button('模拟 C10');
    if (next) {
      next.click();
      if (++step === 3 || !auto) clearInterval(timer);
    }
  }, 120);
  setTimeout(() => clearInterval(timer), 12000);
}

for (const mode of ['direct', 'ha', 'backend']) {
  const source = 'if (!crypto.randomUUID) crypto.randomUUID=()=>"00000000-0000-4000-8000-"+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,"0")).join("");\n' +
    fixtureCode(mode !== 'direct', '__LAB_SCENARIO__', 950, mode === 'ha' ? 'ha' : 'server') +
    '\n(' + launch.toString() + ')(__LAB_AUTO__);';
  writeFileSync(resolve(bundle, mode + '.js'), source);
}

const name = basename(bundle, '.app');
const metadata = { CFBundleIdentifier: id, CFBundleName: name, CFBundleDisplayName: '蓝牙测试',
  CFBundleExecutable: name, CFBundlePackageType: 'APPL', CFBundleShortVersionString: '1.0', CFBundleVersion: '1',
  CFBundleSupportedPlatforms: ['iPhoneSimulator'], UIDeviceFamily: [1], MinimumOSVersion: '16.0',
  UIApplicationSceneManifest: { UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [
      { UISceneConfigurationName: 'Bluetooth Lab', UISceneDelegateClassName: name + '.LabScene' }] } },
  LSRequiresIPhoneOS: true, UILaunchScreen: {}, UISupportedInterfaceOrientations: ['UIInterfaceOrientationPortrait'] };
execFileSync('plutil', ['-convert', 'binary1', '-o', resolve(bundle, 'Info.plist'), '-'], { input: JSON.stringify(metadata) });
xcrun('swiftc', '-parse-as-library', '-swift-version', '5', '-sdk', xcrun('--show-sdk-path'),
  '-target', arch+'-apple-ios16.0-simulator', '-module-cache-path', resolve(out, 'ModuleCache'),
  resolve(app, 'tests/ios-key-lab/Simulator.swift'), '-o', resolve(bundle, name));
execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', bundle]);
console.log('Ready for simctl install:', bundle);
