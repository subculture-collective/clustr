import * as THREE from 'three';
import { Octree, type OctreeItem } from '../spatial/Octree';

export interface NodeData {
  id: string;
  type: 'subreddit' | 'user' | 'post' | 'comment' | string;
  x?: number;
  y?: number;
  z?: number;
  size?: number;
  color?: string;
}

export interface InstancedNodeRendererConfig {
  maxNodes?: number;
  nodeRelSize?: number;
  sizeAttenuation?: boolean;
}

export const DEFAULT_COLORS: Record<string, THREE.Color> = {
  community: new THREE.Color('#b6ff62'),
  subreddit: new THREE.Color('#78d6b0'),
  user: new THREE.Color('#69a7d8'),
  post: new THREE.Color('#e6bd72'),
  comment: new THREE.Color('#d47e96'),
  default: new THREE.Color('#d8e7e3'),
};

type Batch = {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> | THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  bodies: THREE.BufferAttribute;
  colors: THREE.BufferAttribute;
};
type Slot = { batch: Batch; index: number };
type Point = { x: number; y: number; z: number };

// A unit disc in view space costs two triangles regardless of its apparent size.
// Three supplies the matrix uniforms and the output color-space conversion.
function bodyMaterial(points = false) {
  return new THREE.ShaderMaterial({
    defines: points ? { POINT_SPRITES: 1 } : {},
    uniforms: { focusBody: { value: new THREE.Vector4(0, 0, 0, 0) }, attenuate: { value: true }, viewportHeight: { value: 1 } },
    vertexShader: `
      attribute vec4 body;
      attribute vec3 tint;
      uniform vec4 focusBody;
      uniform bool attenuate;
      uniform float viewportHeight;
      varying float emphasis;
      varying vec2 disc;
      varying vec3 pigment;
      void main() {
        vec4 center = modelViewMatrix * vec4(body.xyz, 1.);
        float radius = body.w * (attenuate ? 1. : -center.z / 1000.);
        emphasis = focusBody.w > 0. && all(equal(body.xyz, focusBody.xyz)) ? 1. : 0.;
        radius *= 1. + emphasis * .38;
        #ifdef POINT_SPRITES
          gl_PointSize = max(1., viewportHeight * projectionMatrix[1][1] * radius / -center.z);
        #else
          center.xy += position.xy * radius;
        #endif
        gl_Position = projectionMatrix * center;
        disc = position.xy;
        pigment = tint * (focusBody.w > 0. && emphasis == 0. ? .33 : 1.);
      }`,
    fragmentShader: `
      varying float emphasis;
      varying vec2 disc;
      varying vec3 pigment;
      void main() {
        #ifdef POINT_SPRITES
          vec2 uv = vec2(gl_PointCoord.x, 1. - gl_PointCoord.y) * 2. - 1.;
        #else
          vec2 uv = disc;
        #endif
        float r2 = dot(uv, uv);
        if (r2 > 1.) discard;
        vec3 normal = vec3(uv, sqrt(max(0., 1. - r2)));
        float light = .62 + .48 * max(0., dot(normal, vec3(-.4,.5,.76)));
        gl_FragColor = vec4(pigment * light + vec3(.13 * pow(r2, 5.)), 1.);
        if (emphasis > .5 && r2 > .60) gl_FragColor.rgb = vec3(.83, 1., .6);
        #include <colorspace_fragment>
      }`,
  });
}

export class InstancedNodeRenderer {
  private batches = new Map<string, Batch>();
  private slots = new Map<string, OctreeItem<Slot>>();
  private tree = new Octree<Slot>();
  private material = bodyMaterial();
  private pointMaterial = bodyMaterial(true);
  private camera?: THREE.Camera;
  private scene: THREE.Scene;
  private maxNodes: number;
  private nodeRelSize: number;
  private maxRadius = 0;

  constructor(scene: THREE.Scene, config: InstancedNodeRendererConfig = {}) {
    this.scene = scene;
    this.maxNodes = config.maxNodes ?? 100000;
    this.nodeRelSize = config.nodeRelSize ?? 4;
    this.setSizeAttenuation(config.sizeAttenuation ?? true);
  }

  private remove(type: string, batch: Batch) {
    this.scene.remove(batch.mesh);
    batch.mesh.geometry.dispose();
    this.batches.delete(type);
  }

  private reserve(type: string, count: number): Batch {
    const previous = this.batches.get(type);
    if (previous && previous.bodies.count >= count) return previous;
    if (previous) this.remove(type, previous);
    const capacity = THREE.MathUtils.ceilPowerOfTwo(count);
    // Dense fields use a single vertex per body. Keep unrestricted quads
    // for smaller neighborhoods where individual bodies fill the viewport.
    const dense = capacity >= 8192;
    const Attribute = dense ? THREE.BufferAttribute : THREE.InstancedBufferAttribute;
    const bodies = new Attribute(new Float32Array(capacity * 4), 4);
    const colors = new Attribute(new Uint8Array(capacity * 3), 3, true);
    let mesh: Batch['mesh'];
    if (dense) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', bodies);
      mesh = new THREE.Points(geometry, this.pointMaterial);
    } else {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([
        -1,-1,0, 1,-1,0, 1,1,0, -1,1,0,
      ], 3));
      mesh = new THREE.Mesh(geometry, this.material);
    }
    mesh.geometry.setAttribute('body', bodies);
    mesh.geometry.setAttribute('tint', colors);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const batch = { mesh, bodies, colors };
    this.batches.set(type, batch);
    return batch;
  }

  setNodeData(nodes: NodeData[]) {
    this.slots.clear();
    this.maxRadius = 0;
    const groups = new Map<string, NodeData[]>();
    for (const node of nodes) {
      const type = node.type || 'default';
      let group = groups.get(type);
      if (!group) groups.set(type, group = []);
      if (group.length < this.maxNodes) group.push(node);
    }
    for (const [type, batch] of this.batches) {
      if (!groups.has(type)) this.remove(type, batch);
    }
    const color = new THREE.Color();
    for (const [type, group] of groups) {
      const batch = this.reserve(type, group.length);
      const { mesh, bodies, colors } = batch;
      if (mesh instanceof THREE.Points) mesh.geometry.setDrawRange(0, group.length);
      else mesh.geometry.instanceCount = group.length;
      group.forEach((node, index) => {
        const position = new THREE.Vector3(node.x, node.y, node.z);
        const radius = (node.size ?? 1) * this.nodeRelSize;
        this.maxRadius = Math.max(this.maxRadius, radius);
        bodies.setXYZW(index, position.x, position.y, position.z, radius);
        color.set(node.color || DEFAULT_COLORS[type] || DEFAULT_COLORS.default);
        colors.setXYZ(index, color.r, color.g, color.b);
        this.slots.set(node.id, { id: node.id, position, data: { batch, index } });
      });
      for (const attribute of [bodies, colors]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, group.length * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    }
    this.tree.build(Array.from(this.slots.values()));
  }

  updatePositions(positions: Map<string, Point>) {
    const changed = new Set<Batch>();
    for (const [id, point] of positions) {
      const item = this.slots.get(id);
      if (!item) continue;
      const { batch, index } = item.data;
      item.position.copy(point);
      batch.bodies.setXYZ(index, point.x, point.y, point.z);
      changed.add(batch);
    }
    for (const batch of changed) batch.bodies.needsUpdate = true;
    if (changed.size) this.tree.build(Array.from(this.slots.values()));
  }

  updateColors(colors: Map<string, string | THREE.Color>) {
    const color = new THREE.Color();
    for (const [id, value] of colors) {
      const slot = this.slots.get(id)?.data;
      if (!slot) continue;
      color.set(value);
      slot.batch.colors.setXYZ(slot.index, color.r, color.g, color.b);
      slot.batch.colors.needsUpdate = true;
    }
  }

  updateSizes(sizes: Map<string, number>) {
    for (const [id, size] of sizes) {
      const slot = this.slots.get(id)?.data;
      if (!slot) continue;
      const radius = size * this.nodeRelSize;
      this.maxRadius = Math.max(this.maxRadius, radius);
      slot.batch.bodies.setW(slot.index, radius);
      slot.batch.bodies.needsUpdate = true;
    }
  }

  raycast({ ray, near, far }: THREE.Raycaster): string | null {
    const normal = this.camera?.getWorldDirection(new THREE.Vector3()) ?? ray.direction;
    const cosine = normal.dot(ray.direction);
    if (cosine <= 0) return null;
    const offset = new THREE.Vector3();
    const fixed = !this.material.uniforms.attenuate.value;
    const depthLimit = Math.min(far, this.camera instanceof THREE.PerspectiveCamera ? this.camera.far : Infinity);
    let nearest = depthLimit / cosine;
    let hit: string | null = null;
    // Intersect exactly the camera-facing discs drawn by the vertex shader.
    this.tree.visitRay(ray, this.maxRadius * (fixed ? depthLimit / 1000 : 1), item => {
      offset.subVectors(item.position, ray.origin);
      const depth = offset.dot(normal);
      const distance = depth / cosine;
      if (distance < near || distance > nearest || distance > far) return;
      const { batch, index } = item.data;
      const radius = batch.bodies.getW(index) * (fixed ? depth / 1000 : 1);
      if (offset.addScaledVector(ray.direction, -distance).lengthSq() <= radius * radius) {
        nearest = distance;
        hit = item.id;
      }
    });
    return hit;
  }

  queryFrustum(camera: THREE.Camera) {
    camera.updateMatrixWorld();
    const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    return this.tree.queryFrustum(new THREE.Frustum().setFromProjectionMatrix(matrix)).map(item => item.id);
  }

  getNodePosition(id: string): Point | null {
    const p = this.slots.get(id)?.position;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  }

  highlight(p: Point | null) {
    for (const material of [this.material, this.pointMaterial]) {
      material.uniforms.focusBody.value.set(p?.x ?? 0, p?.y ?? 0, p?.z ?? 0, p ? 1 : 0);
    }
  }

  setCamera(camera: THREE.Camera) { this.camera = camera; }
  setNodeRelSize(size: number) { this.nodeRelSize = size; }
  setViewportHeight(pixels: number) { this.pointMaterial.uniforms.viewportHeight.value = pixels; }
  setSizeAttenuation(enabled: boolean) {
    this.material.uniforms.attenuate.value = enabled;
    this.pointMaterial.uniforms.attenuate.value = enabled;
  }
  /** Compatibility with clients that explicitly refresh camera transforms. */
  updateCameraPosition() { this.camera?.updateWorldMatrix(true, false); }

  dispose() {
    for (const [type, batch] of this.batches) this.remove(type, batch);
    this.material.dispose();
    this.pointMaterial.dispose();
    this.tree.clear();
    this.slots.clear();
  }

  getStats() {
    return { totalNodes: this.slots.size, drawCalls: this.batches.size, types: [...this.batches.keys()] };
  }
}
