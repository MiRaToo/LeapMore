import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { QueryClient } from '@tanstack/react-query';
import { freshCommandReport, watchCommandReport } from '../src/data/backend/commandFeedback.ts';
import { newestPermittedState, type BackendState } from '../src/data/backend/protocol.ts';
import { waitForControlFeedback } from '../src/data/cloud/doorLockFeedback.ts';
import { matchesReportedCommand } from '../src/data/cloud/remote.ts';

const sentAt = 1_000_000;
const before = { vehicleId: 'car', freshness: 'fresh', controlAllowed: true,
  reportedAt: sentAt - 10, updatedAt: sentAt - 10, trunkOpen: false, healthCharging: false } as BackendState;
const matching = { ...before, reportedAt: sentAt + 10, updatedAt: sentAt + 10, trunkOpen: true };
const key = ['cloud', 'state', 'session:car'];
const receipt = { before, sentAt, vehicleId: 'car' };
const trunk = { kind: 'trunk', open: true } as const;

test('the first valid foreground report wins during submit, without an extra read or a leaked listener', async () => {
  const qc = new QueryClient();
  qc.setQueryData(key, matching);
  const cache = qc.getQueryCache();
  const watchReport = watchCommandReport(qc, key[2], () => true, trunk, receipt);
  const read = async () => assert.fail('unexpected poll');
  assert.equal(await waitForControlFeedback(new AbortController().signal, read, read, '0', { watchReport }), 'observed');
  assert.equal(cache.hasListeners(), false);
  qc.clear();
});

test('feedback ignores other sessions, optimistic values, superseded responses, revoked and stale frames', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: sentAt });
  let current = true;
  const client = new QueryClient();
  const watchReport = watchCommandReport(client, key[2], () => current, trunk, receipt);
  let states = 0, receipts = 0;
  const wait = waitForControlFeedback(new AbortController().signal, async () => { receipts++; return 'pending'; },
    async () => { states++; return 'pending'; }, '0', { watchReport });
  t.mock.timers.tick(0);
  await setImmediate();
  client.setQueryData(['cloud', 'state', 'other:car'], matching);
  client.setQueryData([...key, 'overlay'], matching);
  current = false;
  client.setQueryData(key, matching);
  current = true;
  for (const invalid of [{ vehicleId: 'other' }, { freshness: 'unknown' }, { freshness: 'stale' },
      { controlAllowed: false }, { controlAllowed: undefined }, { reportedAt: null },
      { reportedAt: before.reportedAt }, { reportedAt: sentAt - 1 }]) {
    client.setQueryData(key, { ...matching, ...invalid });
  }
  const newer = { ...before, reportedAt: sentAt + 30 };
  client.setQueryData(key, newer);
  client.setQueryData(key, newestPermittedState(newer, matching));
  assert.equal(client.getQueryCache().hasListeners(), true);
  t.mock.timers.tick(240);
  client.setQueryData(key, { ...matching, reportedAt: sentAt + 240 });
  assert.equal(await wait, 'observed');
  assert.equal(client.getQueryCache().hasListeners(), false);
  t.mock.timers.tick(26_000);
  await setImmediate();
  assert.deepEqual({ states, receipts }, { states: 0, receipts: 1 });
  client.clear();
});

test('a foreground watcher cannot extend the short online deadline or change its fallback schedule', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: sentAt });
  const qc = new QueryClient();
  const watchReport = watchCommandReport(qc, key[2], () => true, trunk, receipt);
  const reads: number[] = [], polls: number[] = [];
  const wait = waitForControlFeedback(new AbortController().signal, async () => {
    polls.push(Date.now() - sentAt); return 'pending';
  }, async () => { reads.push(Date.now() - sentAt); return 'pending'; }, '0', { watchReport });
  for (let i = 0; i <= 50; i++) {
    t.mock.timers.tick(i ? 100 : 0);
    await setImmediate();
  }
  assert.equal(await wait, 'pending');
  assert.deepEqual(reads, [1200, 4000]);
  assert.deepEqual(polls, [0, 1000, 2000, 3000, 4000]);
  assert.equal(qc.getQueryCache().hasListeners(), false);
  qc.clear();
});

test('health readback retains the explicit collection clock fallback and passive evidence requires a new report', async () => {
  const health = { kind: 'charge', health: true } as const;
  const qc = new QueryClient();
  const passive = { ...before, updatedAt: sentAt + 5, healthCharging: true };
  assert.equal(matchesReportedCommand(health, before, passive, sentAt), true);
  assert.equal(freshCommandReport(receipt, passive), false);
  const watchReport = watchCommandReport(qc, key[2], () => true, health, receipt);
  const controller = new AbortController();
  const waiting = waitForControlFeedback(controller.signal, undefined, async () => 'pending', undefined, { watchReport });
  qc.setQueryData(key, passive);
  assert.equal(qc.getQueryCache().hasListeners(), true);
  qc.setQueryData(key, { ...passive, reportedAt: sentAt });
  assert.equal(await waiting, 'observed');
  const cancelled = waitForControlFeedback(controller.signal, undefined, async () => 'pending', undefined,
    { watchReport: watchCommandReport(qc, key[2], () => true, trunk, receipt) });
  controller.abort();
  qc.setQueryData(key, matching);
  assert.equal(await cancelled, 'cancelled');
  assert.equal(qc.getQueryCache().hasListeners(), false);
  qc.clear();
});
