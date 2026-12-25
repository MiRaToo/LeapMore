import assert from 'node:assert/strict';
import test from 'node:test';
import { modelPose } from '../src/features/appearance/modelParts.ts';
import { validPlate, legacyPlate } from '../src/features/appearance/plate.ts';

test('Only reported parts enter the viewer. A missing report clears the previous snapshot.', () => {
  const pose = modelPose({ charging: 'plugged', doorOpen: [true, false, null, true], trunkOpen: false,
    windowPercent: [5, null, 255, 100], mirrorHeat: true, windshieldDefrost: false });
  assert.deepEqual([pose.doorLF, pose.doorRF, pose.doorLR, pose.doorRR], [1, 0, undefined, 1]);
  assert.deepEqual([pose.lf, pose.rf, pose.lr, pose.rr], [.05, undefined, undefined, 1]);
  assert.deepEqual([pose.trunk, pose.mirrors, pose.demist, pose.charger], [0, 1, 0, 1]);
  assert.equal(pose.bonnet, undefined);
  assert.equal(pose.lowBeam, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(modelPose())), { t: 'vehicle', snapshot: true });
  const legacy = modelPose({ trunkOpen: null, charging: 'unknown' });
  assert.deepEqual(legacy, modelPose());
});

test('Demo window presets, individual opening and display-only effects', () => {
  const demo = { window: 'half' as const, trunk: true, mirrorHeat: false, demoLowBeam: true,
    demoBonnet: true, climate: { on: false } };
  assert.equal(modelPose(undefined, demo).lf, .5);
  const changed = modelPose(undefined, { ...demo, demoWindows: [75, 50, 10, 0] }, 'unplugged');
  assert.deepEqual([changed.lf, changed.rf, changed.lr, changed.rr], [.75, .5, .1, 0]);
  assert.deepEqual([changed.bonnet, changed.lowBeam, changed.trunk, changed.charger], [1, 1, 1, 0]);
});

test('Plug state and current flow are independent. Missing reports show neither.', () => {
  for (const charging of ['unknown', 'unplugged', 'plugged', 'charging', 'done'] as const) {
    const pose = modelPose({ charging, trunkOpen: null });
    assert.equal(pose.charger, charging === 'unknown' ? undefined : Number(charging !== 'unplugged'));
    assert.equal(pose.charging, charging === 'unknown' ? undefined : Number(charging === 'charging'));
  }
});

test('Both colors accept free text and legacy plates retain their colors', () => {
  for (const kind of ['green', 'blue'] as const) {
    for (const text of ['酷', '我的车', 'Hi-小白 🚗', '1234567', '自由文字不限制位数', 'a.b_C 01']) {
      assert.ok(validPlate({ kind, text }));
    }
    assert.ok(!validPlate({ kind, text: '   ' }));
  }
  assert.deepEqual(legacyPlate('京A12345'), { kind: 'blue', text: '京A12345' });
  assert.deepEqual(legacyPlate('粤AD12345'), { kind: 'green', text: '粤AD12345' });
  assert.ok(!validPlate({ kind: 'image', image: 'https://example.org/test.png' }));
});

test('Custom backgrounds support legacy images, no caption and free text', () => {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  assert.ok(validPlate({ kind: 'image', image }));
  for (const text of ['', '随意 abc-01', '  ']) assert.ok(validPlate({ kind: 'image', image, text }));
  assert.ok(!validPlate({ kind: 'image', image: '', text: 'abc' }));
});
