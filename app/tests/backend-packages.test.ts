import assert from 'node:assert/strict';
import test from 'node:test';
import { assemblePackages, packageModel, PackageFailure } from '../src/data/backend/packages.ts';
import { diagnosticCsv, diagnosticRuns, diagnosticText, modelFinding, startModelTrace } from '../src/data/modelDiagnostics.ts';
import { failureFacts } from '../src/data/serviceFailure.ts';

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

test('native JSON key order and numeric car types from older servers do not change the model', async () => {
  const { all, page } = packages(block - 1, 16);
  for (const carType of ['C10', 123, '00123']) {
    const result = await assemblePackages(async cursor => ({
      ...page(cursor?.offset ?? 0),
      modelParam: cursor ? { colorCode: 'TEST', year: '2025', carType } : { ...modelParam, carType },
    }));
    assert.deepEqual(result.modelParam, { ...modelParam, carType: String(carType) });
    assert.ok(Buffer.from(result.h5).equals(all.subarray(0, block - 1)));
    assert.ok(Buffer.from(result.src).equals(all.subarray(block - 1)));
  }
});

test('the second chunk must match every field, including optional and newly added fields', async () => {
  const { page } = packages(block, 7);
  for (const changed of [{ ...modelParam, carType: 'C11' }, { ...modelParam, alias: 'different' },
    { ...modelParam, colorCode: 'B' }, { carType: 'C10', year: '2025' }, { ...modelParam, year: 2025 }]) {
    await assert.rejects(assemblePackages(async cursor => !cursor ? page(0) : { ...page(cursor.offset), modelParam: changed }),
      { kind: 'response', problem: 'changedModel', part: 2 });
  }
});

test('invalid model metadata cannot become a valid car type through coercion', async () => {
  const { page } = packages(2, 2);
  assert.deepEqual(packageModel({ carType: 123 }), { carType: '123' }); // Legacy response without year.
  await assert.rejects(assemblePackages(async () => ({ ...page(0), modelParam: { carType: 123 } })),
    { kind: 'response', problem: 'year', part: 1 });
  for (const carType of ['', ' ', 0, -1, 1.2, 2 ** 53, null, true, {}, ['C10']]) {
    await assert.rejects(assemblePackages(async () => ({ ...page(0), modelParam: { ...modelParam, carType } })),
      { kind: 'response', problem: 'model', part: 1 });
  }
});

test('malformed chunks report the specific page and reason without material or transfer identifiers', async () => {
  const scope = 'private-vehicle', trace = startModelTrace(scope);
  const { page } = packages(block, 7);
  trace('packages');
  await assert.rejects(assemblePackages(async cursor => !cursor ? page(0) : { ...page(cursor.offset), chunk: 'private-bytes' }),
    error => {
      assert.ok(error instanceof PackageFailure);
      trace('packageError', { packageProblem: error.problem, part: error.part });
      trace('failed', failureFacts(error));
      return true;
    });
  const runs = diagnosticRuns(scope);
  assert.match(modelFinding(runs[0]), /第 2 个分片.*编码无效/);
  for (const report of [diagnosticText({}, runs), diagnosticCsv({}, runs)]) {
    assert.doesNotMatch(report, /private|C10|TEST/);
    assert.ok(!report.includes(id));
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
