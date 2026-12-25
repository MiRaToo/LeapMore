import { Box3, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, PlaneGeometry,
  RepeatWrapping, ShaderMaterial, Vector3 } from 'three';

// Run once at the normalized pose (front = -X). An estimated tire position
// alone cannot authorize moving a mesh. Require four separate round tires.
export function importedRollers(car: Group, centers: Vector3[] | null) {
  if (!centers || centers.length !== 4 || centers.some(p => !(p.y > .2 && p.y < .6))) return [];
  const box = new Box3(), size = new Vector3(), center = new Vector3();
  const tires = new Set<number>();
  const parts: ((metres: number) => void)[] = [];
  car.traverseVisible(mesh => {
    if (!(mesh instanceof Mesh) || mesh.children.length || !mesh.parent || !mesh.geometry.boundingBox ||
        /brake|caliper|卡钳|刹车/i.test(mesh.name)) return;
    box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
    box.getCenter(center);
    box.getSize(size);
    const i = centers.findIndex(p => Math.hypot(p.x - center.x, p.y - center.y) < p.y * .12 &&
      Math.abs(p.z - center.z) < .17);
    if (i < 0) return;
    const p = centers[i], radius = p.y;
    if (size.z > .46 || size.x < radius || size.x > 2.25 * radius || Math.abs(size.x - size.y) > size.x * .16) return;
    if (box.min.y < radius * .14) tires.add(i);
    // Work in car space, including mirrored and scaled parents. Rebuild from
    // the bind pose to keep the center fixed even for off-center mesh origins.
    const pivot = new Matrix4().makeTranslation(p.x, p.y, p.z);
    const local = mesh.parent.matrixWorld.clone().invert().multiply(pivot);
    const bind = pivot.invert().multiply(mesh.matrixWorld);
    const turn = new Matrix4();
    parts.push(metres => {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(local).multiply(turn.makeRotationZ(metres / radius)).multiply(bind);
      mesh.matrixWorldNeedsUpdate = true;
    });
  });
  return tires.size === 4 ? parts : [];
}

// Imported vehicles use a transparent stage without an SDK ground shader.
// Draw both dashed edges in one pass, inside the same rotating frame as the car.
export function importedRoad(width: number) {
  // The backdrop is a still panorama. Move a tiled, mipmapped surface in
  // front of it so the horizon and the contact shadow stay fixed.
  const pixels = new Uint8Array(128 * 128 * 4);
  let seed = 42;
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const grit = new DataTexture(pixels, 128, 128);
  grit.wrapS = grit.wrapT = RepeatWrapping;
  grit.generateMipmaps = true;
  grit.minFilter = LinearMipmapLinearFilter;
  grit.magFilter = LinearFilter;
  grit.needsUpdate = true;
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { lane: { value: Math.min(2.1, Math.max(1.55, width / 2 + .78)) },
      offset: { value: 0 }, grit: { value: grit } },
    vertexShader: `varying vec2 ground;
      void main(){
        ground=position.xy;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `varying vec2 ground;
      uniform float lane,offset;
      uniform sampler2D grit;
      void main(){
        float edge=abs(abs(ground.y)-lane);
        float aa=clamp(fwidth(edge),.008,.10);
        float line=1.-smoothstep(.085-aa,.085+aa,edge);
        vec2 uv=vec2(ground.x-offset,ground.y*1.5);
        float gap=abs(mod(uv.x,2.4)-1.2);
        float blur=clamp(fwidth(ground.x),.025,.26);
        float dash=1.-smoothstep(.70-blur,.70+blur,gap);
        float fade=1.-smoothstep(3.3,8.5,length(ground));
        float grain=.6*texture2D(grit,uv/9.6).r+.4*texture2D(grit,uv/38.4).r;
        float paint=line*(.08+.92*dash);
        float surface=.21*(1.-smoothstep(lane+.25,4.,abs(ground.y)));
        float alpha=paint+(1.-paint)*surface;
        float color=mix(grain*.85,1.,paint/max(alpha,.001));
        gl_FragColor=vec4(vec3(color),fade*alpha);
      }`,
  });
  material.addEventListener('dispose', () => grit.dispose());
  const road = new Mesh(new PlaneGeometry(17, 8), material);
  road.rotation.x = -Math.PI / 2;
  return road;
}
