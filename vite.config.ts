/// <reference types="vitest/config" />
import { defineConfig } from 'vite'

// Relative paths so the same build works on any web folder and inside the desktop app.
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  server: { host: '127.0.0.1', port: 5188 },
  // Some tests work out the whole skin of a character. On a busy computer that takes a while.
  test: { testTimeout: 30000 },
})
