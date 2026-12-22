import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { refreshStatistics } from '../src/features/records/refreshStatistics.ts';

const vehicle = 'test-current';
const energy = ['cloud', 'energy', vehicle];
const rank = ['cloud', 'energy-rank', vehicle];
const current = ([source, type, id]: readonly unknown[]) =>
  source === 'cloud' && (type === 'energy' || type === 'energy-rank') && id === vehicle;

function fixture(t: { after: (run: () => void) => void }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  function watch(key: string[], read: (signal: AbortSignal) => Promise<number>, enabled = true) {
    client.setQueryData(key, 42);
    const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => read(signal), enabled });
    const close = observer.subscribe(() => {});
    t.after(close);
    return close;
  }
  t.after(() => client.clear());
  return { client, watch };
}

test('statistics refresh needs an active eligible query and only refreshes the current car', async t => {
  const { client, watch } = fixture(t);
  let calls = 0;
  const read = async () => { calls++; return 42; };
  watch(['cloud', 'energy', 'other'], read);
  watch(['cloud', 'state', vehicle], read);
  watch(rank, read, false);
  client.setQueryData(energy, 42);
  assert.equal(await refreshStatistics(client, current), '当前仅显示本机记录');
  assert.equal(calls, 0);
  watch(energy, read);
  assert.equal(await refreshStatistics(client, current), '已刷新统计');
  assert.equal(calls, 1, 'a successful response counts even when its value is unchanged');
});

test('an error retaining cached statistics does not count as a successful refresh', async t => {
  const { client, watch } = fixture(t);
  watch(energy, async () => { throw new Error('service unavailable'); });
  assert.equal(await refreshStatistics(client, current), '统计刷新失败，请稍后重试');
  assert.equal(client.getQueryData(energy), 42);
  watch(rank, async () => 8);
  assert.equal(await refreshStatistics(client, current), '部分统计暂时无法刷新');
  assert.equal(client.getQueryData(rank), 8);
});

test('offline statistics stay cached without a success notice', async t => {
  const { client, watch } = fixture(t);
  const online = onlineManager.isOnline();
  onlineManager.setOnline(false);
  t.after(() => onlineManager.setOnline(online));
  let calls = 0;
  watch(energy, async () => ++calls);
  assert.equal(await refreshStatistics(client, current), '网络不可用，暂时无法刷新统计');
  assert.equal(calls, 0);
  assert.equal(client.getQueryData(energy), 42);
});

test('cancelling a statistics request suppresses feedback even if the cache reverts to success', async t => {
  const { client, watch } = fixture(t);
  watch(energy, signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  watch(rank, async () => 10);
  const run = refreshStatistics(client, current);
  assert.equal(client.getQueryState(energy)?.fetchStatus, 'fetching');
  client.setQueryData(energy, 43);
  await client.cancelQueries({ queryKey: energy });
  assert.equal(await run, undefined);
  assert.equal(client.getQueryState(energy)?.status, 'success');
  assert.equal(client.getQueryData(energy), 43);
});

test('a refresh cannot announce success after leaving statistics', async t => {
  const { client, watch } = fixture(t);
  const leave = watch(energy, async () => 90);
  const run = refreshStatistics(client, current);
  leave();
  assert.equal(await run, undefined);
});
