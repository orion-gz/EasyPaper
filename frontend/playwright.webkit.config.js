import { defineConfig, devices } from '@playwright/test'
import baseConfig from './playwright.config.js'

// macOS의 WKWebView와 동일한 WebKit 계열에서 PDF 렌더링 회귀를 검증한다.
export default defineConfig({
  ...baseConfig,
  // Whole-reader tests take 20-60s on the macOS runners, which draw 2x pages without a GPU.
  timeout: 120_000,
  // PDF overlays can take longer than the default 5s to appear there.
  expect: { timeout: 15_000 },
  projects: [
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
