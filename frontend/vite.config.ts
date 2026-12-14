import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import { visualizer } from "rollup-plugin-visualizer";

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Keep the rollback renderer and its separate Three.js dependency out of
  // production bundles unless the build explicitly selects it.
  const legacy = ["true", "1"].includes(env.VITE_USE_LEGACY_RENDERER?.toLowerCase())
    || ["false", "0"].includes(env.VITE_USE_INSTANCED_RENDERER);
  const proxyTarget = env.VITE_PROXY_TARGET || "http://localhost:8000";
  return ({
  resolve: {
    alias: command === "build" && !legacy ? [{
      find: /^\.\/components\/Graph3D\.tsx$/,
      replacement: fileURLToPath(new URL("./src/components/Graph3DInstanced.tsx", import.meta.url)),
    }] : [],
  },
  plugins: [
    react(),
    visualizer({
      filename: "./dist/stats.html",
      open: false,
      gzipSize: true,
      brotliSize: true,
    }),
  ],
  server: {
    proxy: {
      "/api": proxyTarget,
    },
  },
  optimizeDeps: {
    // The layout worker is the only importer of d3-force, and the dependency
    // scanner does not crawl workers. On a cold cache the dev server discovers
    // it when the worker starts, re-optimizes, and reloads the page about a
    // second after load. That reload is what kills the Playwright benchmark
    // on a fresh CI checkout. Pre-bundling it keeps the first load stable.
    include: ["d3-force"],
  },
  build: {
    // Three.js is a deliberately isolated 270 kB gzip vendor chunk. Keep the
    // warning threshold above that stable dependency while retaining the
    // default-sized budget for the 94 kB gzip application entry chunk.
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        entryFileNames: "assets/app.js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: asset => asset.name?.endsWith(".css") ? "assets/app.css" : "assets/[name]-[hash][extname]",
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/three/") || id.includes("three-stdlib")) return "three";
          if (id.includes("react-force-graph") || id.includes("three-forcegraph") || id.includes("d3-force-3d")) return "graph-renderer";
          if (id.includes("/d3-") || id.includes("/d3/")) return "d3";
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("scheduler")) return "react";
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    css: true,
    // Browser benchmarks are Playwright suites, not unit tests. Keeping them
    // out of Vitest prevents a full unit run from executing performance work.
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', '**/benchmarks/**', '**/.{idea,git,cache,output,temp}/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.spec.{ts,tsx}',
        'src/test/**',
        'src/vite-env.d.ts',
        'src/main.tsx',
        'src/**/__typechecks__/**',
        // Type definition files
        'src/types/**/*.ts',
        // Exclude admin/dashboard components from coverage requirements
        'src/components/Admin.tsx',
        'src/components/Dashboard.tsx',
        'src/components/Communities.tsx',
        // Exclude complex utility that should be tested separately
        'src/utils/communityDetection.ts',
        'src/utils/apiErrors.ts',
        // Exclude Graph components that require extensive mocking of WebGL/Three.js
        'src/components/Graph3D.tsx',
        'src/components/Graph3DInstanced.tsx',
        'src/components/Graph2D.tsx',
        'src/components/CommunityMap.tsx',
        'src/App.tsx',
        // Browser workers are exercised by the Playwright performance suite.
        'src/workers/**',
        // Mock data files
        'src/__mocks__/**/*.ts',
      ],
      thresholds: {
        lines: 75,
        functions: 60,
        branches: 70,
        statements: 75,
      },
    },
  },
  });
});
