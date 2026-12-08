// The relayer runs in Node as one file, dist/relayer.js, with viem bundled in: nothing to install
// where it runs. It imports the app's Safe code and gas table and the check's owner recognition
// from their folders, so all three stay one source; `dedupe` resolves their viem to this folder's.

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { dedupe: ['viem'] },
  build: {
    ssr: 'src/main.ts',
    outDir: 'dist',
    target: 'node24',
    rollupOptions: { output: { entryFileNames: 'relayer.js', inlineDynamicImports: true } },
  },
  ssr: { noExternal: true },
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
})
