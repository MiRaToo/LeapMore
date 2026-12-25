import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, CylinderGeometry, Group, Mesh, PerspectiveCamera, Vector3 } from 'three';
import { sceneBounds } from '../src/features/appearance/importedScene.ts';
import { importedRollers } from '../src/features/appearance/importedDrive.ts';
import { frameImported, importedWheels, projectImportedWheels } from '../src/features/appearance/importedTireView.ts';

function fixture() {
  const car = new Group();
  const body = new Mesh(new BoxGeometry(4.8, 1.4, 1.9));
  body.position.y = 1;
  car.add(body);
  const axles = new Group();
  axles.position.y = .35;
  for (const x of [-1.52, 1.43]) for (const z of [-.8, .8]) {
    const wheel = new Mesh(new CylinderGeometry(.35, .35, .22, 32));
    wheel.rotation.x = Math.PI / 2;
    wheel.position.set(x, 0, z);
    axles.add(wheel);
  }
  car.add(axles);
  const size = sceneBounds(car).getSize(new Vector3());
  const camera = new PerspectiveCamera(24, 1, .05, 80);
  return { car, camera, size, axles };
}

function near(value: number, expected: number) {
  assert.ok(Math.abs(value - expected) < 1e-9, value + ' != ' + expected);
}

test('Local wheels roll about their own axle without moving the body or guessing missing wheels', () => {
  const { car, axles, size } = fixture();
  const centers = importedWheels(car, size);
  const rollers = importedRollers(car, centers);
  assert.equal(rollers.length, 4);
  const body = car.children[0].matrixWorld.clone();
  const before = axles.children.map(node => node.matrixWorld.clone());
  for (const roll of rollers) roll(.35 * Math.PI / 2);
  car.updateMatrixWorld();
  assert.ok(car.children[0].matrixWorld.equals(body));
  axles.children.forEach((wheel, i) => {
    const p = new Vector3().setFromMatrixPosition(before[i]);
    near(wheel.getWorldPosition(new Vector3()).distanceTo(p), 0);
    const top = p.clone().add(new Vector3(0, .35, 0)).applyMatrix4(before[i].invert()).applyMatrix4(wheel.matrixWorld);
    assert.ok(Math.abs(top.x - (p.x - .35)) < 1e-6);
  });
  axles.children[0].visible = false;
  assert.equal(importedRollers(car, centers).length, 0);
});

test('Local tire view follows actual unnamed axles and the CSS viewport from every initial yaw', () => {
  const { car, size, camera } = fixture();
  const wheels = importedWheels(car, size);
  assert.ok(wheels);
  assert.deepEqual(wheels.map(p => p.x), [-1.52, -1.52, 1.43, 1.43]);
  for (const angle of [-5.8, -.32, 0, Math.PI / 2, 3.8]) {
    for (const [width, height, top, bottom] of [[390, 390, 147, 306], [390, 540, 130, 430], [844, 390, 70, 287], [320, 540, 95, 495]]) {
      const view = { top, bottom };
      car.rotation.y = frameImported(camera, size, width, height, true, angle, view, 1);
      car.updateMatrixWorld();
      camera.updateMatrixWorld();
      const project = (x: number, y: number, z: number) => {
        const p = new Vector3(x, y, z).applyMatrix4(car.matrixWorld).project(camera);
        return { x: (p.x + 1) / 2, y: ((1 - p.y) * height / 2 - top) / (bottom - top) };
      };
      near(camera.getWorldDirection(new Vector3()).y, -1);
      assert.ok(camera.near > camera.position.y / 2 && camera.near < camera.position.y - size.y);
      const front = project(-size.x / 2, .3, 0), rear = project(size.x / 2, .3, 0);
      near(front.x, .5);
      near((front.y + rear.y) / 2, .5);
      const span = rear.y - front.y;
      const breadth = project(0, size.y, -size.z / 2).x - project(0, size.y, size.z / 2).x;
      assert.ok(breadth <= .39000001 && span > 0 && span <= .96);
      if (breadth < .389) assert.ok(span >= .93);
      else near(breadth, .39);
      const axles = projectImportedWheels(camera, car, wheels, height, view);
      assert.ok(axles);
      const fl = project(-1.52, .35, .8), rr = project(1.43, .35, -.8);
      near(axles.left, fl.x);
      near(axles.front, fl.y);
      near(axles.right, rr.x);
      near(axles.rear, rr.y);
    }
  }
});

test('Interrupting and reversing a local tire turn retraces each pose and restores the exact home camera', () => {
  const { camera, size } = fixture();
  const view = { top: 90, bottom: 402 };
  const rotation = 4.37;
  function pose(progress: number, viewport?: typeof view) {
    const yaw = frameImported(camera, size, 390, 510, true, rotation, viewport, progress);
    camera.updateMatrixWorld();
    return [yaw, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements];
  }
  const start = pose(0);
  const path = [0, .1, .25, .5, .7, .9, 1];
  const steps = path.map(p => pose(p, view));
  for (const i of [4, 3, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0]) {
    const state = pose(path[i], view);
    assert.deepEqual(state, steps[i]);
    assert.ok(Math.abs(state[0] - rotation) < Math.PI);
  }
  assert.deepEqual(pose(0, view), start);
});

test('Hidden wheels and ambiguous meshes fall back unless the normalized bonnet confirms forward', () => {
  const { car, size, axles } = fixture();
  axles.visible = false;
  assert.equal(importedWheels(car, size), null);
  const nose = new Mesh(new BoxGeometry(1, .1, 1.4));
  nose.name = 'Hood';
  nose.position.set(-1.7, .85, 0);
  car.add(nose);
  const estimated = importedWheels(car, size);
  assert.ok(estimated);
  near(estimated[2].x - estimated[0].x, size.x * .6);
  nose.position.x = 1.7;
  assert.equal(importedWheels(car, size), null);
  assert.equal(importedWheels(car, new Vector3(4.8, 0, 1.9)), null);
});
