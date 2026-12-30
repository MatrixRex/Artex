import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The built app is served by the studio server (http://127.0.0.1:5360).
// In dev (pnpm dev) Vite proxies /api, including the WebSocket, to that server (or to STUDIO_API, e.g. a test server).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: process.env.STUDIO_API || 'http://127.0.0.1:5360', ws: true, changeOrigin: true } },
  },
})
