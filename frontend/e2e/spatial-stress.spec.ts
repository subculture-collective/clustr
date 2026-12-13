import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// VITE_MAX_RENDER_NODES=100000 npx playwright test spatial-stress --config=playwright.production.config.ts
test('100K resident nodes during camera motion', async ({ page }) => {
  test.skip(Number(process.env.VITE_MAX_RENDER_NODES) < 100000 || !process.env.VITE_MAX_RENDER_NODES);
  test.setTimeout(120000);
  await page.addInitScript(() => {
    localStorage.setItem('clustr-oriented', 'true');
    const stats = { calls: 0, instances: 0 };
    Object.assign(window, { graphStats: stats });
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
  });
  // Optional replay of anonymous {id,type,val,x,y,z} records from a pinned catalog.
  const nodes = process.env.CLUSTR_STRESS_POSITIONS
    ? JSON.parse(readFileSync(process.env.CLUSTR_STRESS_POSITIONS, 'utf8'))
    : Array.from({ length: 100000 }, (_, i) => ({
    id: 'subreddit_' + i, type: 'subreddit', val: 1 + i % 73,
    x: (i * 7919 % 10007) - 5000, y: (i * 3571 % 10009) - 5000, z: (i * 1619 % 10037) - 5000,
  }));
  await page.route('**/api/graph/manifest**', route => route.fulfill({ json: { revision_id: 'stress' } }));
  await page.route('**/api/graph/overview**', route => route.fulfill({ json: { revision_id: 'stress', nodes, links: [] } }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  const graph = page.getByRole('application');
  await expect(graph).toHaveAttribute('data-visible-node-count', '100000', { timeout: 30000 });
  const result = await graph.evaluate(async root => {
    const stats = (window as unknown as {graphStats: {calls: number; instances: number}}).graphStats;
    const canvas = root.querySelector('canvas')!;
    const gl = canvas.getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const intervals: number[] = [];
    let maxCalls = 0;
    let minNodes = Infinity;
    let last = await frame();
    for (let i = 0; i < 135; i++) {
      stats.calls = 0;
      stats.instances = 0;
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: i % 24 < 12 ? -30 : 30, cancelable: true }));
      const now = await frame();
      if (i >= 15 && stats.calls) {
        minNodes = Math.min(minNodes, stats.instances);
        intervals.push(now - last);
        maxCalls = Math.max(maxCalls, stats.calls);
      }
      last = now;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
    stats.calls = 0;
    await new Promise(resolve => setTimeout(resolve, 500));
    intervals.sort((a,b) => a-b);
    return { gpu, samples: intervals.length, minNodes, maxCalls, idleCalls: stats.calls,
      fps: 1000 * intervals.length / intervals.reduce((a,b) => a+b, 0),
      p95: intervals[Math.floor(intervals.length * .95)] };
  });
  console.log(JSON.stringify(result));
  expect(errors).toEqual([]);
  expect(result.minNodes).toBe(100000);
  expect(result.samples).toBeGreaterThan(100);
  expect(result.maxCalls).toBeLessThan(30);
  expect(result.idleCalls).toBe(0);
  if (process.env.CLUSTR_ENFORCE_FRAME_BUDGET) expect(result.p95).toBeLessThanOrEqual(16.67);
});
