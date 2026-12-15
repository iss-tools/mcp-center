import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 开发态与 preview 都必须把接口转给执行端，否则静态产物拿不到 /api、/ws 与 /mcp。
// 端口与执行端保持一致：MCP_CENTER_UI_PORT 改了端口，这里自动跟上。
const daemonPort = process.env.MCP_CENTER_UI_PORT?.trim() || '8899'
const daemon = `http://127.0.0.1:${daemonPort}`
const proxy = {
  '/api': { target: daemon, changeOrigin: true },
  '/mcp': { target: daemon, changeOrigin: true },
  '/ws': {
    target: daemon.replace('http://', 'ws://'),
    ws: true,
    changeOrigin: true
  }
}

export default defineConfig({
  plugins: [vue()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('vite/preload-helper')) return 'vendor-vue'
          if (!id.includes('node_modules')) return undefined
          if (id.includes('/vue/') || id.includes('/@vue/')) return 'vendor-vue'
          if (id.includes('/reka-ui/')) return 'vendor-ui'
          if (id.includes('/lucide-vue-next/')) return 'vendor-icons'
          return undefined
        }
      }
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy
  },
  preview: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    proxy
  }
})
