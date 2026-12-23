# Performance Benchmarks

Automated performance benchmark suite for Reddit Cluster Map, measuring rendering FPS, data load times, and physics simulation performance with regression detection.

## Overview

The benchmark suite tests application performance across different dataset sizes:
- **1k nodes**: ~1,000 nodes with ~2,500 links
- **10k nodes**: ~10,000 nodes with ~25,000 links  
- **50k nodes**: ~50,000 nodes with ~125,000 links
- **100k nodes**: ~100,000 nodes with ~250,000 links (optional, disabled by default for CI speed)

## Metrics Measured

For each dataset size, the benchmarks measure:

- **Render Time**: Time from navigation to first render complete (ms)
- **Steady-State FPS**: Frames per second after 5-second warmup period
- **Data Parse Time**: Time to parse and process JSON graph data (ms)
- **Physics Warmup Time**: Time for physics simulation to stabilize (ms)
- **Memory Usage**: JavaScript heap size during steady-state rendering (MB)

## Running Benchmarks Locally

### Prerequisites

```bash
# From the frontend directory
npm ci
npx playwright install chromium
```

### Generate Test Fixtures

Test fixtures are generated programmatically but are gitignored due to size. Generate them before running benchmarks:

```bash
npm run benchmark:generate-fixtures
```

This creates fixture files in `benchmarks/fixtures/`:
- `graph-1k.json`
- `graph-10k.json`
- `graph-50k.json`
- `graph-100k.json`

### Run Benchmarks

```bash
# Run all benchmarks
npm run benchmark

# Results are saved to:
# - benchmarks/results/benchmark-<timestamp>.json
# - benchmarks/results/benchmark-latest.json
```

Benchmarks run with the dev server automatically started. Expected runtime:
- 1k: ~10 seconds
- 10k: ~20 seconds
- 50k: ~40 seconds
- 100k: ~60 seconds (if enabled)

## Baseline Management

### Creating a Baseline

The first time you run benchmarks, establish a baseline for comparison:

```bash
# Run benchmarks
npm run benchmark

# Copy latest results as baseline
cp benchmarks/results/benchmark-latest.json benchmarks/results/baseline.json
```

### Comparing Against Baseline

```bash
# Run benchmarks
npm run benchmark

# Compare with baseline (fails on regression)
npm run benchmark:compare
```

The comparison script checks for:
- **FPS regression**: >10% drop in steady-state FPS
- **Render time regression**: >20% increase in initial render time
- **Memory regression**: >30% increase in memory usage *and* above the fixture's absolute memory budget (50 MB for 1k, 80 MB for 10k, 100 MB for 50k). The JS heap snapshot varies by 20–30% between runs of the same code, so the percentage alone is not a signal.

### Updating Baseline

After intentional changes that affect performance, update the baseline:

```bash
# Run benchmarks with new changes
npm run benchmark

# Review results to ensure they're acceptable
cat benchmarks/results/benchmark-latest.json

# Update baseline if satisfied
cp benchmarks/results/benchmark-latest.json benchmarks/results/baseline.json

# Commit the new baseline
git add benchmarks/results/baseline.json
git commit -m "chore: update performance baseline"
```

The committed `baseline.json` is the only baseline CI compares against. CI runs on two Gitea runners of different speeds (the compute host and the CI VM), so a copy of one run's results makes the other runner fail. The `gitea-2cpu-v2` baseline was built from the per-run tables that CI posted on pull requests between November 3 and 6, 2026: render time is the slower runner's 75th percentile, FPS and parse time its median, and memory the median across both runners. Check a new baseline by passing earlier runs to `npx tsx benchmarks/compare.ts <baseline> <run>`.

## CI Integration

Benchmarks run automatically on:
- Pushes to any branch except `main`, in the public GitHub mirror's `Mirror CI` workflow (job `Run Performance Benchmarks`)
- Pushes to `main` that change `frontend/` or the workflow, in Gitea's `Performance Benchmarks` workflow
- Manual workflow dispatch

### CI Workflow

1. **Run Benchmarks**: Executes benchmark suite on all fixture sizes
2. **Upload Results**: Stores results as artifacts (90 days on Gitea, 1 day on GitHub)
3. **Compare with Baseline**: Compares against the committed `baseline.json`
4. **Fail on Regression**: Returns exit code 1 if performance degraded

### Viewing CI Results

**In Pull Requests:**
- Check the `GitHub CI / Mirror CI gate` status, which requires the benchmark job
- Open the mirror's `Mirror CI` run to see the comparison in the job log

**On Main Branch:**
- Open the Gitea `Performance Benchmarks` run; the baseline changes only when a commit updates `baseline.json`

### Job Summaries

GitHub Actions job summaries show:
- Comparison table with percentage changes
- Pass/fail status per fixture
- Detailed regression information
- Full results table with absolute values

## Interpreting Results

### Good Performance
```
✅ 1k nodes: 60 FPS, 150ms render time, 50MB memory
✅ 10k nodes: 45 FPS, 800ms render time, 150MB memory
✅ 50k nodes: 30 FPS, 3000ms render time, 400MB memory
```

### Warning Signs
```
⚠️  FPS < 20 for any dataset size
⚠️  Render time > 5000ms for 50k nodes
⚠️  Memory usage > 800MB for 50k nodes
```

### Regression Examples

**FPS Regression:**
```
❌ 10k: FPS dropped by 12.5% (45.0 → 39.4 FPS)
```

**Render Time Regression:**
```
❌ 10k: Render time increased by 25.3% (800ms → 1002ms)
```

**Memory Regression:**
```
❌ 50k: Memory usage increased by 35.7% (400.0MB → 542.8MB)
```

## Troubleshooting

### Benchmarks Timing Out

Increase timeout in `playwright.benchmark.config.ts`:

```typescript
timeout: 180 * 1000, // 3 minutes
```

### Inconsistent Results

Performance can vary based on:
- System load
- Browser state
- Background processes
- CPU throttling

For more consistent results:
- Close other applications
- Run multiple times and average
- Use CI for definitive measurements

### Missing Fixtures

```bash
# Regenerate fixtures if missing
npm run benchmark:generate-fixtures
```

### Baseline Not Found

```bash
# Create initial baseline
npm run benchmark
cp benchmarks/results/benchmark-latest.json benchmarks/results/baseline.json
```

## File Structure

```
benchmarks/
├── fixtures/               # Test data (gitignored)
│   ├── generateFixtures.ts # Fixture generator script
│   ├── graph-1k.json      # 1k node dataset
│   ├── graph-10k.json     # 10k node dataset
│   ├── graph-50k.json     # 50k node dataset
│   └── graph-100k.json    # 100k node dataset (optional)
├── results/               # Benchmark outputs (gitignored except baseline)
│   ├── baseline.json      # Stored baseline (committed)
│   ├── benchmark-latest.json
│   └── benchmark-*.json   # Timestamped results
├── utils/
│   └── metrics.ts         # Performance measurement utilities
├── compare.ts             # Regression detection script
└── performance.spec.ts    # Playwright benchmark tests
```

## Configuration

### Playwright Config

See `playwright.benchmark.config.ts`:
- Fixed viewport: 1280×720
- Sequential execution (workers: 1)
- No retries for deterministic results
- Chrome-only for consistent measurements
- Performance flags enabled

### Test Fixtures

Edit `fixtures/generateFixtures.ts` to adjust:
- Node counts: `FIXTURE_CONFIGS`
- Link density: `linkDensity` (default: 2.5)
- Node type distribution: ratios in `generateGraphData()`

### Regression Thresholds

Edit `compare.ts` to adjust failure thresholds:
- FPS regression: `FPS_REGRESSION_THRESHOLD` (default: 10%)
- Render time: 20% threshold
- Memory usage: 30% threshold, gated by the absolute budgets in `benchmarks/utils/metrics.ts`

## Best Practices

1. **Run Before/After**: Always benchmark before and after performance changes
2. **Commit Baselines**: Track baseline.json in git for team consistency
3. **Review Trends**: Monitor benchmark history artifacts in GitHub
4. **Isolate Changes**: Run on clean branches to isolate performance impact
5. **Document Changes**: Note expected performance impact in PRs
6. **Update Baselines**: Update after confirmed performance improvements

## Related Documentation

- [Testing Guide](../TESTING.md) - Unit and E2E testing
- [Bundle Size](../BUNDLE_SIZE.md) - Bundle size monitoring
- [Issue #143](https://github.com/subculture-collective/clustr/issues/143) - Epic: Testing, CI/CD & Quality
- [Issue #138](https://github.com/subculture-collective/clustr/issues/138) - v2.0 Roadmap

## Support

For issues or questions about benchmarks:
1. Check this README
2. Review recent benchmark runs in Actions
3. Open an issue with benchmark results attached

## Resident camera stress test

Run the production explorer in Chromium from `frontend`. An explicit capacity
override opts into the stress test. Run timing checks alone.

```sh
VITE_MAX_RENDER_NODES=100000 CLUSTR_STRESS_FRAMES=360 npx playwright test spatial-stress --config=playwright.production.config.ts
VITE_MAX_RENDER_NODES=500000 CLUSTR_STRESS_COUNT=500000 CLUSTR_STRESS_FRAMES=360 npx playwright test spatial-stress --config=playwright.production.config.ts
```

- Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` for a system browser.
- Set `CLUSTR_FULL_DETAIL=1` to turn off adaptive quality and measure WebGL
  throughout the gesture. On detected software renderers, adaptive mode
  projects all precomputed centers into a depth-tested bitmap during sustained
  motion at 16,000 nodes and above. It caps radii at eight pixels and the
  bitmap at 600,000 pixels. Labels, links and lighting return after settling.
  Hardware WebGL keeps its point and quad shaders during movement.
- Set `CLUSTR_STRESS_POSITIONS` to a local JSON array with unique `id`, `type`,
  `val`, `x`, `y` and `z` for a replay. Use at least 4,097 nodes per type so
  each batch uses point sprites. Match `CLUSTR_STRESS_COUNT` to the array length
  (default 100,000). Anonymize IDs and omit content.
- The default fixture generates deterministic subreddit coordinates.
  Fixtures replace the bounded overview locally and include no edges. The
  measurement excludes server latency, initial loading and the settling draw.
- The test dispatches wheel events for 15 warm-up frames followed by 120
  measured frames by default. It counts points submitted to WebGL or processed
  by the software loop, checks the detailed view returns, then watches for
  unexpected draws over 500 ms. The result includes the browser renderer,
  frames using the bitmap, WebGL draw counts and p95 intervals in milliseconds.
  `maxCalls` counts only WebGL calls during motion. Each bitmap frame uses
  one additional Canvas2D putImageData call.
- Set `CLUSTR_ENFORCE_FRAME_BUDGET=1` to enforce a strict 16.67 ms p95.
  Average FPS alone does not imply that every frame meets the budget.
