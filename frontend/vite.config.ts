import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Shared TypeScript converter (A04, AUD-02). Build it first: cd packages/converter && npm run build
      '@aibw/converter': fileURLToPath(
        new URL('../packages/converter/dist/index.js', import.meta.url),
      ),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // registry.test.ts reads ../docs/contracts/module-registry.ts (?raw), which lies outside this package.
    fs: { allow: ['..'] },
    proxy: {
      '/api': {
        target: process.env.VITE_DEV_API_TARGET ?? 'http://127.0.0.1:8000',
        changeOrigin: false,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    testTimeout: 20_000,
  },
})
