import assert from 'node:assert/strict';
import test from 'node:test';
import { assemblePackages } from '../src/data/backend/packages.ts';

const KiB = 1024, MiB = KiB * KiB, block = 512 * KiB;
const id = '10203040'.repeat(4), modelParam = { carType: 'C10', year: '2025', colorCode: 'TEST' };
const packages = (h5: number, src: number) => {
  const all = Buffer.alloc(h5 + src);
  for (let i = 0; i < all.length; i++) all[i] = (i * 7 + Math.floor(i / 211)) % 255;
  all.write('PK', 0);
  all.set([31,139], h5);
  const page = (offset: number) => ({ transfer_id: id, h5_size:h5, src_size:src, modelParam,
    offset, chunk:all.subarray(offset,offset+block).toString('base64') });
  return { all, page };
};

test('model packages compare byte-for-byte across exact and split file boundaries, including a >23 MiB response', async () => {
  for (const [a,b] of [[2,2], [block,block], [block-1,block+1], [11*MiB+11,12*MiB+29]]) {
    const { all, page } = packages(a,b);
    let calls = 0;
    const result = await assemblePackages(async cursor => {
      const offset = calls * block;
      assert.deepEqual(cursor, calls++ ? { transfer_id:id, offset } : undefined);
      return page(offset);
    });
    assert.equal(calls,Math.ceil((a+b)/block));
    assert.ok(Buffer.from(result.h5).equals(all.subarray(0,a)));
    assert.ok(Buffer.from(result.src).equals(all.subarray(a)));
    assert.deepEqual(result.modelParam,modelParam);
  }
});

test('a changed transfer, model, cursor or length cannot mix archives or return partial bytes', async () => {
  const { page } = packages(block, 7);
  for (const replacement of [{transfer_id:'f'.repeat(32)}, {offset:0}, {modelParam:{...modelParam,year:2024}},
    {chunk:'AA=='}, {chunk:'AAAA'.repeat(3)}, {h5_size:0}, {src_size:8}, {src_size:32*MiB+1}, {chunk:'!!!'}]) {
    await assert.rejects(assemblePackages(async cursor => !cursor ? page(0) : {...page(cursor.offset), ...replacement}), {kind:'response'});
  }
  for (const malformed of [null, {}, {...page(0), src_size:32*MiB+1}, {...page(0),offset:1},
    {...page(0),transfer_id:'invalid'}, {...page(0),modelParam:{}}, {...page(0),chunk:''},
    {...packages(2,2).page(0), chunk:'AQIDBA=='}]) {
    await assert.rejects(assemblePackages(async () => malformed), {kind:'response'});
  }
});

test('cancellation, revoked credentials and a network error halt a transfer before another read', async () => {
  const { page } = packages(block+2, 16);
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(assemblePackages(async () => {
    count++;
    controller.abort();
    return page(0);
  },controller.signal),{name:'AbortError'});
  assert.equal(count,1);
  for (const reason of ['unavailable','forbidden']) {
    count = 0;
    await assert.rejects(assemblePackages(async cursor => {
      count++;
      if (cursor) throw Error(reason);
      return page(0);
    }),{message:reason});
    assert.equal(count,2);
  }
});
