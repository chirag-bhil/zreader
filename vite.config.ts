import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const __pkg = JSON.parse(readFileSync('./package.json', 'utf8'))
const __commit = (function () { try { return execSync('git rev-parse --short HEAD').toString().trim() } catch { return 'unknown' } })()
const __buildTime = new Date().toISOString()

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(__pkg.version),
    __APP_NAME__: JSON.stringify(__pkg.name),
    __BUILD_COMMIT__: JSON.stringify(__commit),
    __BUILD_TIME__: JSON.stringify(__buildTime),
  },
  publicDir: 'client/public',
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
    },
  },
  build: {
    outDir: 'client/dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
})