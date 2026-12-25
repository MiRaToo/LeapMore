import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const origin = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';

function installBridge(platform) {
  if (platform === 'ios') window.webkit = { messageHandlers: { bridge: {} } };
  else if (platform === 'android') window.androidBridge = {};
  else window.CapacitorCustomPlatform = { name: platform };
  localStorage.setItem('leapmore.mode', JSON.stringify('demo'));
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify('demo-c10'));
  let pending = { action: 'find' };
  window.widgetPress = request => { pending = request; };
  const plugins = {
    App: ['getLaunchUrl', 'getInfo', 'addListener'],
    LeapWidget: ['preview', 'hasLargeWidget', 'update', 'clear', 'take', 'takeDemo', 'publishQuick'],
    LeapVault: ['get'],
  };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
      name, methods: methods.map(name => ({ name, rtype: 'promise' })),
    })),
    nativeCallback: () => 'fixture',
    nativePromise: async (plugin, op, options) => {
      if (plugin === 'LeapWidget' && op === 'preview') {
        const { size, columns, width, height } = options;
        window.lastPreview = { size, columns };
        return { width, height, actual: false, image: document.createElement('canvas').toDataURL() };
      }
      if (plugin === 'LeapWidget' && op === 'take') {
        const result = pending;
        pending = {};
        return result;
      }
      if (op === 'takeDemo') {
        const effects = sessionStorage.getItem('widget-test-effects') ?? '[]';
        sessionStorage.removeItem('widget-test-effects');
        return { effects };
      }
      return {};
    },
  };
}

async function confirmTitle(page, title) {
  const expected = 'document.querySelector(".confirm-sheet")?.textContent.includes(' + JSON.stringify(title) + ')';
  for (let i = 0; i < 80; i++) {
    if (await page.run(expected)) return;
    await wait(100);
  }
  assert.fail('未显示确认框 ' + title);
}
async function shown(page, selector) {
  for (let i = 0; i < 80; i++) {
    if (await page.run(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
    await wait(75);
  }
  assert.fail('未找到 ' + selector);
}
const cancel = page => page.run('[...document.querySelectorAll(".confirm-sheet button")].find(b => b.textContent === "取消").click()');

for (const platform of ['ios', 'openharmony', 'android']) {
  const page = await browser('about:blank', 390, 844);
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installBridge + ')(' + JSON.stringify(platform) + ')' });
    await page.navigate(origin);
    if (platform === 'android') {
      await page.navigate(new URL('#/widgets', origin).href);
      await shown(page, '.widget-columns button:last-child');
      await shown(page, '.widget-page a[href$="/widgets/guide"]');
      await page.click('.widget-columns button:last-child');
      for (const [index, size] of [[2, 'medium'], [3, 'large'], [1, 'small']]) {
        await page.click('.widget-picker button:nth-child(' + index + ')');
        const columns = size === 'small' ? 2 : 5;
        for (let i = 0; i < 50 && !await page.run(
          'window.lastPreview?.size === ' + JSON.stringify(size) + ' && window.lastPreview.columns === ' + columns
        ); i++) await wait(60);
        assert.deepEqual(await page.run('window.lastPreview'), { size, columns });
        assert.equal(await page.run('!!document.querySelector(".widget-pin")'), false);
        assert.equal(await page.run('!!document.querySelector(".widget-vehicle svg")'), false);
      }
      await page.run('location.hash = "/mine"');
      const fromMine = '.mine-page a[href$="/widgets?from=mine"]';
      const fromWidgets = '.widget-page a[href*="/quick-controls?from=widgets"]';
      await shown(page, fromMine);
      await page.click(fromMine);
      await shown(page, fromWidgets);
      assert.deepEqual(await page.run('[...document.querySelectorAll(".widget-page [role=switch]")].map(el => el.getAttribute("aria-label"))'),
        ['小组件免密码控车', '快捷方式免密码控车']);
      await page.click(fromWidgets);
      await shown(page, '.settings-detail button.list-row');
      assert.equal(await page.run('document.querySelectorAll(".settings-detail button.list-row").length'), 12);
      await page.click('.settings-detail button.list-row');
      await shown(page, 'dialog[open] [aria-label="关闭"]');
      await page.click('dialog[open] [aria-label="关闭"]');
      await shown(page, 'body:not(:has(dialog[open])) .settings-back [data-page-back]');
      await page.click('.settings-back [data-page-back]');
      await shown(page, fromWidgets);
      assert.equal(await page.run('location.hash'), '#/widgets?from=mine');
      await page.click('.settings-back [data-page-back]');
      await shown(page, fromMine);
      assert.equal(await page.run('location.hash'), '#/mine');
      await page.run(`localStorage.removeItem('leapmore.native-demo-controls');
        sessionStorage.setItem('widget-test-effects', JSON.stringify([{vehicleId:'demo-c10', action:'climate-heat'}]))`);
      await page.navigate(new URL('?widget-control=climate&vehicle=demo:demo-c10', origin).href);
      await confirmTitle(page, '关闭空调');
      await page.reload();
      await confirmTitle(page, '关闭空调');
    } else {
      await confirmTitle(page, '鸣笛寻车');
      await cancel(page);
      await page.run('window.widgetPress({action:"climate"})');
      await confirmTitle(page, '空调');
      await cancel(page);
      if (platform === 'ios') {
        await page.run('window.widgetPress({action:"climate-heat",target:JSON.stringify(["demo","demo-c10","DEMO••8821"])})');
        await confirmTitle(page, '极速升温');
      }
    }
    console.log(platform + ' 桌面控车确认通过');
  } finally { await page.close(); }
}
