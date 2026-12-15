import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { searchForWorkspaceRoot } from 'vite'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
const here = fileURLToPath(new URL('.', import.meta.url))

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
    // registry.test.ts reads ../docs/contracts/module-registry.ts (?raw) and the converter alias points at
    // ../packages/converter: allow only those outside this package, not the whole repo (its root holds .env files).
    fs: { allow: [searchForWorkspaceRoot(here), resolve(here, '../docs/contracts'), resolve(here, '../packages/converter')] },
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
