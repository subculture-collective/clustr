import { Color, Matrix4, type PerspectiveCamera } from 'three';
import { DEFAULT_COLORS, type NodeData } from './InstancedNodeRenderer';

// Software WebGL spends most of a dense frame expanding GL_POINTS into
// fragments. Project the same centers directly into a reusable depth buffer
// during movement. WebGL remains authoritative for resting frames and picking.
export class MotionRaster {
  private matrix = new Matrix4();
  private bodies = new Float32Array(0);
  private colors = new Uint32Array(0);
  private depth = new Float32Array(0);
  private pixels = new Uint32Array(0);
  private image?: ImageData;
  private ctx: CanvasRenderingContext2D | null;
  readonly canvas = document.createElement('canvas');

  constructor(parent: HTMLElement) {
    this.canvas.className = 'absolute inset-0 h-full w-full pointer-events-none';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.hidden = true;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    parent.appendChild(this.canvas);
  }

  setData(nodes: NodeData[], scale: number) {
    const count = nodes.length >= 16000 ? nodes.length : 0;
    this.bodies = new Float32Array(count * 4);
    this.colors = new Uint32Array(count);
    const color = new Color();
    const rgba = new Uint8ClampedArray(this.colors.buffer);
    for (let i = 0; i < count; i++) {
      const n = nodes[i], j = i * 4;
      this.bodies[j] = n.x ?? 0;
      this.bodies[j + 1] = n.y ?? 0;
      this.bodies[j + 2] = n.z ?? 0;
      this.bodies[j + 3] = (n.size ?? 1) * scale;
      color.set(n.color ?? DEFAULT_COLORS[n.type] ?? DEFAULT_COLORS.default).convertLinearToSRGB();
      rgba[j] = color.r * 255;
      rgba[j + 1] = color.g * 255;
      rgba[j + 2] = color.b * 255;
      rgba[j + 3] = 255;
    }
  }

  render(camera: PerspectiveCamera, width: number, height: number, attenuate: boolean) {
    if (!this.ctx || !this.colors.length || !width || !height) return false;
    const scale = Math.min(1, Math.sqrt(600000 / (width * height)));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (!this.image || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.image = this.ctx.createImageData(w, h);
      this.pixels = new Uint32Array(this.image.data.buffer);
      this.depth = new Float32Array(w * h);
    }
    const { depth, pixels, bodies, colors } = this;
    pixels.fill(0xff100b08);
    depth.fill(Infinity);
    const m = this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    // Hoist viewport conversion out of the hot loop.
    const ax = m[0]*w*.5, bx = m[4]*w*.5, cx = m[8]*w*.5, tx = m[12]*w*.5;
    const ay = -m[1]*h*.5, by = -m[5]*h*.5, cy = -m[9]*h*.5, ty = -m[13]*h*.5;
    const az = m[3], bz = m[7], cz = m[11], tz = m[15];
    const focal = camera.projectionMatrix.elements[5] * h * .5;
    const { near, far } = camera;
    let i = 0;
    for (; i < colors.length; i++) {
      const j = i * 4, x = bodies[j], y = bodies[j + 1], z = bodies[j + 2];
      const d = az*x + bz*y + cz*z + tz;
      if (d < near || d > far) continue;
      const inv = 1 / d;
      const u = ((ax*x + bx*y + cx*z + tx) * inv + w * .5) | 0;
      const v = ((ay*x + by*y + cy*z + ty) * inv + h * .5) | 0;
      if (u < 0 || v < 0 || u >= w || v >= h) continue;
      const index = v * w + u;
      const size = focal * bodies[j + 3] * (attenuate ? inv : .001);
      if (size < 1) {
        if (d < depth[index]) {
          depth[index] = d;
          pixels[index] = colors[i];
        }
        continue;
      }
      const radius = Math.min(8, size | 0);
      for (let dy = -radius; dy <= radius; dy++) {
        if (v + dy < 0 || v + dy >= h) continue;
        const dx = Math.floor(Math.sqrt(radius * radius - dy * dy));
        const row = (v + dy) * w;
        const end = row + Math.min(w - 1, u + dx);
        for (let p = row + Math.max(0, u - dx); p <= end; p++) {
          if (d < depth[p]) {
            depth[p] = d;
            pixels[p] = colors[i];
          }
        }
      }
    }
    this.canvas.dataset.projected = String(i);
    this.ctx.putImageData(this.image, 0, 0);
    this.canvas.hidden = false;
    return true;
  }
}
