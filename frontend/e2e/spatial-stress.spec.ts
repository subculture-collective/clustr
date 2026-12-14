import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// VITE_MAX_RENDER_NODES=100000 npx playwright test spatial-stress --config=playwright.production.config.ts
const samples = Number(process.env.CLUSTR_STRESS_FRAMES ?? 120);
const count = Number(process.env.CLUSTR_STRESS_COUNT ?? 100000);
test(`${count} resident nodes during camera motion`, async ({ page }) => {
  test.skip(Number(process.env.VITE_MAX_RENDER_NODES) < count || !process.env.VITE_MAX_RENDER_NODES);
  test.setTimeout(120000);
  await page.addInitScript(full => {
    if (full) localStorage.setItem("enableAdaptiveLOD", "false");
    localStorage.setItem('clustr-oriented', 'true');
    const stats = { calls: 0, instances: 0, raster: 0 };
    Object.assign(window, { graphStats: stats });
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function(...args) {
      if (this.canvas.dataset.projected && this.canvas.closest('[role="application"]')) {
        stats.raster++;
        stats.instances += Number(this.canvas.dataset.projected);
      }
      return Reflect.apply(put, this, args);
    };
    const gl = WebGL2RenderingContext.prototype;
    for (const name of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced'] as const) {
      const original = gl[name];
      Object.defineProperty(gl, name, { value: function(this: WebGL2RenderingContext, ...args: number[]) {
        if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('[role="application"]')) {
          stats.calls++;
          if (name === 'drawArrays' && args[0] === this.POINTS) stats.instances += args[2];
        }
        return Reflect.apply(original, this, args);
      }});
    }
  }, process.env.CLUSTR_FULL_DETAIL === '1');
  // Optional replay of anonymous {id,type,val,x,y,z} records from a pinned catalog.
  const nodes = process.env.CLUSTR_STRESS_POSITIONS
    ? JSON.parse(readFileSync(process.env.CLUSTR_STRESS_POSITIONS, 'utf8'))
    : Array.from({ length: count }, (_, i) => ({
    id: i.toString(36), type: 'subreddit', val: 1 + i % 73,
    x: (i * 7919 % 10007) - 5000, y: (i * 3571 % 10009) - 5000, z: (i * 1619 % 10037) - 5000,
  }));
  await page.route('**/api/graph/manifest**', route => route.fulfill({ json: { revision_id: 'stress' } }));
  await page.route('**/api/graph/overview**', route => route.fulfill({ json: { revision_id: 'stress', nodes, links: [] } }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  const graph = page.getByRole('application');
  await expect(graph).toHaveAttribute('data-visible-node-count', String(count), { timeout: 60000 });
  const result = await graph.evaluate(async (root, frames) => {
    const stats = (window as unknown as {graphStats: {calls: number; instances: number; raster: number}}).graphStats;
    const canvas = root.querySelector('canvas')!;
    const gl = canvas.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const intervals: number[] = [];
    let maxCalls = 0;
    let rasterFrames = 0;
    let minNodes = Infinity;
    let last = await frame();
    for (let i = 0; i < frames + 15; i++) {
      stats.calls = 0;
      stats.instances = 0;
      stats.raster = 0;
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: i % 24 < 12 ? -30 : 30, cancelable: true }));
      const now = await frame();
      if (i >= 15) {
        rasterFrames += stats.raster;
        minNodes = Math.min(minNodes, stats.instances);
        intervals.push(now - last);
        maxCalls = Math.max(maxCalls, stats.calls);
      }
      last = now;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
    const settledCalls = stats.calls;
    const restored = !root.querySelector('canvas[data-projected]:not([hidden])');
    stats.calls = 0;
    stats.raster = 0;
    await new Promise(resolve => setTimeout(resolve, 500));
    intervals.sort((a,b) => a-b);
    return { gpu, restored, settledCalls, rasterFrames, samples: intervals.length, minNodes, maxCalls, idleCalls: stats.calls + stats.raster,
      fps: 1000 * intervals.length / intervals.reduce((a,b) => a+b, 0),
      p95: intervals[Math.floor(intervals.length * .95)] };
  }, samples);
  console.log(JSON.stringify(result));
  expect(errors).toEqual([]);
  expect(result.restored).toBe(true);
  expect(result.minNodes).toBe(count);
  expect(result.samples).toBe(samples);
  expect(result.settledCalls).toBeGreaterThan(0);
  expect(result.maxCalls).toBeLessThan(30);
  expect(result.idleCalls).toBe(0);
  if (process.env.CLUSTR_ENFORCE_FRAME_BUDGET) expect(result.p95).toBeLessThanOrEqual(16.67);
});
