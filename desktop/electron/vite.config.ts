import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: true,
    outDir: 'desktop/electron/app/build',
    emptyOutDir: true,
    target: 'node24',
    rollupOptions: {
      input: { main: 'desktop/electron/src/main.ts', preload: 'desktop/electron/src/preload.ts' },
      external: ['electron'],
      output: { format: 'cjs', entryFileNames: '[name].cjs' },
    },
  },
  ssr: { noExternal: true },
});
