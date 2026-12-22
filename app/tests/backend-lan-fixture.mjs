// Take a real private-IPv4 validation path but confine simulated traffic to loopback.
import assert from 'node:assert/strict';

export const fixtureAddress = 'http://192.168.8.25:18123';
export async function routeFixtureLAN(phone, url) {
  assert.equal(url, 'http://127.0.0.1:18123');
  // The browser still validates the private address. The test rewrites the
  // exact destination to our real loopback HA before any socket can open.
  await phone.send('Network.setBlockedURLs', { urls:['https://*', 'http://192.*', 'http://*.leapmotor.com/*', 'http://*.leapmotor.cn/*'] });
  await phone.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const original = window.fetch.bind(window);
    window.lanCount = 0;
    window.fetch = (target, options) => {
      if (target !== ${JSON.stringify(fixtureAddress + '/api/leapmotor/lan/v1')}) return original(target, options);
      if (options.method !== 'POST' || options.credentials !== 'omit' || options.redirect !== 'error' ||
          new Headers(options.headers).has('Authorization') || new Headers(options.headers).has('Cookie') ||
          Object.keys(JSON.parse(options.body)).sort().join(',') !== 'data,id,iv') throw new Error('unexpected LAN packet');
      window.lanCount++;
      return original(${JSON.stringify(url + '/api/leapmotor/lan/v1')}, options);
    };
  })()` });
}
