import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

const EXTERNAL_PACKAGES = [
  'vue',
  'lucide-vue-next',
  'reka-ui',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
  'unocss',
  '@iss-ai/mcp-center-client',
  '@iss-ai/mcp-center-shared'
]

export default defineConfig({
  plugins: [vue(), UnoCSS()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  build: {
    cssCodeSplit: false,
    lib: {
      entry: {
        index: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
        preset: fileURLToPath(new URL('./src/preset.ts', import.meta.url))
      },
      formats: ['es']
    },
    rollupOptions: {
      external: (id) => EXTERNAL_PACKAGES.some((pkg) => id === pkg || id.startsWith(`${pkg}/`)),
      output: {
        assetFileNames: (assetInfo) =>
          assetInfo.names?.[0]?.endsWith('.css') ? 'style.css' : 'assets/[name]-[hash][extname]'
      }
    }
  }
})
