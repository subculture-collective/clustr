import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { MotionRaster } from './MotionRaster';

describe('software motion rendering', () => {
  afterEach(() => vi.restoreAllMocks());

  it('projects all centers, depth tests overlaps, clips behind the eye and reuses pixels', () => {
    const createImageData = vi.fn((w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }));
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ createImageData, putImageData } as unknown as CanvasRenderingContext2D);
    const raster = new MotionRaster(document.createElement('div'));
    const camera = new PerspectiveCamera(90, 1, 1, 100);
    const nodes = Array.from({ length: 16000 }, (_, i) => ({
      id: String(i), type: 'user', x: 0, y: 0, z: i === 0 ? -5 : i === 1 ? -7 : 2,
      color: i === 0 ? '#ff0000' : '#00ff00',
    }));
    raster.setData(nodes, 1);
    expect(raster.render(camera, 50, 50, true)).toBe(true);
    const { data } = putImageData.mock.calls[0][0];
    const center = (25 * 50 + 25) * 4;
    expect([...data.slice(center, center + 4)]).toEqual([255, 0, 0, 255]);
    expect(raster.canvas.dataset.projected).toBe('16000');
    camera.position.x = 20;
    camera.updateMatrixWorld();
    raster.render(camera, 50, 50, true);
    expect(data[center]).not.toBe(255);
    expect(createImageData).toHaveBeenCalledTimes(1);
    raster.setData([], 1);
    expect(raster.render(camera, 50, 50, true)).toBe(false);
  });
});
