import assert from 'node:assert/strict';
import test from 'node:test';
import { modelPose, validPlate, normalizePlate } from '../src/features/appearance/modelParts.ts';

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

test('Display plates support both lengths without accepting arbitrary text', () => {
  for (const plate of ['京a·12345', '粤B D12345']) assert.ok(validPlate(normalizePlate(plate)));
  for (const plate of ['京123456', '京A1234567', '京A<script>', '']) assert.equal(validPlate(plate), false);
});
