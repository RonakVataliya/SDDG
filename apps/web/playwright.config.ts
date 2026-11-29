import { defineConfig, devices } from '@playwright/test'

/**
 * GUI (end-to-end) tests. They drive the real app in a browser, built and served by `vite preview` in mock mode:
 * the API is answered by MSW inside the page and auth uses the mock adapter, so no backend is needed.
 *
 * Specs are named *.e2e.ts so Vitest (which only picks up *.test.* / *.spec.*) never runs them.
 */
const PORT = 5199
const baseURL = `http://localhost:${PORT}`
const viewport = { width: 1280, height: 800 } // the app's minimum supported width

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Tests mostly wait on the mock's timed jobs, not the CPU, so a few workers are safe even on a 2-core machine
  workers: process.env.CI ? 2 : 3,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { outputFolder: 'reports/playwright', open: 'never' }]],
  outputDir: 'reports/playwright-results',
  use: {
    baseURL,
    viewport,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    // Local runs: the installed Google Chrome.
    { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport } },
    // CI: Playwright's bundled Chromium (installed by `npx playwright install chromium`).
    { name: 'chromium-ci', use: { ...devices['Desktop Chrome'], viewport } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport } },
    { name: 'msedge', use: { ...devices['Desktop Edge'], channel: 'msedge', viewport } },
  ],
  // A production build served by `vite preview`, not the dev server: the dev server watches this folder and
  // reloads every open page when Playwright writes trace files into reports/, and on a cold start it reloads
  // again after bundling dependencies. Either reload lands mid-test (seen in CI as detached elements on /login).
  webServer: {
    command: `npx vite build && npx vite preview --port ${PORT} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      VITE_USE_MOCKS: 'true',
      VITE_API_URL: '/api/v1',
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_ANON_KEY: '',
      VITE_MOCK_COLD_START: 'false',
    },
  },
})
