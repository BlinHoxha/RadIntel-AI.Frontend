import { defineConfig } from '@playwright/test';
// M07D-1 viewer benchmark (RI-M07D1). Synthetic demo mode only: the app on the Vite dev server
// with the MSW synthetic API (CT chest shows the 100-slice PERF100 study) plus the pinned local
// OHIF host. Results describe viewer performance in this mode, not backend/API performance.
// Requires `npm run viewer:prepare`. Not part of hosted CI.
// Browsers: Chrome and Edge by default; RADINTEL_PERF_CHANNELS=chromium,chrome,msedge to choose.
const app = 'http://127.0.0.1:5194';
const viewerPort = 5186;
const channels = (process.env.RADINTEL_PERF_CHANNELS || 'chrome,msedge')
  .split(',')
  .map((name) => name.trim())
  .filter((name) => ['chromium', 'chrome', 'msedge'].includes(name));
export default defineConfig({
  testDir: './e2e-viewer-perf',
  outputDir: './test-results/viewer-perf',
  workers: 1,
  retries: 0,
  timeout: 30 * 60 * 1000,
  reporter: [['list']],
  use: {
    baseURL: app,
    viewport: { width: 1800, height: 2600 },
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node scripts/serve-viewer.mjs',
      port: viewerPort,
      reuseExistingServer: false,
      env: { RADINTEL_VIEWER_PARENT_ORIGIN: app, RADINTEL_VIEWER_PORT: String(viewerPort) },
    },
    {
      // The viewer proof is enabled only in development builds (viewerProofConfig.ts), so the
      // parent app runs on the Vite dev server; the OHIF viewer is the pinned production bundle.
      command: 'npm run dev -- --port 5194 --strictPort',
      url: app,
      timeout: 2 * 60 * 1000,
      reuseExistingServer: false,
      env: {
        VITE_DEMO_MODE: 'true',
        VITE_ENABLE_DEVELOPMENT_AUTH: 'false',
        VITE_ENABLE_VIEWER_PROOF: 'true',
        VITE_VIEWER_ORIGIN: 'http://127.0.0.1:' + viewerPort,
        VITE_VIEWER_BENCHMARK_FIXTURE: 'PERF100',
      },
    },
  ],
  projects: channels.map((channel) => ({
    name: 'viewer-perf-' + channel,
    use: {
      browserName: 'chromium' as const,
      ...(channel === 'chromium' ? {} : { channel }),
    },
  })),
});
