import { defineConfig } from 'vitest/config'

// Two projects, because the environments are genuinely different: client
// suites need jsdom (Range/TreeWalker/Intl.Segmenter behaviour), while the
// server suites import node: builtins (node:sqlite, node:fs/promises) which
// Vite browser-externalizes under jsdom — stubbing them out and failing the
// suite with "No such built-in module: node:" before a single test runs.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'client',
          environment: 'jsdom',
          include: ['client/src/**/*.test.{ts,tsx}'],
          testTimeout: 15000,
        },
      },
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['server/**/*.test.ts'],
          testTimeout: 15000,
          fileParallelism: false,
        },
      },
    ],
  },
})
