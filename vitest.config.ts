import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// 只跑纯逻辑单测；需要起服务的端到端测试仍走 pnpm run test:e2e。
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./packages/ui/src', import.meta.url))
    }
  },
  test: {
    environment: 'node',
    include: ['{apps,packages,mcps,plugins}/*/__tests__/**/*.test.ts', 'scripts/__tests__/**/*.test.mjs'],
    testTimeout: 15_000
  }
})
