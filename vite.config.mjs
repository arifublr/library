import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  publicDir: false,
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    lib: {
      entry: 'src/portal.jsx',
      formats: ['es'],
      fileName: () => 'portal.js',
    },
    outDir: 'public/build',
    emptyOutDir: true,
  },
});
