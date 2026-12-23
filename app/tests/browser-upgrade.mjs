// Exercise in-place browser storage upgrades using historical release snapshots.
// Export only their web sources to a disposable directory. No tags, worktrees or user data are changed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { browser } from './cdp.mjs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer as createVite } from 'vite';

const current = resolve(import.meta.dirname, '..');
const root = resolve(current, '..');
const snapshots = [
  ['v020', '0.2.0', 'c950ee268d8f2fcbb73fb353be84dc1629a13d8b'],
  ['v019', '0.1.9',  '12a55928cef0af6c774ab1bddb256c8f8b276291'],
  ['v010', '0.1.10', '016cbcd7d0c468d1691995d28f946ec3e2381e60'],
];
const cdp = new URL(process.env.LEAPMORE_CDP_ORIGIN ?? 'http://127.0.0.1:9337');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(cdp.hostname), 'Use a dedicated local Chromium profile');
// Vite resolves symlinks before applying fs.allow. Keep the snapshot root and
// allow-list canonical even when macOS gives /var instead of /private/var.
const directory = await mkdtemp(join(await realpath(tmpdir()), 'leapmore-upgrade-'));
const apps = [];
const server = createServer((request, response) => {
  const app = apps.find(item => request.url.startsWith(item.base));
  if (app) app.vite.middlewares(request, response);
  else response.writeHead(404).end();
});

async function mount(name, app) {
  const base = name ? '/' + name + '/' : '/';
  const vite = await createVite({
    root: app, base, cacheDir: join(directory, 'cache-' + (name || 'current')),
    optimizeDeps: { entries: ['index.html'] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null,
      fs: { allow: [app, join(current, 'node_modules'), join(root, 'LICENSE'), directory] } },
  });
  apps.push({ base, vite });
}

try {
  for (const [name, version, commit] of snapshots) {
    const folder = join(directory, name), source = join(folder, 'app'), archive = join(directory, name + '.tar');
    await mkdir(folder);
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: root });
    execFileSync('git', ['archive', '--format=tar', '--output=' + archive, commit, '--',
      'LICENSE', 'app/src', 'app/public', 'app/index.html', 'app/vite.config.ts', 'app/package.json', 'app/tsconfig.json'], { cwd: root });
    execFileSync('tar', ['-xf', archive, '-C', folder]);
    assert.equal(JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).version, version);
    await symlink(join(current, 'node_modules'), join(source, 'node_modules'), 'dir');
    await mount(name, source);
  }
  await mount('', current);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/';
  // Write a genuine 0.2.0 received copy, then open the same IndexedDB with
  // the current code. Never use production credentials or a vehicle endpoint.
  const tab = await browser('about:blank',375,812,cdp.origin);
  try {
    await tab.send('Network.enable');
    await tab.send('Network.setBlockedURLs', {urls:['https://*','http://*.leapmotor.com/*','http://*.leapmotor.cn/*']});
    await tab.navigate(origin + 'v020/#/login');
    await tab.run(`(async () => {
      const {prepareTransfer,acceptTransfer} = await import('/v020/src/data/historyTransfer.ts');
      const {copyHistory} = await import('/v020/src/data/historyCopy.ts');
      const owner = {vin:'TEST0000000000020',scope:'old-owner',location:true};
      const point = {at:2000,lat:33,lon:121,coordinate:'wgs84'};
      const rows = copyHistory({
        trips:[{id:'trip',startedAt:1000,endedAt:90000,distanceKm:4,route:[point],speeds:[]}],
        charges:[{id:'charge',startedAt:100000,endedAt:600000,kwh:6,powers:[],position:{...point,at:110000}}],
      },true,{get:()=>23.45,rate:{get:()=>0}});
      const signal = new AbortController().signal;
      const code = await prepareTransfer(owner,rows,signal);
      await acceptTransfer({...owner,scope:'paired'},code,signal);
    })()`);
    await tab.navigate(origin + '#/login');
    const result = await tab.run(`(async () => {
      const {loadVehicleHistory} = await import('/src/data/vinHistory.ts');
      const {readDataset} = await import('/src/data/localDatabase.ts');
      const vin = 'TEST0000000000020';
      const load = (location) => loadVehicleHistory(vin,{owner:'third'},location,
        {capacityKwh:60,acEfficiency:90,dcEfficiency:90},new AbortController().signal);
      const limited = await load(false);
      const full = await load(true);
      const id = full.charges[0].id;
      const preserved = await readDataset('copied-history:' + JSON.stringify(['paired',vin]));
      return [limited.trips[0].route.length,!!limited.charges[0].position,full.trips.length,full.charges.length,
        full.trips[0].route[0].lat,full.charges[0].position.lon,full.fees.get(id),full.rates.get(id),preserved.trips.length];
    })()`);
    assert.deepEqual(result,[0,false,1,1,33,121,23.45,0,1]);
    console.log('PASS 0.2.0 Build 37 → VIN history with old copy intact, location grants, fee and zero rate');
  } finally { await tab.close(); }
  for (const flags of [['--skip-010'], []]) {
    const run = spawn(process.execPath, ['tests/browser-local-session.mjs', '--cloud-upgrade-019-only', ...flags], {
      cwd: current, stdio: 'inherit', env: { ...process.env, LEAPMORE_DEMO_ORIGIN: origin },
    });
    const [code] = await once(run, 'exit');
    if (code !== 0) { process.exitCode = code ?? 1; break; }
  }
} finally {
  server.close();
  server.closeAllConnections();
  await Promise.all(apps.map(({ vite }) => vite.close()));
  await rm(directory, { force: true, recursive: true });
}
