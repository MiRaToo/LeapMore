import { Box3, type Group, Mesh, type PerspectiveCamera, Vector3 } from 'three';
import { sceneBounds } from './importedScene.ts';
import { tireProjection, type TireProjection, type TireView } from './tireView.ts';

// parseLocalScene centers the car on the ground with its nose along -X.
// Inspect only cached bounds of visible parts, once, at the normalized pose.
export function importedWheels(car: Group, size: Vector3): Vector3[] | null {
  const { x: length, y: height, z: width } = size;
  if (width < length * .24 || width > length * .72 || height < length * .14 || height > length * .72) return null;
  const nose = sceneBounds(car, true);
  const corners = Array.from({ length: 4 }, () => new Box3());
  const box = new Box3(), extent = new Vector3(), center = new Vector3();
  car.traverseVisible(node => {
    if (!(node instanceof Mesh) || !node.geometry.boundingBox) return;
    box.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
    if (box.min.y > height * .08) return;
    box.getSize(extent);
    // Tire-shaped parts, including unlabelled GLB meshes. Reject the floor,
    // full axles, body panels and anything too far from a wheel well.
    if (extent.x < length * .08 || extent.x > length * .24 || extent.z > width * .32 ||
        Math.abs(extent.y - extent.x) > extent.x * .25) return;
    box.getCenter(center);
    if (Math.abs(center.x) < length * .17 || Math.abs(center.x) > length * .44 || Math.abs(center.z) < width * .24) return;
    corners[(center.x < 0 ? 0 : 2) + (center.z > 0 ? 0 : 1)].union(box);
  });
  if (corners.every(corner => !corner.isEmpty())) {
    const points = corners.map(corner => corner.getCenter(new Vector3()));
    if ([0, 2].every(i => Math.abs(points[i].x - points[i + 1].x) < length * .04)) return points;
  }
  // Some exports merge the wheels into the body. Estimate a 60% wheelbase
  // only if the same bonnet check used for normalization confirms the nose.
  if (nose.isEmpty() || nose.getCenter(center).x > -length * .15) return null;
  return corners.map((_, i) => new Vector3((i < 2 ? -.3 : .3) * length, .08 * length, (i % 2 ? -.4 : .4) * width));
}

const direction = new Vector3(-.57, .21, .82);
const tilt = Math.acos(direction.y / direction.length());
const facing = Math.atan2(-direction.z, direction.x);

export function frameImported(camera: PerspectiveCamera, size: Vector3, width: number, height: number,
  home: boolean, rotation: number, view: TireView | undefined, progress: number) {
  // Bound every horizontal orientation, including a turn while in portrait.
  const radius = Math.hypot(size.x, size.z) / 2;
  const tangent = Math.tan(camera.fov * Math.PI / 360);
  const aspect = width / height;
  const distance = Math.max(radius / (.91 * aspect), (size.y * .5 + radius * .21) / (home ? .52 : .79)) / tangent;
  camera.position.copy(direction).multiplyScalar(distance);
  camera.position.y += size.y * .5;
  camera.lookAt(0, size.y * .5, 0);
  camera.near = .05;
  camera.far = distance * 2 + 10;
  camera.zoom = 1;
  let offset = home ? -.13 * height : 0;
  if (view && progress > 0) {
    const t = progress * progress * (3 - 2 * progress);
    const scale = Math.min(.96 * (view.bottom - view.top) / size.x, .39 * width / size.z);
    // Dolly back and zoom together for a near-orthographic top view. Pitch
    // around local X so looking straight down never hits lookAt's up singularity.
    camera.zoom += 5 * t;
    const topDistance = height / (2 * tangent * scale);
    const depth = ((1 - t) * distance * direction.length() + t * topDistance) * camera.zoom + t * size.y / 2;
    camera.rotateX(-tilt * t);
    camera.position.set(0, 0, depth).applyQuaternion(camera.quaternion);
    camera.position.y += size.y * .5;
    // Keep depth precision on small displays as the camera moves farther away.
    camera.near = Math.max(camera.near, depth - 2 * radius - size.y);
    camera.far = depth * 2 + 10;
    offset += ((height - view.top - view.bottom) / 2 - offset) * t;
    const delta = facing - rotation;
    rotation += Math.atan2(Math.sin(delta), Math.cos(delta)) * t;
  }
  camera.setViewOffset(width, height, 0, offset, width, height);
  return rotation;
}

// Call after render, when Three has updated both world matrices.
export function projectImportedWheels(camera: PerspectiveCamera, car: Group, wheels: Vector3[],
  height: number, view: TireView): TireProjection | null {
  const [fl, fr, rl, rr] = wheels.map(point => point.clone().applyMatrix4(car.matrixWorld).project(camera));
  const y = (a: Vector3, b: Vector3) => ((2 - a.y - b.y) * height / 4 - view.top) / (view.bottom - view.top);
  return tireProjection({
    left: (2 + fl.x + rl.x) / 4, right: (2 + fr.x + rr.x) / 4,
    front: y(fl, fr), rear: y(rl, rr),
  });
}
