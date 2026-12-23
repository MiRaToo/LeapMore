import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backendRelease, checkBackendUpdate } from '../src/data/backend/updates.ts';
import { officialWebsite } from '../src/data/releases.ts';

const feed = { schema: 1, version: '0.4.10', notes: ['更新说明'] };
const paired = { instance_id: 'private-instance', backend_version: '0.4.9', deployment: 'studio', managed_updates: true };
const check = (info: unknown, signal = new AbortController().signal) => checkBackendUpdate({
  instanceId: paired.instance_id, read: async () => info,
}, signal);

test('only the stable bounded plain-text manifest fields reach the UI', () => {
  assert.deepEqual(backendRelease({ ...feed, url: 'https://invalid.test', command: 'restart',
    sha256: 'a'.repeat(64), size: 10923, requirements: { format: 1 }, signature: 'b'.repeat(128) }),
    { version: feed.version, notes: feed.notes });
  assert.equal(backendRelease(null), undefined);
  assert.equal(backendRelease({}), undefined);
  for (const invalid of [{ schema: '1' }, { notes: 'x' }, { notes: [1] }, { notes: [' '] },
    { notes: ['a\nb'] }, { notes: Array(9).fill('x') }, { notes: ['x'.repeat(161)] },
    ...['0.4', 'v0.4.10', '00.4.1', '1.04.2', '1.0.01', '0.4.10-rc', '0.4.1000000', ' 0.4.10', 1].map(version => ({ version }))]) {
    assert.equal(backendRelease({ ...feed, ...invalid }), undefined);
  }
  assert.equal(backendRelease({ ...feed, notes: [] })?.version, feed.version);
});

test('legacy, offline, cancelled and mismatched pairings never send a public check', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json(feed));
  assert.equal((await check({ instance_id: paired.instance_id, protocol_version: 1 })).status, 'unknown');
  assert.equal((await check({ ...paired, backend_version: '0.4.9-beta' })).status, 'unknown');
  assert.equal((await check({ ...paired, instance_id: 'other' })).status, 'unreachable');
  assert.equal((await checkBackendUpdate({ instanceId: paired.instance_id,
    read: async () => { throw new Error('private connection failed'); } }, new AbortController().signal)).status, 'unreachable');
  await assert.rejects(check(paired, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('numeric comparison and managed deployment capability come from separate authenticated and public requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...feed, managed_updates: true }));
  assert.deepEqual(await check(paired), { status: 'new', installed: '0.4.9', latest: '0.4.10',
    deployment: 'studio', managed: true, notes: feed.notes });
  for (const extra of [{ deployment: 'docker' }, { deployment: 'ha' }, { managed_updates: 'true' }]) {
    const result = await check({ ...paired, ...extra });
    assert.ok(result.status === 'new' && !result.managed);
  }
  for (const backend_version of ['0.4.10', '0.5.0']) assert.equal((await check({ ...paired, backend_version })).status, 'current');
  assert.equal(fetch.mock.callCount(), 6);
  for (const { arguments: [url, options] } of fetch.mock.calls) {
    assert.equal(url, officialWebsite + 'downloads/backend/latest.json');
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.body, undefined);
  }
});

test('missing, invalid and offline public manifests retain current version without claiming it is latest', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 404 }));
  const unavailable = { status: 'unavailable', installed: paired.backend_version };
  assert.deepEqual(await check(paired), unavailable);
  fetch.mock.mockImplementation(async () => Response.json({ version: '9.9.9' }));
  assert.deepEqual(await check(paired), unavailable);
  fetch.mock.mockImplementation(async () => { throw new Error('unreachable'); });
  assert.deepEqual(await check(paired), unavailable);
});
