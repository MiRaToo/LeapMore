import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync, strToU8, unzipSync, zipSync } from 'fflate';
import { packVehicleModel, prepareModelFile, readVehicleModel, selectedModelFile } from '../src/data/cloud/modelBundle.ts';

const buffer = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
function geometry(version = 7400) {
  const bytes = new Uint8Array(61), view = new DataView(bytes.buffer);
  bytes.set(strToU8('Kaydara FBX Binary  \0\x1a\0'));
  view.setUint32(23, version, true);
  view.setUint32(27, 48, true);
  bytes[39] = 8;
  bytes.set(strToU8('Geometry'), 40);
  return bytes;
}

function fixture(model = 'C11', alias = '', starter = false) {
  const base = (alias || model) + '_2026';
  const path = base + '/' + base + '_';
  const color = model === 'C11' ? '蓝色样例' : '灰色样例';
  const paint = strToU8('id,Desc,id_TSP,ColorValue\r\n0,隐藏色,,#ffffff\r\n1,白色样例,1,#ffffff\r\n2,' + color + ',7,#0099aa\r\n');
  const h5 = zipSync({
    'viewer/index.js': strToU8('throw Error("never run imported scripts")'),
    'textures/environment.bin': new Uint8Array([1,2,3,4]),
    'OTHER_2026/OTHER_2026_CarPaintConfig.csv': strToU8('Desc,id_TSP,ColorValue\n其他车型,7,#ffdd00'),
  });
  const src = zipSync({
    [path + (starter ? 'starter' : 'full') + '_car.fbx']: geometry(),
    [path + 'CarPaintConfig.csv']: paint,
    [path + '0_0_0_标准版.csv']: strToU8('id,name,path,active\n1,standard,wheels,0'),
    [path + '0_0_0_高配.csv']: strToU8('id,name,path,active\n1,premium,radar,1'),
    [path + 'tire_normal.jpg']: Uint8Array.of(1, 2, 3),
  });
  return { src: buffer(src), h5: buffer(h5), modelParam: { carType: model, year: 2026, alias,
    carTypeCode: '标准版', colorCode: 7, vin: 'not-public', vehicleId: 'not-public',
    auth: 'not-public', url: 'not-public', wrap: { rear: 'not-public' }, paint: 'not-public' } };
}

test('整车包保留两份原始资源和出厂配置，排除车辆身份、个人车漆和车衣', async () => {
  const data = fixture();
  const archive = await packVehicleModel(data);
  assert.equal(archive.type, 'application/zip');
  const bytes = await archive.arrayBuffer();
  const outer = unzipSync(new Uint8Array(bytes));
  assert.deepEqual(Object.keys(outer).sort(), ['h5.zip', 'manifest.json', 'src.zip']);
  assert.doesNotMatch(new TextDecoder().decode(outer['manifest.json']), /not-public|vehicleId|vin|wrap|paint|auth|url/i);
  const back = await readVehicleModel(bytes);
  assert.deepEqual(back.src, data.src);
  assert.deepEqual(back.h5, data.h5);
  assert.deepEqual(back.modelParam, { carType: 'C11', year: 2026, carTypeCode: '标准版', colorCode: 7 });
  const again = await readVehicleModel(await (await packVehicleModel(back)).arrayBuffer());
  assert.deepEqual(again, back);
});

test('当前车漆只取自包内相符车型，兼容别名、简模和传输 gzip', async () => {
  for (const data of [fixture(), fixture('C10', 'Original', true), fixture('B05', 'Lafa5')]) {
    if (data.modelParam.carType === 'B05') data.modelParam.alias = '';
    data.src = buffer(gzipSync(new Uint8Array(data.src)));
    const zip = await packVehicleModel(data);
    const file = await selectedModelFile(new File([zip], 'model.ZIP'));
    const model = await prepareModelFile(file);
    assert.deepEqual(model.bytes, geometry().buffer);
    assert.equal(model.defaultColor, '#0099AA');
    assert.equal(model.model, data.modelParam.carType);
    assert.deepEqual(model.colors.map(c => c.name), ['白色样例', model.model === 'C11' ? '蓝色样例' : '灰色样例']);
    assert.match(model.config ?? '', /standard/);
    assert.doesNotMatch(model.config ?? '', /premium/);
  }
});

test('缺损、被修改、附带额外成员或车型不匹配的整车包无法替换已存模型', async () => {
  const data = fixture();
  const original = new Uint8Array(await (await packVehicleModel(data)).arrayBuffer());
  for (const edit of ['extra','changed','missing','wrong-version']) {
    const parts = unzipSync(original);
    if (edit === 'extra') parts['wrap.json'] = strToU8('untrusted');
    if (edit === 'changed') parts['src.zip']![10] = (parts['src.zip']![10] ?? 0) ^ 1;
    if (edit === 'missing') delete parts['h5.zip'];
    if (edit === 'wrong-version') parts['manifest.json'] = strToU8('{"version":12}');
    const bytes = buffer(zipSync(parts, { level: 0 }));
    await assert.rejects(() => prepareModelFile({ format: 'zip', bytes }));
  }
  data.modelParam.carType = 'C01';
  const bytes = await (await packVehicleModel(data)).arrayBuffer();
  await assert.rejects(() => prepareModelFile({ format: 'zip', bytes }), /找不到/);
  await assert.rejects(() => packVehicleModel({ ...data, modelParam: { carType: '../escape', year: '2026' } }));
});

test('拒绝扩展名伪装、无数据和异常几何，独立模型不借用接收车型色表', async () => {
  for (const name of ['a.obj', 'model.fbx.js', '.pdf']) {
    await assert.rejects(() => selectedModelFile(new File([geometry()], name)));
  }
  await assert.rejects(() => selectedModelFile(new File([], 'empty.glb')));
  await assert.rejects(() => prepareModelFile({format:'fbx',bytes:geometry(9999).buffer}));
  await assert.rejects(() => prepareModelFile({format:'glb',bytes:geometry().buffer}));
  const model = await prepareModelFile({format:'fbx',bytes:geometry().buffer});
  assert.deepEqual(model.colors, []);
  assert.equal(model.defaultColor, '');
});
