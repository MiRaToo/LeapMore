import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import scenes from './src/data/scenes.json';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const b10 = env.LEAPMORE_LOCAL_3D_DEMO === '1' && env.LEAPMORE_DRIVE_REVIEW === '1'
    ? env.LEAPMORE_B10_MODEL_DIR : undefined;
  if (b10 && !existsSync(resolve(b10, 'B10_2025_full_car.fbx'))) throw new Error('未找到 B10 2025 审核模型');
  const lafa5 = b10 && env.LEAPMORE_LAFA5_MODEL_DIR;
  if (lafa5 && !existsSync(resolve(lafa5, 'Lafa5_2026_full_car.fbx'))) throw new Error('未找到 Lafa5 2026 审核模型');
  const { version, buildNumber } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const sha = process.env.GITHUB_SHA ?? '';
  const commit = env.LEAPMORE_SHOW_BUILD_COMMIT === '1' && /^[0-9a-f]{40}$/i.test(sha) ? sha.slice(0, 7) : '';
  const target = env.VITE_HA_DEV_PROXY_ORIGIN?.replace(/\/+$/, '');
  return {
    base: './',
    define: {
      __LEAPMORE_VERSION__: JSON.stringify(version),
      __LEAPMORE_BUILD__: JSON.stringify(String(buildNumber)),
      __LEAPMORE_COMMIT__: JSON.stringify(commit),
      __LEAPMORE_LOCAL_ASSETS__: JSON.stringify(env.LEAPMORE_LOCAL_CAR_ASSETS === '1'),
      __LEAPMORE_LOCAL_3D__: JSON.stringify(env.LEAPMORE_LOCAL_3D_DEMO === '1'),
      __LEAPMORE_DRIVE_REVIEW__: JSON.stringify(!!b10),
      __LEAPMORE_LOCAL_LAFA5__: JSON.stringify(!!lafa5),
      __LEAPMORE_C10_REVIEW__: JSON.stringify(env.LEAPMORE_LOCAL_3D_DEMO === '1' && env.LEAPMORE_LOCAL_CAR_ASSETS === '1'
        ? env.LEAPMORE_C10_REVIEW_ORIGIN ?? '' : ''),
    },
    plugins: [react(), {
      name: 'leapmore-public-assets',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'leapmore-build.json', source: JSON.stringify({ version, buildNumber }) });
      },
      closeBundle() {
        const files = ['cabin', 'manifest.webmanifest', 'checkin-page.js', 'viewer/isolated.js', 'viewer/view.js', 'viewer/view.html',
          ...scenes.flatMap(id => ['viewer/hd-' + id + '.webp', 'viewer/thumb-' + id + '.webp']),
          ...['leaplink-icon.png', 'leaplink-icon-simple.png', 'leaplink-lockup.png', 'wechat-reward-qr.png'].map(name => 'assets/' + name)];
        if (env.LEAPMORE_LOCAL_CAR_ASSETS === '1') files.push(...['b10', 'c10', 'c10-widget', 'hero-day', 'hero-night'].map(name => 'assets/' + name + '.png'));
        if (env.LEAPMORE_LOCAL_3D_DEMO === '1') files.push('car3d-demo');
        for (const file of files) {
          const from = resolve(import.meta.dirname, 'public', file);
          if (!existsSync(from)) continue;
          cpSync(from, resolve(import.meta.dirname, 'dist', file), { recursive: true, dereference: true,
            filter: source => !/[/\\](\.DS_Store|skybox_night_starry\.jpg)$/.test(source),
          });
        }
        for (const [folder, source] of Object.entries({ B10_2025: b10, Lafa5_2026: lafa5 })) {
          if (!source) continue;
          cpSync(resolve(source), resolve(import.meta.dirname, 'dist/car3d-demo', folder), {
            recursive: true, filter: file => file === resolve(source) || /\/(B10|Lafa5)_[^/]+\.(fbx|csv|jpg|png)$/.test(file),
          });
        }
      },
    }],
    build: { copyPublicDir: false, rollupOptions: { input: {
      index: resolve(import.meta.dirname, 'index.html'),
      callback: resolve(import.meta.dirname, 'ha-callback.html'),
    } } },
    server: target ? { proxy: {
      '^/__ha/(api/states(?:\\?|$)|api/websocket$|api/history/period/|auth/token(?:\\?|$))': {
        target, changeOrigin: true, ws: true, rewrite: path => path.replace(/^\/__ha/, ''),
        configure(proxy) {
          proxy.on('proxyReq', request => {
            request.removeHeader('cookie');
            request.removeHeader('origin');
            request.removeHeader('referer');
          });
        },
      },
    } } : undefined,
  };
});
