import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './specs',
  testMatch: ['mes-client.spec.mjs', 'mes-feedback.spec.mjs', 'mes-users.spec.mjs', 'mes-preview.spec.mjs'],
  workers: 1,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5182',
    channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge',
  },
  outputDir: 'output/mes-client',
})
