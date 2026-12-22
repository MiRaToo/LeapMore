import {
  Box3, Color, DoubleSide, Float32BufferAttribute, Group, LoadingManager, Material, Mesh, MeshPhysicalMaterial,
  MeshStandardMaterial, Object3D, PropertyBinding, Texture, TextureLoader, Vector3,
} from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { validateLocalGeometry } from '../../data/cloud/modelGeometry.ts';

type ModelFormat = 'fbx' | 'glb';
const paintColors = new WeakMap<Material, Color>();

// FBXLoader parses animation and video nodes even for a still. Hide those names
// on a private copy, preserving offsets and the user's original file verbatim.
function staticGeometry(format: ModelFormat, bytes: ArrayBuffer) {
  let copy: Uint8Array<ArrayBuffer> | undefined;
  validateLocalGeometry(format, bytes, (name, offset) => {
    if (name === 'Content' || name.startsWith('Animation')) {
      copy ??= new Uint8Array(bytes.slice(0));
      copy[offset] = 95; // Replace the first ASCII byte with "_" to keep all offsets unchanged.
    }
  });
  return copy?.buffer ?? bytes;
}

class GeometryOnlyTextures extends TextureLoader {
  override load() { return new Texture<HTMLImageElement>(); }
}

async function readScene(format: ModelFormat, bytes: ArrayBuffer) {
  const source = staticGeometry(format, bytes);
  const manager = new LoadingManager();
  const localImages = new Set<string>();
  manager.setURLModifier(url => {
    // Only GLTFLoader's transient in-memory image URLs can reach a loader.
    if (format === 'glb' && url.startsWith('blob:')) {
      localImages.add(url);
      return url;
    }
    throw Error('仅支持自包含的本地模型');
  });
  if (format === 'fbx') {
    manager.addHandler(/.*/, new GeometryOnlyTextures(manager));
    return new FBXLoader(manager).parse(source, '');
  }
  const loader = new GLTFLoader(manager);
  loader.register(parser => {
    const json = parser.json;
    json.scenes = [json.scenes[json.scene ?? 0]];
    json.scene = 0;
    json.animations = [];
    json.cameras = [];
    for (const node of json.nodes ?? []) {
      delete node.camera;
      if (node.extensions) delete node.extensions.KHR_lights_punctual;
    }
    return { name: 'LocalStaticVehicle' };
  });
  try {
    return (await loader.parseAsync(source, '')).scene;
  } finally {
    // GLTFLoader revokes URLs after successful decoding. Cover failures, too.
    for (const url of localImages) URL.revokeObjectURL(url);
  }
}

// The configuration and the FBX may name the root differently. Match the
// relative path first; fall back to a part name only when the CSV is unambiguous.
function applyVisibility(root: Group, config: string) {
  const rows = config.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = rows.shift()?.toLowerCase().split(',').map(part => part.trim()) ?? [];
  const [name, path, active] = ['name', 'path', 'active'].map(field => header.indexOf(field));
  if (name < 0 || path < 0 || active < 0) return;
  const paths = new Map<string, boolean>();
  const names = new Map<string, boolean | null>();
  for (const line of rows) {
    const row = line.split(',').map(part => part.trim().replace(/^"|"$/g, ''));
    if (!row[name] || !/^(true|false|0|1)$/i.test(row[active])) continue;
    const enabled = /^(true|1)$/i.test(row[active]);
    const label = PropertyBinding.sanitizeNodeName(row[name]);
    names.set(label, names.has(label) && names.get(label) !== enabled ? null : enabled);
    if (row[path]) paths.set(row[path].split('/').slice(1).map(PropertyBinding.sanitizeNodeName).join('/'), enabled);
  }
  function visit(node: Object3D, relative: string) {
    if ((paths.get(relative) ?? names.get(node.name)) === false) node.visible = false;
    for (const child of node.children) visit(child, relative + '/' + child.name);
  }
  for (const child of root.children) visit(child, child.name);
}

const bodyPaint = /c(ar|oach)(body)?paint|body(color|paint)|paint(body|car)|exteriorpaint|车漆|^(m)?(body|paint)$/i;
const protectedPart = /wheel|glass|tyre|tire|window|rim|light|lamp|license|chrome|interior|rubber|mirror|trim|seat|轮毂|轮胎|玻璃/i;

function isPaint(material: Material, mesh: Mesh) {
  const key = material.name.replace(/[\s_.-]/g, '');
  return !protectedPart.test(key) && !protectedPart.test(mesh.name) &&
    (bodyPaint.test(key) || !key && /^(body|carpaint|exterior)$/i.test(mesh.name));
}

function finish(name: string, color: number | Color, metalness: number, roughness: number) {
  const material = new MeshStandardMaterial({ color, metalness, roughness, side: DoubleSide });
  material.name = name;
  return material;
}

// Some factory FBXs use a single wheel material with a separate packed texture.
// Separate the tire and alloy by the rim radius on circular meshes only.
function wheelFinish(mesh: Mesh, name: string) {
  const geometry = mesh.geometry;
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox!;
  const center = bounds.getCenter(new Vector3()).toArray();
  const size = bounds.getSize(new Vector3()).toArray();
  const [a, b, axle] = [0, 1, 2].sort((i, j) => size[j] - size[i]);
  if (size[b] < .9 * size[a] || size[axle] > .6 * size[a]) return finish(name, 0x252831, .2, .47);
  const position = geometry.attributes.position;
  const colors = new Float32Array(position.count * 3);
  const tire = new Color(0x1c2026), alloy = new Color(0xbec5cd), inset = new Color(0x363c45);
  for (let i = 0; i < position.count; i++) {
    const component = (axis: number) => (position.getComponent(i, axis) - center[axis]) * 2 / size[axis];
    const radius = Math.hypot(component(a), component(b));
    const color = radius > .74 ? tire : Math.abs(component(axle)) > .74 ? alloy : inset;
    color.toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  const material = finish(name, 0xffffff, .52, .37);
  material.vertexColors = true;
  return material;
}

function fbxMaterial(source: Material, mesh: Mesh, paint: boolean): MeshStandardMaterial {
  const name = source.name;
  const key = name.replace(/[\s_.-]/g, '').toLowerCase();
  if (paint) {
    const material = new MeshPhysicalMaterial({
      color: 'color' in source && source.color instanceof Color && source.color.getHex() ? source.color : 0xa8afb7,
      metalness: .48, roughness: .28, clearcoat: .74, clearcoatRoughness: .19, side: DoubleSide,
    });
    material.name = name;
    return material;
  }
  if (/tril|tire|tyre|wheel|轮胎/.test(key)) return wheelFinish(mesh, name);
  if (/lightglass|glasslight|lens/.test(key)) {
    const lens = finish(name, 0xb5cad7, .15, .13);
    lens.transparent = true;
    lens.opacity = .32;
    lens.depthWrite = false;
    return lens;
  }
  if (/red|stoplight|taillight/.test(key)) return finish(name, 0xb41723, .22, .23);
  if (/glass|window|windshield|玻璃/.test(key)) return finish(name, 0x15222e, .54, .14);
  if (/chrome|mirror|aluminium|alloy|rim|silver|metal/.test(key)) return finish(name, 0xc9d0d6, .91, .21);
  if (/light|beam|lamp|glow/.test(key)) {
    const light = finish(name, 0xe2f3ff, .42, .23);
    light.emissive.setHex(0xaac5d5);
    return light;
  }
  if (/license|plate/.test(key)) return finish(name, 0x394756, .21, .34);
  if (/jetblack|piano/.test(key)) return finish(name, 0x10141b, .28, .21);
  const color = 'color' in source && source.color instanceof Color && source.color.getHex() ? source.color : 0x25282c;
  return finish(name, color, .12, .51);
}

export function applyLocalPaint(root: Group, paint: string) {
  const color = /^#?[\da-f]{6}$/i.test(paint) ? new Color('#' + paint.replace('#', '')) : undefined;
  root.traverseVisible(node => {
    if (!(node instanceof Mesh)) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      const original = paintColors.get(material);
      if (original) material.color.copy(color ?? original);
    }
  });
}

export function disposeLocalScene(root: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const geometries = new Set<Mesh['geometry']>();
  root.traverse(node => {
    const mesh = node as Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (mesh.material) {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material);
    }
    if ('skeleton' in mesh) (mesh.skeleton as { dispose: () => void })?.dispose();
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const item of Object.values(material)) if (item instanceof Texture) textures.add(item);
    material.dispose();
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) texture.image.close();
    texture.dispose();
  }
  root.removeFromParent();
  root.clear();
}

function configureMeshes(group: Group, format: ModelFormat) {
  let vertices = 0;
  group.traverseVisible(node => {
    if (!(node instanceof Mesh)) {
      if ('geometry' in node || 'isLight' in node || 'isCamera' in node) node.visible = false;
      return;
    }
    const geometry = node.geometry;
    const materials: Material[] = Array.isArray(node.material) ? node.material : [node.material];
    if (materials.every(m => /interactive|hotspot|collider/i.test(m.name))) {
      node.visible = false;
      return;
    }
    if (!geometry.attributes.position) throw Error('模型缺少顶点');
    vertices += Math.max(geometry.attributes.position.count, geometry.index?.count ?? 0);
    if (vertices > 4_000_000) throw Error('模型顶点过多');
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const models = materials.map(source => {
      const paint = isPaint(source, node);
      // A material can be shared between a panel and a non-painted part.
      const material = format === 'fbx' ? fbxMaterial(source, node, paint) : paint ? source.clone() : source;
      if (paint && 'color' in material && material.color instanceof Color) paintColors.set(material, material.color.clone());
      return material;
    });
    node.material = Array.isArray(node.material) ? models : models[0];
  });
  if (!vertices) throw Error('没有可显示的车身');
}

// Box3.setFromObject also includes hidden trim variants. Use only rendered parts.
export function sceneBounds(root: Group, front = false) {
  root.updateMatrixWorld(true);
  const bounds = new Box3();
  const part = new Box3();
  root.traverseVisible(node => {
    if (!(node instanceof Mesh) || (front && !/bonnet|headlight|hood|前盖|引擎盖/i.test(node.name))) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    part.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
    bounds.union(part);
  });
  return bounds;
}

export async function parseLocalScene(format: ModelFormat, bytes: ArrayBuffer, config?: string): Promise<Group> {
  const model = await readScene(format, bytes);
  const root = new Group();
  const orient = new Group();
  root.add(orient);
  orient.add(model);
  try {
    if (config) applyVisibility(model, config);
    configureMeshes(model, format);
    let bounds = sceneBounds(root);
    const size = bounds.getSize(new Vector3());
    if (size.y > Math.max(size.x, size.z)) orient.rotateX(-Math.PI / 2);
    const up = new Vector3(0, 1, 0);
    if (Math.max(size.y, size.z) > size.x) orient.rotateOnWorldAxis(up, -Math.PI / 2);
    bounds = sceneBounds(root);
    const bonnet = sceneBounds(root, true);
    if (!bonnet.isEmpty() && bonnet.getCenter(new Vector3()).x > bounds.getCenter(new Vector3()).x) {
      orient.rotateOnWorldAxis(up, Math.PI);
      bounds = sceneBounds(root);
    }
    const center = bounds.getCenter(new Vector3());
    const length = bounds.getSize(size).x;
    if (!Number.isFinite(center.lengthSq() + length) || length <= 0) throw Error('模型尺寸无效');
    const scale = 4.8 / length;
    orient.scale.setScalar(scale);
    orient.position.set(-center.x, -bounds.min.y, -center.z).multiplyScalar(scale);
    root.updateMatrixWorld(true);
    return root;
  } catch (error) {
    disposeLocalScene(root);
    throw error;
  }
}
