// All tutorial state lives in the URL. Never collect credentials or read the clipboard.
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const titles = { modelscope: '魔搭创空间', ha: 'Home Assistant', docker: 'Docker' };
  const steps = all('.step');
  const variants = all('[data-for], [data-use], [data-via]');
  const actions = all('[data-source], [data-source-link], [data-mode], [data-net]');
  const jump = $('#jump'), chapters = $('#chapters'), guide = $('#guide');
  const previous = $('#prev'), next = $('#next'), view = $('#view');
  let route, lan, records, expanded, position, active;
  const hasPath = node => !node.dataset.for || node.dataset.for.split(' ').includes(route);
  const url = (index = 0, showAll = expanded, target = route) =>
    '#' + target + (target === 'ha' && lan ? '-lan' : '') + (records ? '-records' : '') +
    (index > 0 ? '-' + (index + 1) : '') + (showAll ? '-all' : '');

  function render(hash) {
    const match = /^#(modelscope|ha|docker)(-lan)?(-records)?(?:-(\d+))?(-all)?$/.exec(hash);
    route = match?.[1] || 'modelscope';
    lan = route === 'ha' && !!match?.[2];
    records = !!match?.[3];
    expanded = !!match?.[5];
    const usage = records ? 'records' : 'full';
    const transport = lan ? 'lan' : 'https';
    const label = titles[route] + (route === 'ha' ? (lan ? ' · HTTP' : ' · HTTPS') : '');
    document.title = label + ' · ' + (records ? '仅同步记录' : '完整连接') + ' | LeapMore 后端部署教程';
    for (const node of variants) {
      const {use, via} = node.dataset;
      node.hidden = !hasPath(node) || Boolean(use && use !== usage) ||
        Boolean(via && (route !== 'ha' || via !== transport));
    }
    for (const node of actions) {
      const {source, mode, net} = node.dataset;
      if (source) {
        node.href = url(0, false, source);
        if (source === route) node.setAttribute('aria-current', 'page');
        else node.removeAttribute('aria-current');
      } else if (mode || net) {
        node.setAttribute('aria-pressed', String(mode === usage || net === transport));
      }
    }

    active = steps.filter(hasPath);
    position = Math.max(0, Math.min(active.length - 1, Number(match?.[4] || 1) - 1));
    for (const step of steps) step.classList.toggle('in-path', hasPath(step));
    chapters.replaceChildren();
    jump.replaceChildren();
    active.forEach((step, i) => {
      const current = i === position;
      step.hidden = !expanded && !current;
      const number = (i + 1) + ' / ' + active.length;
      step.querySelector('.step-meta').dataset.order = number;
      const link = document.createElement('a');
      link.textContent = step.dataset.label;
      link.href = url(i);
      link.dataset.order = i + 1;
      if (current) link.setAttribute('aria-current', 'step');
      chapters.append(link);
      jump.add(new Option((i + 1) + '. ' + step.dataset.label, url(i), false, current));
    });
    $('#route-title').textContent = label;
    $('#feedback').textContent = label + '，' + (records ? '仅同步记录' : '完整连接') + '，共 ' + active.length + ' 步';
    view.textContent = expanded ? '分步查看' : '展开全部';
    view.setAttribute('aria-expanded', String(expanded));
    previous.hidden = position === 0 || expanded;
    previous.href = url(Math.max(0, position - 1));
    const last = expanded || position === active.length - 1;
    next.href = last ? '#help' : url(position + 1);
    next.querySelector('span').textContent = last ? '常见问题' : '下一步';
    next.setAttribute('aria-label', last ? '常见问题' : '下一步，' + active[position + 1].dataset.label);
  }
  function move(target) {
    const node = target === 'options' ? $('#options') : target === 'help' ? $('#help') : active[position];
    const heading = node.querySelector('h1, h2');
    heading.tabIndex = -1;
    heading.focus({preventScroll: true});
    (target === 'step' && !expanded ? guide : node).scrollIntoView({block: 'start', behavior: 'instant'});
  }
  function go(hash, target) {
    if (hash !== location.hash) history.pushState(null, '', hash);
    render(hash);
    if (target) move(target);
  }
  // These fragment targets are only needed when scripts are disabled.
  for (const step of steps) step.removeAttribute('id');
  for (const node of actions) node.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const {source, mode, net} = node.dataset;
    if (source || node.hasAttribute('data-source-link')) return go(node.hash, 'options');
    if (mode) records = mode === 'records';
    else if (net) lan = net === 'lan';
    go(url(position));
  });
  for (const node of [chapters, previous, next, ...all('[data-options], .skip')]) {
    node.addEventListener('click', event => {
      const link = event.target.closest('a');
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (link.hash === '#help') move('help');
      else if (link.hash === '#options') move('options');
      else if (link.hash === '#guide') move('step');
      else go(link.hash, 'step');
    });
  }
  jump.addEventListener('change', () => go(jump.value, 'step'));
  view.addEventListener('click', () => go(url(position, !expanded), 'step'));
  window.addEventListener('hashchange', () => {
    render(location.hash);
    if (!location.hash || /^#(modelscope|ha|docker)(-lan)?(-records)?$/.test(location.hash)) move('options');
    else move(location.hash === '#help' ? 'help' : 'step');
  });
  for (const button of all('[data-copy]')) {
    const original = button.textContent;
    const code = button.parentElement.querySelector('code');
    let timer;
    button.addEventListener('click', async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = '已复制';
        $('#feedback').textContent = original + '成功';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = '请手动复制';
        $('#feedback').textContent = '已选中文字，请长按或用快捷键复制';
      }
      timer = setTimeout(() => { button.textContent = original; }, 2400);
    });
  }
  render(location.hash);
  document.body.classList.add('enhanced');
  if (position > 0) move('step');
})();
