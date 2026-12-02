import { defineConfig, devices } from '@playwright/test'

/**
 * OmaHome Layer 1 e2e: the phone page (assets/omashu/remote.html) in WebKit (Safari's engine, the closest stand-in for
 * the iOS WKWebView) with an iPhone 15 profile (390 x 844), against the fake laptop and the real remote server
 * (../omashu-dev.ts --ah), started in global-setup.ts. Copied from Waymark's tests/e2e.
 *
 *   npm ci && npx playwright test        (in this folder; CI runs it in .github/workflows/omahome-e2e.yml)
 *
 * No screenshot baselines yet: the page draws a live fire, a forest that moves and chat lines stamped with the time
 * they arrive, so a pixel compare would fail on every run. Each test saves its screenshots into shots/ (the artifact)
 * for a look instead.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  globalSetup: './global-setup.ts',
  // One fake laptop shared by every test: specs run in order, one worker.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    // The page's own reduced-motion paths: pages swap at once, the forest and the waveform hold still.
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'iphone-webkit',
      use: { ...devices['iPhone 15'], browserName: 'webkit' },
    },
  ],
})
