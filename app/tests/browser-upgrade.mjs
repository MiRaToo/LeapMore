// Exercise in-place browser storage upgrades using the two historical release snapshots.
// Export only their web sources to a disposable directory. No tags, worktrees or user data are changed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer as createVite } from 'vite';

const current = resolve(import.meta.dirname, '..');
const root = resolve(current, '..');
const snapshots = [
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
