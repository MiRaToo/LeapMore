// Run on the two local synthetic integrations after unlocking their fixture vehicle.
// Keep only command kinds and per-attempt ids. Do not log auth or control bodies.
import assert from 'node:assert/strict';
import { wait } from './cdp.mjs';
import { checkBackendSession, homeReady, input, pressButton, shows, until } from './backend-integration.mjs';

export async function checkSharedControls(phone, provider, pin, traffic, packaged = false) {
  const run = phone.run;
  const press = text => pressButton(phone, text);
  const route = async (path, ready) => {
    await run('location.hash=' + JSON.stringify(path));
    await shows(phone, ready);
  };
  const tap = async selector => {
    await until(phone, `!!document.querySelector(${JSON.stringify(selector + ':enabled')})`, selector);
    await phone.click(selector);
  };
  const byName = text => tap('[aria-label="' + text + '"]');
  const submits = () => traffic.filter(row => row.kind !== 'status');
  const kinds = () => submits().map(row => row.kind);
  const closed = () => until(phone, '!document.querySelector(".cmd-sheet,.confirm-sheet,.command-auth-sheet")', 'close command sheet');
  const verify = async (expected, success = '车端已确认') => {
    const prior = kinds();
    const field = 'dialog[open] [aria-label="零跑操作密码"]';
    const form = 'dialog[open] .confirm-btns .accent:enabled';
    await until(phone, '!!document.querySelector(' + JSON.stringify(field + ',' + form) + ')', 'password or saved confirmation');
    if (await run('!!document.querySelector(' + JSON.stringify(field) + ')')) await input(phone, field, pin);
    assert.deepEqual(kinds(), prior, 'no submit before confirmation');
    await press('确认发送');
    try {
      await shows(phone, success);
    } catch (error) {
      const status = await run('document.querySelector(".cmd-status")?.innerText');
      throw new Error(expected.join("+") + ": " + (status || "missing command status"), { cause: error });
    }
    await closed();
    assert.deepEqual(kinds(), [...prior, ...expected], 'one submit per requested command');
    const ids = submits().map(item => item.id);
    assert.ok(ids.every(id => typeof id === 'string' && id.length > 0));
    assert.equal(new Set(ids).size, ids.length, 'a fresh request id for each operation');
    console.log('PASS', provider, expected.join('+'), success);
  };

  assert.deepEqual(kinds(), ['lock']);
  await byName('鸣笛寻车');
  await press('取消');
  await closed();
  assert.deepEqual(kinds(), ['lock']);
  for (const [label, kind] of [['车窗','window'], ['遮阳帘','shade'], ['打开后备箱','trunk'], ['鸣笛寻车','find'], ['空调开关','climate']]) {
    await byName(label);
    if (kind === 'window') {
      await until(phone, '!!document.querySelector(".window-bubble,.confirm-sheet")', 'window opening');
      if (await run('!!document.querySelector(".window-bubble")')) await press('微开');
    }
    await verify([kind]);
  }

  await route('/climate', '风挡除霜');
  await byName('二排左侧座椅加热');
  await byName('方向盘加热');
  await byName('右后视镜加热');
  await press('发送座舱设置');
  await verify(['seat','cabinHeat','cabinHeat']);

  // Temperature plus a cabin action exercises the full climate draft, not just the power switch.
  await byName('提高目标温度');
  await byName('方向盘加热');
  await press('发送座舱设置');
  await verify(['climate','cabinHeat']);

  // The service limits each device to 12 control requests in a rolling minute.
  if (provider === 'server') await wait(61_000);
  const prior = kinds();
  await byName('降低目标温度');
  await press('发送空调设置');
  await shows(phone, '车端已确认');
  await closed();
  assert.deepEqual(kinds(), [...prior, 'climate'], 'saved PIN temperature adjustment sent exactly once');
  await press('风挡除霜');
  await press('发送空调设置');
  await verify(['climate']);
  await route('/control', '管理预设');
  await press('冬日温暖');
  await verify(['prepare']);
  await tap('.schedule-entry button');
  await shows(phone, '暂无预约备车');
  await press('添加预约');
  await press('保存预约');
  await verify(['prepareSchedule'], '预约备车已更新');
  await tap('.prep-plan-details');
  await press('删除预约');
  await verify(['prepareSchedule'], '预约备车已更新');
  await shows(phone, '暂无预约备车');
  await tap('.prep-schedules [aria-label="关闭"]');

  await route('/charging', '电池预热预约');
  await byName('启用预约充电');
  await verify(['charge'], '云端充电计划已更新');
  await byName('启用电池预热预约');
  await press('保存并开启预热预约');
  await verify(['preheat'], '云端预热预约已更新');
  await byName('充电上限');
  await until(phone, 'document.querySelector(".uc-dial")?.getAttribute("aria-valuenow") === "90"', 'initial charge limit');
  await run('document.querySelector(".uc-dial").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
  await press('应用上限');
  await verify(['charge'], '云端充电计划已更新');
  await until(phone, 'document.querySelector("button[aria-label=充电上限]")?.innerText.includes("85%")', 'charge limit readback');
  await byName('健康充电');
  await verify(['charge'], '健康充电已开启');
  await until(phone, 'document.querySelector("button[aria-label=充电上限]")?.disabled === true', 'healthy charging protects limit');
  await run('location.hash="/home"');
  await homeReady(phone);
  await checkBackendSession(phone, packaged);
  const ids = new Set(submits().map(row => row.id));
  assert.equal(ids.size, 20);
  assert.ok(traffic.some(row => row.kind === 'status'));
  assert.ok(traffic.every(row => ids.has(row.id)), 'each receipt lookup must refer to a submitted request');
  console.log('PASS', provider, 'shared control confirmations and command counts', submits().length);
  return submits().length;
}
