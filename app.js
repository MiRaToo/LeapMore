'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function selectButton(button) {
  const group = button.parentElement;
  const buttons = $$('button[aria-pressed]', group);
  group.style.setProperty('--selected', buttons.indexOf(button));
  for (const sibling of buttons) {
    sibling.setAttribute('aria-pressed', String(sibling === button));
  }
}

const root = document.documentElement;
const canAnimate = () => !reducedMotion.matches && !root.classList.contains('keyboard');
document.addEventListener('keydown', () => root.classList.add('keyboard'), true);
document.addEventListener('pointerdown', () => root.classList.remove('keyboard'), true);

function enter(element, delay = 0) {
  if (!canAnimate() || !element.animate) return;
  element.getAnimations().forEach(animation => animation.cancel());
  element.animate([
    { opacity: .3, transform: 'translateY(8px)' },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 250, delay, fill: 'backwards', easing: 'cubic-bezier(.23, 1, .32, 1)' });
}

// Two sets of fine curves form a continuous ribbon behind the devices.
// Build the paths once. Only the containing groups move during playback.
function drawRibbon() {
  const ns = 'http://www.w3.org/2000/svg';
  const strands = $('.strands');
  for (const side of [1, -1]) {
    const group = document.createElementNS(ns, 'g');
    for (let i = 0; i < 58; i++) {
      const t = i / 57;
      const spread = side * t * t;
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d',
        `M -80 ${598 + spread * 205} C 220 ${795 + spread * 54} 470 ${737 - spread * 196} 750 ${536 + spread * 68} ` +
        `S 1250 ${583 + spread * 275} 1680 ${72 - spread * 350}`);
      path.setAttribute('opacity', .46 - t * .38);
      group.append(path);
    }
    strands.append(group);
  }
}
drawRibbon();

const features = {
  app: [
    {
      art: 'car', title: '车况与远控', summary: '看车况，提前调温',
      screens: {
        vehicle: {
          name: '车况首页',
          text: '首页就能看剩余续航、电量和锁车状态。点车名切换车辆，下面的空调和位置卡片也会跟着切换。',
        },
        controls: {
          name: '车辆控制',
          text: '打开「控制」，查看车门、后备箱、车窗和遮阳帘的状态，或用「一键备车」调用预设。可用操作取决于车型和账号权限。',
        },
        climate: {
          name: '空调座椅',
          text: '出门前调好目标温度，按座位设置加热或通风。点按切换档位，长按直接选档，还能一键降温、升温或除霜。',
        },
        tires: {
          name: '四轮胎压',
          text: '按车轮位置查看四个轮胎的压力。根据车辆铭牌上的冷胎压力设置提醒范围，超出范围的车轮会单独标出。',
        },
        location: {
          name: '停车位置',
          text: '查看车辆上次上报的位置和时间。走到附近后，可以鸣笛寻车，也可以在支持的车型上查看驻车照片。',
        },
        appearance: {
          name: '车辆外观',
          text: '切换 2D 图片和 3D 车模。加载 3D 车模后，拖动旋转、双指缩放，试试不同车漆和影棚、极光等背景。',
        },
      },
    },
    {
      art: 'map', title: '行程与轨迹', summary: '回看路线，导出长图',
      screens: {
        'trip-cards': {
          name: '行程记录',
          text: '在「记录」里按日期回看行程。用卡片对照路线、里程和耗电，切成缩略图或列表，一屏就能看到更多行程。',
        },
        trips: {
          name: '轨迹曲线',
          text: '路线颜色表示车速。拖动下方曲线，地图会定位到对应时刻。还可以切换到电量或电池温度，查看沿途变化。',
        },
        'trip-data': {
          name: '行程数据',
          text: '点开「行程数据」，对照实际里程、起止表显续航和续航达成率，也能查看平均速度、百公里电耗和轨迹点数。',
        },
        'track-export': {
          name: '导出轨迹',
          text: '左滑一条行程，或点详情页右上角的导出按钮。选 CSV 保存定位和车况采样，选 PNG 生成带路线和图表的长图。',
        },
        'track-poster': {
          name: '长图示例',
          text: '这是 LeapMore 导出的演示行程。上方是路线和起终点，下方是同一段路的车速、电量和电池温度。分享前记得检查位置信息。',
        },
      },
    },
    {
      art: 'battery', title: '充电与电费', summary: '查功率，核对实付',
      screens: {
        charging: {
          name: '充电管理',
          text: '充电时查看功率、时长、充入电量和电池最低温度。支持的车型还能设置充电上限、预约充电和电池预热。',
        },
        charges: {
          name: '充电记录',
          text: '在「记录」切到「充电」，先看这段时间充了多少电、花了多少钱。卡片把每次快充或慢充的时长和功率曲线放在一起。',
        },
        'charge-detail': {
          name: '充电曲线',
          text: '点开一次充电，沿时间轴查看功率变化。切换到电量或电池最低温度，就能对照功率下降时的电池状态。',
        },
        'charge-fees': {
          name: '费用明细',
          text: '展开「充电数据与费用」，对照充入电量和估算取电量。这里还列出了充电效率、平均电价和这次的预估电费。',
        },
        'edit-fee': {
          name: '实付电费',
          text: '账单和估算有出入时，点电费旁的铅笔填写本次实付金额。也可以只改这一笔的电价，或恢复自动估算。',
        },
        tariff: {
          name: '分时电价',
          text: '在「记录与数据源」打开「电价设置」。交流慢充可以设置峰谷价格和谷电时段，直流快充可以分时段填写单价。',
        },
      },
    },
    {
      art: 'chart', title: '能耗统计', summary: '看趋势，拆分用电',
      screens: {
        statistics: {
          name: '里程与能耗',
          text: '看本周、本月开了多远，再到「里程与能耗」切换上周或上月，对比每天的里程、耗电和百公里能耗。',
        },
        'energy-map': {
          name: '能耗占比',
          text: '用环形图看上周驱动、空调和其他设备分别用了多少电。下方的「近三月行驶图」按天显示里程，点任意一天查看数值。',
        },
        'choose-stats': {
          name: '添加卡片',
          text: '点「统计」右上角的编辑按钮，从小号、横向和图表卡片中选出常看的指标。长按拖动卡片，把最常看的排在前面。',
        },
      },
    },
    {
      art: 'phone', title: '桌面快捷控制', summary: '桌面看续航，一键备车',
      screens: {
        widgets: {
          name: '大号卡片',
          text: '打开「我的」预览桌面卡片。大号把剩余续航、停车位置、车门状态和车内温度放在一起，底部保留四个快捷操作。',
        },
        'widget-medium': {
          name: '中号卡片',
          text: '两行空间就能摆下续航、电量和解锁、空调、后备箱、寻车四个按钮。Android 桌面支持五列时，还能把卡片横向拉宽。',
        },
        'widget-small': {
          name: '小号卡片',
          text: '小号只占 2 × 2 的位置，保留续航、电量、充电状态和车锁、空调入口。桌面免密码控车默认关闭，按车辆单独授权。',
        },
        shortcuts: {
          name: '快捷方式',
          text: '按操作绑定车辆，让一键备车、开关空调或极速降温直达常用的那辆车。不同系统的快捷入口和可用操作会有差异。',
        },
      },
    },
    {
      art: 'sync', title: '记录与同步', summary: '合并手机和后端的记录',
      screens: {
        'data-sources': {
          name: '选择数据源',
          text: '手机登录时，在「我的 → 记录与数据源」选择手机记录、后端同步、两者同时开启或关闭。完整连接后由后端记录，可在「我的 → 记录同步」查看。',
        },
        'ha-connect': {
          name: '连接 HA',
          text: '已有手机登录时，选「仅同步记录」就能补充同一辆车的历史。想让 HA 同时提供车况和控车，请在登录页选「连接个人后端」，按官网的后端部署教程配对。',
        },
        'records-export': {
          name: '导出记录',
          text: '在「数据管理」里点「导出记录」，按日期范围或一次选取全部记录。导出前可以核对行程和充电次数，保存为脱敏 CSV。',
        },
      },
    },
  ],
  ha: [
    {
      art: 'home', title: '车家自动化', summary: '让车辆状态触发家中设备',
      text: '用车辆位置、车门开闭或充电完成状态作为触发条件，再让 HA 检查时间和家中是否有人，决定要不要开灯、调节空调或播报提醒。',
      metrics: { 车辆位置: '家', 四门状态: '全部关闭', 充电状态: '已完成', 客厅音箱: '播报充电完成' },
      guide: 'geofence',
    },
    {
      art: 'car', title: '车辆仪表盘', summary: '用六张卡片组合常用信息',
      text: '在 HA 仪表盘添加车辆控制、地图、行程、每日能耗、近期能耗和自定义数据卡。可以旋转 3D 车模，或用控制卡操作门窗、空调。部分车型还可查看天窗和车载冰箱状态。',
      metrics: { 纯电续航: '428 km', 车锁: '已锁车', 天窗: '已关闭', 车载冰箱: '4 °C' },
      guide: 'dashboard',
    },
    {
      art: 'map', title: '地图与围栏', summary: '让 HA 知道车是否到家',
      text: '在地图卡上以停车点为中心设置半径，创建家庭区域。车辆进入或离开这个范围时，就能用 HA 的区域触发器启动自动化。',
      metrics: { 区域: '家', 围栏半径: '200 m', 车辆距家: '86 m', 区域状态: '已进入' },
      guide: 'geofence',
    },
    {
      art: 'battery', title: '分时电价', summary: '按尖、峰、平、谷估算电费',
      text: '为交流慢充设置分时电价，支持跨午夜和零元电价。调整后，按电价估算的历史记录也会更新，手动填入的单笔价格仍优先保留。',
      metrics: { 谷时电价: '¥0.30 / kWh', 谷时取电: '20 kWh', 平时取电: '10 kWh × ¥0.60', 估算电费: '¥12.00' },
      guide: 'charging',
    },
    {
      art: 'chart', title: '行程与能耗', summary: '在家中保存车辆历史',
      text: 'HA 根据云端上报持续采样，在本机保存行程轨迹、里程和电量变化。查看每日能耗和近期趋势，也能在 LeapMore 里同步记录。',
      metrics: { 今日行程: '3 段', 今日里程: '54.3 km', 估算耗电: '7.7 kWh', 百公里能耗: '14.2 kWh' },
      guide: 'trips',
    },
  ],
};

const list = $('.feature-list');
const viewer = $('#viewer');
const haRepo = 'https://github.com/MiRaToo/ha-leapmotor-cn';
const symbols = { car: 'remote', map: 'route', battery: 'bolt', chart: 'bars', phone: 'grid', sync: 'swap', home: 'ha' };
function renderFeatures(product) {
  list.replaceChildren(...features[product].map(feature => {
    const button = document.createElement('button');
    button.className = 'feature';
    button.setAttribute('aria-haspopup', 'dialog');
    button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-' + symbols[feature.art] + '"/></svg>' +
      '<strong></strong><span></span><svg class="icon" aria-hidden="true"><use href="#i-out"/></svg>';
    $('strong', button).textContent = feature.title;
    $('span', button).textContent = feature.summary;
    button.addEventListener('click', () => openFeature(feature));
    return button;
  }));
}

const options = $('.screen-options', viewer);
const phoneArea = $('.phone-area', viewer);
const image = $('#viewer-image');
const featureText = $('#feature-text');
const mediaVersion = new URL(document.currentScript.src).search;
let screens = [];
let screenIndex = -1;

// Short recordings of the demo account. Static captures stay available without video.
const clips = $$('.phone-ui video');
function playClip(clip) {
  if (!canAnimate() || navigator.connection?.saveData || !clip.paused || viewer.open) return;
  if (!clip.src) clip.src = clip.dataset.clip + mediaVersion;
  clip.muted = true;
  clip.play().catch(() => clip.classList.remove('playing'));
}
function stopClips() {
  for (const clip of clips) {
    clip.pause();
    clip.classList.remove('playing');
  }
}
for (const clip of clips) {
  clip.addEventListener('playing', () => clip.classList.add('playing'));
  clip.addEventListener('ended', () => clip.classList.remove('playing'));
  clip.closest('.handset').addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') playClip(clip);
  });
}
if ('IntersectionObserver' in window) {
  const clipObserver = new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= .35) clips.forEach(playClip);
    else stopClips();
  }, { threshold: .35 });
  clipObserver.observe($('.phones'));
}
reducedMotion.addEventListener('change', stopClips);

for (const trigger of $$('[data-screen]')) {
  const key = trigger.dataset.screen;
  const feature = features.app.find(item => Object.hasOwn(item.screens, key));
  trigger.addEventListener('click', () => openFeature(feature, key));
}

function showScreen(index) {
  const next = (index + screens.length) % screens.length;
  if (next === screenIndex) return;
  screenIndex = next;
  const [key, screen] = screens[next];
  const src = './assets/' + key + '.webp' + mediaVersion;
  selectButton(options.children[next]);
  featureText.textContent = screen.text;
  $('.screen-count', viewer).textContent = (next + 1) + ' / ' + screens.length;
  $('.original', viewer).href = src;
  image.alt = 'LeapMore ' + screen.name + (key === 'track-poster' ? '，演示行程导出长图' : '，开发版演示截图');
  image.src = src;
  screenFrame.scrollTop = 0;
  enter(featureText);
}
image.addEventListener('load', () => enter(image));

function openFeature(feature, initialScreen) {
  stopClips();
  const isApp = Boolean(feature.screens);
  const link = $('.feature-guide', viewer);
  $('.product-name', viewer).textContent = isApp ? 'LeapMore · 开发版演示' : '零跑 HA';
  $('#viewer-title').textContent = feature.title;
  phoneArea.hidden = !isApp;
  $('.entity-area', viewer).hidden = isApp;
  link.hidden = isApp;
  options.hidden = !isApp;
  screens = Object.entries(feature.screens || {});
  screenIndex = -1;
  if (isApp) {
    options.replaceChildren(...screens.map(([, screen], index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = screen.name;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => showScreen(index));
      return button;
    }));
    showScreen(initialScreen ? screens.findIndex(([key]) => key === initialScreen) : 0);
  } else {
    featureText.textContent = feature.text;
    link.href = haRepo + '/blob/main/docs/' + feature.guide + '.md';
    $('.entity-area dl', viewer).replaceChildren(...Object.entries(feature.metrics).flatMap(([name, value]) => {
      const term = document.createElement('dt');
      const detail = document.createElement('dd');
      term.textContent = name;
      detail.textContent = value;
      return [term, detail];
    }));
  }
  viewer.showModal();
  viewer.scrollTop = 0;
}

for (const button of $$('[data-step]', phoneArea)) {
  button.addEventListener('click', () => showScreen(screenIndex + Number(button.dataset.step)));
}
viewer.addEventListener('keydown', event => {
  if (!screens.length || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  event.preventDefault();
  showScreen(screenIndex + (event.key === 'ArrowRight' ? 1 : -1));
  if (options.contains(document.activeElement)) options.children[screenIndex].focus();
});

const screenFrame = $('.screen-frame', phoneArea);
const zoom = $('.zoom', phoneArea);
function setZoom(expanded) {
  viewer.classList.toggle('zoomed', expanded);
  zoom.setAttribute('aria-expanded', String(expanded));
  $('span', zoom).textContent = expanded ? '缩小' : '放大';
  viewer.scrollTop = screenFrame.scrollTop = 0;
}
zoom.addEventListener('click', () => setZoom(!viewer.classList.contains('zoomed')));
viewer.addEventListener('cancel', event => {
  if (!viewer.classList.contains('zoomed')) return;
  event.preventDefault();
  setZoom(false);
});
viewer.addEventListener('close', () => setZoom(false));
let swipeStart;
let swiped = false;
screenFrame.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  swiped = false;
  swipeStart = { x: event.clientX, y: event.clientY };
  screenFrame.setPointerCapture(event.pointerId);
});
screenFrame.addEventListener('pointerup', event => {
  if (!event.isPrimary || !swipeStart) return;
  const dx = event.clientX - swipeStart.x;
  const dy = event.clientY - swipeStart.y;
  swipeStart = null;
  swiped = Math.hypot(dx, dy) > 10;
  if (Math.abs(dx) > Math.max(40, Math.abs(dy) * 1.5)) showScreen(screenIndex + (dx < 0 ? 1 : -1));
});
screenFrame.addEventListener('pointercancel', () => { swipeStart = null; });
screenFrame.addEventListener('click', () => {
  if (!swiped) zoom.click();
});
$('.close', viewer).addEventListener('click', () => viewer.close());
viewer.addEventListener('click', event => {
  if (event.target === viewer) viewer.close();
});

// A shared scene timeline keeps the rule, device labels and room lighting in sync.
const scenes = {
  arrive: {
    trigger: '车辆进入家的范围',
    lightsOn: false,
    execute: {
      title: '车刚到家，玄关就亮了',
      condition: '已经日落', action: '打开玄关灯',
      devices: ['玄关灯已开', '', ''],
    },
    skip: {
      title: '天还亮着，玄关灯保持关闭',
      condition: '尚未日落', action: '玄关灯保持关闭',
      devices: ['玄关灯未开', '', ''],
    },
  },
  leave: {
    trigger: '车辆驶出家的范围',
    lightsOn: true,
    execute: {
      title: '最后一人离家，灯和空调自动关',
      condition: '家中无人', action: '关闭玄关灯和客厅空调',
      devices: ['玄关灯已关', '空调已关', ''],
    },
    skip: {
      title: '家里还有人，灯和空调照常开着',
      condition: '家中仍有人', action: '灯和空调保持开启',
      devices: ['玄关灯仍亮', '空调运行中', ''],
    },
  },
  charge: {
    trigger: '车辆在家充电完成',
    lightsOn: true,
    execute: {
      title: '充电完成，音箱提醒你',
      condition: '非休息时段', action: '客厅音箱播报充电完成',
      devices: ['', '', '充电完成'],
    },
    skip: {
      title: '休息时段，充电完成也不打扰',
      condition: '正值休息时段', action: '音箱不播报',
      devices: ['', '', '已跳过播报'],
    },
  },
};
const simulation = $('.simulation');
const steps = $$('.steps li');
const condition = $('.condition', simulation);
const room = $('.home-image');
const devices = $$('.device', room);
const sceneTimers = [];
let scene = 'arrive';
let conditionMet = true;
function runScene(key, animate = true) {
  sceneTimers.splice(0).forEach(clearTimeout);
  if (scene !== key) conditionMet = true;
  scene = key;
  const example = scenes[key];
  const result = conditionMet ? example.execute : example.skip;
  const labels = [example.trigger, result.condition, result.action];
  selectButton($('[data-scene="' + key + '"]'));
  condition.setAttribute('aria-pressed', String(conditionMet));
  $('#scene-title').textContent = result.title;
  $('#scene-status').textContent = '';
  $('span', steps[2]).textContent = conditionMet ? '执行' : '结果';
  steps[2].classList.toggle('skipped', !conditionMet);
  room.classList.toggle('lights-on', example.lightsOn);
  devices.forEach((device, index) => {
    device.classList.remove('active');
    device.setAttribute('aria-hidden', 'true');
    $('span', device).textContent = result.devices[index];
  });
  steps.forEach((step, index) => {
    $('b', step).textContent = labels[index];
    step.classList.remove('active');
    function advance() {
      step.classList.add('active');
      if (index !== steps.length - 1) return;
      if (conditionMet) room.classList.toggle('lights-on', key !== 'leave');
      devices.forEach((device, i) => {
        if (!result.devices[i]) return;
        device.classList.add('active');
        device.setAttribute('aria-hidden', 'false');
      });
      $('#scene-status').textContent = labels.join('，');
    }
    if (animate && canAnimate()) sceneTimers.push(setTimeout(advance, 100 + index * 550));
    else advance();
  });
}
for (const button of $$('[data-scene]')) button.addEventListener('click', () => runScene(button.dataset.scene));
for (const link of $$('[data-example]')) link.addEventListener('click', () => {
  conditionMet = true;
  runScene(link.dataset.example);
});
condition.addEventListener('click', () => {
  conditionMet = !conditionMet;
  runScene(scene);
});
$('.replay').addEventListener('click', () => runScene(scene));
runScene(scene, false);

const syncModes = {
  phone: [2, '手机记录了早上和中午的行程，共 2 条。'],
  ha: [2, 'HA 保存了中午和傍晚的行程，共 2 条。'],
  both: [3, '手机 2 条 + HA 2 条，其中 1 条重叠，合并后保留 3 条。'],
};
const flow = $('.flow');
function playFlow() {
  if (!canAnimate()) return;
  for (const wire of $$('path', flow)) {
    wire.getAnimations().forEach(animation => animation.cancel());
    wire.animate([{ strokeDashoffset: '0' }, { strokeDashoffset: '-32' }],
      { duration: 940, iterations: 2 });
  }
}
for (const button of $$('[data-sync]')) {
  button.addEventListener('click', () => {
    const key = button.dataset.sync;
    selectButton(button);
    flow.dataset.mode = key;
    const [count, detail] = syncModes[key];
    $('#sync-count').firstChild.textContent = count + ' ';
    $('#sync-detail').textContent = detail;
    playFlow();
    enter($('.result-main strong'));
  });
}

const platformPicker = $('.platforms');
const platformButtons = $$('[data-platform]', platformPicker);

function showPlatform(button) {
  selectButton(button);
  for (const option of platformButtons) {
    const panel = document.getElementById(option.getAttribute('aria-controls'));
    panel.hidden = option !== button;
  }
}

for (const button of platformButtons) {
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    showPlatform(button);
    enter(document.getElementById(button.getAttribute('aria-controls')));
  });
}
showPlatform(platformButtons[0]);
platformPicker.hidden = false;

const headerMenus = $$('.head-actions details');
document.addEventListener('click', event => {
  for (const menu of headerMenus) {
    if (menu.open && (!menu.contains(event.target) || event.target.closest('a'))) menu.open = false;
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const openMenu = headerMenus.find(menu => menu.open);
  if (openMenu) {
    openMenu.open = false;
    $('summary', openMenu).focus();
  }
});

const head = $('.site-head');
const sections = $$('.wide-nav a[href^="#"]').map(link => ({ link, section: $(link.hash) }));
function updateNavigation() {
  head.classList.toggle('scrolled', window.scrollY > 24);
  const position = window.scrollY + head.offsetHeight + 36;
  let active;
  for (const { link, section } of sections) {
    if (section.offsetTop <= position) active = link;
  }
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) active = sections.at(-1).link;
  for (const { link } of sections) {
    if (link === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
let frame = 0;
function requestNavigationUpdate() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; updateNavigation(); });
}
window.addEventListener('scroll', requestNavigationUpdate, { passive: true });
window.addEventListener('resize', requestNavigationUpdate);
updateNavigation();

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      if (entry.target === flow) playFlow();
      else if (entry.target === simulation) runScene(scene);
      else if (entry.target === list) $$('.feature', list).forEach((el, i) => enter(el, i * 50));
      else entry.target.classList.add('revealed');
      observer.unobserve(entry.target);
    }
  }, { threshold: .24 });
  for (const el of $$('.section-heading, .sync-intro, .install-intro, .flow, .simulation, .feature-list')) observer.observe(el);
}

// Keep the selected introduction shareable, including section links and browser history.
function currentProduct() {
  const url = new URL(location.href);
  if (url.hash === '#ha') {
    url.searchParams.set('product', 'ha');
    url.hash = '';
    history.replaceState(null, '', url);
  }
  return url.searchParams.get('product') === 'ha' ? 'ha' : 'app';
}

function showProduct(product, animate = false) {
  const ha = product === 'ha';
  const repository = ha ? haRepo : 'https://github.com/MiRaToo/LeapMore';
  if (viewer.open) viewer.close();
  root.dataset.view = product;
  for (const button of $$('[data-product="' + product + '"]')) selectButton(button);
  for (const link of $$('[data-source]')) link.href = repository;
  for (const link of $$('[data-mirror]')) {
    link.href = 'https://gitcode.com/MiraRato/' + (ha ? 'ha-leapmotor-cn' : 'LeapMore/releases');
  }
  $('[data-releases]').href = repository + '/releases';
  $('[data-issues]').href = repository + '/issues';
  $('[data-license]').href = repository + '/blob/main/LICENSE';
  $('[data-license]').textContent = ha ? 'AGPL-3.0' : 'GPL-3.0';
  renderFeatures(product);
  if (animate) {
    $('#feedback').textContent = ha ? '已切换为零跑 Home Assistant 集成' : '已切换为 LeapMore App';
    $$('.hero-copy.for-' + product + ' > *').forEach((el, i) => enter(el, i * 35));
    enter($('.stage'));
    enter(list);
    enter($('.install-box.for-' + product));
  }
  requestNavigationUpdate();
}
for (const button of $$('[data-product]')) {
  button.addEventListener('click', () => {
    const product = button.dataset.product;
    if (product === root.dataset.view) {
      if (button.closest('.header-switch')) $('#top').scrollIntoView();
      return;
    }
    const url = new URL(location.href);
    if (product === 'ha') url.searchParams.set('product', 'ha');
    else url.searchParams.delete('product');
    const fromHeader = button.closest('.header-switch');
    if (fromHeader) url.hash = '';
    history.pushState(null, '', url);
    showProduct(product, true);
    if (fromHeader) window.scrollTo({ top: 0, behavior: 'instant' });
  });
}
window.addEventListener('popstate', () => {
  if (currentProduct() !== root.dataset.view) showProduct(currentProduct());
});
showProduct(currentProduct());
