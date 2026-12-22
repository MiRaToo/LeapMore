// Shared selectors use the visible settings' accessible names, independent of row order.
const switchFor = label => '.records-source button[role=switch][aria-label="' + label + '"]';
export const phoneSwitch = switchFor('手机后台记录');
export const syncSwitch = switchFor('从后端同步记录');
export const autoSwitch = switchFor('自动同步到本机');
export const supplementSwitch = switchFor('保留手机补记');
export const checked = (selector, on) =>
  `document.querySelector(${JSON.stringify(selector)})?.getAttribute("aria-checked")==="${on}"`;
export const sourceIs = (phone, sync) => checked(phoneSwitch, phone) + ' && ' + checked(syncSwitch, sync);

// HarmonyOS can sync through a paired backend, but cannot sample in the background.
export const harmonySwitches = `[${JSON.stringify(phoneSwitch)}, ${JSON.stringify(syncSwitch)}].map(selector => {
  const button = document.querySelector(selector);
  return [button.disabled, button.getAttribute('aria-checked')];
})`;
