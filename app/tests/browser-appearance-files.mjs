// Run on a disposable CDP profile. A complete test-only vehicle ZIP is optional.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { unzipSync } from 'fflate';
import { browser, wait } from './cdp.mjs';

const origin = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
if (!['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) throw Error('仅允许本机演示环境');
const b = await browser('about:blank', 390, 844);
const fixture = process.env.LEAPMORE_MODEL_FIXTURE;
const shot = async name => {
  await wait(350);
  if (process.env.LEAPMORE_APPEARANCE_EVIDENCE) {
    const capture = await b.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.LEAPMORE_APPEARANCE_EVIDENCE, name + '.png'), Buffer.from(capture.data, 'base64'));
  }
};
const check = async (expression, label, timeout = 11000) => {
  const end = Date.now() + timeout;
  do {
    if (await b.run(expression)) return;
    await wait(110);
  } while (Date.now() < end);
  throw Error(label + '\n' + (await b.run('document.body.innerText')).slice(0, 570));
};
const match = text => check('document.body.innerText.includes(' + JSON.stringify(text) + ')', text);
const click = async (text, selector = 'button,a') => {
  const find = '[...document.querySelectorAll(' + JSON.stringify(selector) +
    ')].find(e=>e.getClientRects().length&&!e.disabled&&e.textContent.trim()===' + JSON.stringify(text) + ')';
  await check('!!' + find, text);
  await b.run(find + '.click()');
  await wait(200);
};
const route = async path => { await b.run('location.hash=' + JSON.stringify(path)); await wait(230); };
async function load(label, file) {
  const selector = 'input[aria-label="' + label + '"]:enabled';
  await check('!!document.querySelector(' + JSON.stringify(selector) + ')', label);
  const { root } = await b.send('DOM.getDocument');
  const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await b.send('DOM.setFileInputFiles', { nodeId, files: [resolve(file)] });
}
async function car(name) {
  await route('/vehicles');
  await click(name, '.vcard .name');
  await click('进入车辆');
  await route('/appearance');
  await match('显示模式');
}
const photo = 'document.querySelector(".vehicle-scene .static3d")?.src.startsWith("data:image/")';
const ready = () => check('!!document.querySelector(".vehicle-scene [data-model-status=full] canvas.imported-model")', '本机车模未渲染', 25000);
try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(origin).origin, storageTypes: 'local_storage,indexeddb' });
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const nativeClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.startsWith('leapmore-model-')) return nativeClick.apply(this, arguments);
      window.modelName = this.download;
      window.saved = fetch(this.href).then(r => r.arrayBuffer());
    };
  })()` });
  await b.navigate(origin);
  await b.send('Page.bringToFront');
  await check('/欢迎回来|使用演示账号|欢迎使用 LeapMore/.test(document.body.innerText)', '演示登录');
  if ((await b.run('document.body.innerText')).includes('欢迎使用 LeapMore')) await click('我知道了');
  await route('/login');
  await click('使用演示账号');
  await click('进入车辆');
  await car('家里的 B10');
  await click('2D 车图');
  await load('导入 2D 图片', 'src/features/appearance/c10-demo.png');
  await match('已设为本车图片');
  await check(photo, '导入的照片未显示');
  await shot('import-photo');
  await click('自动获取', '[aria-label="2D 图片来源"] button');
  await check('!(' + photo + ')', '切回原图');
  await click('本机图片');
  await check(photo, '重新选择本机图片');
  await b.reload();
  await check(photo, '刷新后本机图片仍可用');
  await load('导入 2D 图片', 'README.md');
  await match('请选择 JPG');
  assert.equal(await b.run(photo), true);
  await car('我的 C10');
  assert.equal(await b.run('!!document.querySelector("[aria-label=删除导入的图片]")'), false);
  await car('家里的 B10');
  await check(photo, '按车辆隔离本机照片');
  await b.click('[aria-label="删除导入的图片"]');
  await click('删除', 'dialog[open] button');
  await match('已删除导入文件');
  await check('!(' + photo + ')', '移除用户照片');
  console.log('PASS 2D 图片，来源切换、重载、失败回滚、跨车隔离和删除');
  if (fixture) {
    const parts = unzipSync(readFileSync(fixture));
    const manifest = JSON.parse(new TextDecoder().decode(parts['manifest.json']));
    await click('3D 车模');
    await load('导入 3D 车模', fixture);
    await ready();
    await check('document.querySelectorAll(".vehicle-scene .model-orbit").length===1', '手势层重复');
    assert.equal(await b.run('!!window.untrustedMarker || !!document.querySelector(".vehicle-scene iframe")'), false);
    assert.doesNotMatch(await b.run('document.body.innerText'), /车衣/);
    const paints = await b.run('[...document.querySelectorAll(".swatches .swatch[title]")].map(n=>n.title)');
    assert.ok(paints.length > 1);
    assert.equal(await b.run('document.querySelector(".appearance-panel-heading .tiny").innerText.includes('
      + JSON.stringify(manifest.modelParam.carType) + ')'), true);
    await shot('import-car');
    await b.click('summary.scene-heading');
    const contrast = await b.run('getComputedStyle(document.querySelector(".appearance-preview .hud .iconbtn.glass")).color');
    assert.equal(contrast, 'rgb(34, 52, 75)');
    await b.run('void (window.localModelCanvas = document.querySelector("canvas.imported-model"))');
    for (const [label, id] of [['花海', 'spring'], ['沙滩', 'summer'], ['影棚', 'studio'], ['稻田', 'autumn'], ['雪地', 'winter'], ['极光', 'aurora']]) {
      await click(label, '.scene-picker button');
      await check('document.querySelector(".imported-backdrop")?.dataset.scene === ' + JSON.stringify(id), label);
      const url = await b.run('getComputedStyle(document.querySelector(".imported-backdrop")).backgroundImage');
      assert.ok(url.includes('/viewer/hd-' + id + '.webp'));
      assert.equal(await b.run('window.localModelCanvas === document.querySelector("canvas.imported-model")'), true);
      if (id === 'spring' || id === 'aurora') await shot('import-' + id);
    }
    await click('夜间', '.scene-picker button');
    await check('!!document.querySelector(".bg-night .imported-backdrop")', '夜间预览');
    await click('日间', '.scene-picker button');
    await b.click('summary.paint-heading');
    for (const name of paints.includes('星煜紫') ? ['星煜紫', '苍松翠'] : paints.slice(0, 2)) {
      await b.click('.swatches [title="' + name + '"]');
      await check('document.querySelector(".paint-heading span").textContent===' + JSON.stringify(name), name);
      await shot('car-' + paints.indexOf(name));
    }
    const current = await b.run('document.querySelector(".paint-heading span").textContent');
    await b.run('document.querySelector(".model-orbit").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))');
    await shot('import-turn');
    await click('导出车模');
    await match('已导出完整车模包');
    assert.match(await b.run('window.modelName'), /^leapmore-model-\d{8}-\d{6}\.zip$/);
    const saved = await b.run(`(async()=>{
      const data = new Uint8Array(await window.saved), view = new DataView(data.buffer);
      let i = 0;
      const entries = {};
      while (view.getUint32(i,true)===0x04034b50) {
        const n = view.getUint16(i+26,true), start = i+30+n+view.getUint16(i+28,true), size = view.getUint32(i+18,true);
        const name = new TextDecoder().decode(data.subarray(i+30,i+30+n));
        const bytes = data.subarray(start,start+size);
        entries[name] = name==='manifest.json' ? JSON.parse(new TextDecoder().decode(bytes)) :
          [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
        i = start+size;
      }
      return entries;
    })()`);
    assert.deepEqual(saved, { 'manifest.json': manifest,
      'h5.zip': createHash('sha256').update(parts['h5.zip']).digest('hex'),
      'src.zip': createHash('sha256').update(parts['src.zip']).digest('hex') });
    await load('导入 3D 车模', 'README.md');
    await match('请选择完整车模包');
    await ready();
    await b.reload();
    await ready();
    assert.equal(await b.run('document.querySelector(".paint-heading span").textContent'), current);
    await route('/home');
    await ready();
    await shot('import-home');
    await car('我的 C10');
    assert.equal(await b.run('!!document.querySelector("[aria-label=删除导入的车模]")'), false);
    await car('家里的 B10');
    await ready();
    await click('自动获取', '[aria-label="3D 模型来源"] button');
    await check('!document.querySelector("canvas.imported-model")', '切回官方模型');
    await click('已导入车模');
    await ready();
    await b.send('Emulation.setDeviceMetricsOverride', { width:320, height:700, deviceScaleFactor:1, mobile:true });
    await wait(200);
    assert.equal(await b.run('document.querySelector(".vehicle-files").scrollWidth<=document.querySelector(".vehicle-files").clientWidth+1'), true);
    await shot('import-compact');
    await b.click('[aria-label="删除导入的车模"]');
    await click('删除', 'dialog[open] button');
    await match('已删除导入文件');
    assert.equal(await b.run('!!document.querySelector("canvas.imported-model")'), false);
    console.log('PASS 完整包，接收车型 B10，来源车漆', paints.length, '项。渲染、切漆、重载和再次导出的两个内部资源包字节一致。');
  }
  assert.deepEqual(b.errors, []);
} catch (error) {
  await shot('error-appearance');
  console.error(b.errors.slice(0,5));
  throw error;
} finally {
  await b.close();
}
