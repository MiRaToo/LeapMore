// Local, disposable Chromium profile. Run after the production bundle is built.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createServer } from 'vite';

const profile = await mkdtemp(join(tmpdir(), 'leapmore-browser-'));
const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', [
  '--headless', '--no-first-run', '--disable-background-networking', '--disable-sync',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore' });
let launchError;
chrome.on('error', error => { launchError = error; });
const closed = new Promise(resolve => chrome.once('close', resolve));
let site;
try {
  let port;
  for (let n = 0; n < 200; n++) {
    if (launchError) throw launchError;
    if (chrome.exitCode !== null) throw Error('Chromium exited before opening its debugging port');
    const endpoint = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    if (endpoint.includes('\n')) { port = Number(endpoint.split('\n')[0]); break; }
    await delay(50);
  }
  if (!port) throw Error('Timed out waiting for Chromium');
  // Vite 6 treats port 0 as its default. Allow a free port while the dev server is running.
  site = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', strictPort: false, hmr: false } });
  await site.listen();
  const env = { ...process.env, LEAPMORE_CDP_ORIGIN: 'http://127.0.0.1:' + port,
    LEAPMORE_DEMO_ORIGIN: 'http://127.0.0.1:' + site.httpServer.address().port + '/' };
  for (const test of ['recording-scope', 'track-lifecycle', 'poster-map', 'harmony-login', 'native-model', 'widget-map', 'widget-launch', 'chunks']) {
    const result = await promisify(execFile)(process.execPath, ['tests/browser-' + test + '.mjs'], { env, timeout: 60000 });
    process.stdout.write(result.stdout);
  }
} finally {
  await site?.close();
  if (chrome.pid && chrome.exitCode === null) chrome.kill();
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
