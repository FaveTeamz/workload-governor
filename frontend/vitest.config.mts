import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

// @vitejs/plugin-react@6 requires vite@8's `vite/internal` module which isn't
// available in vitest@1.6's bundled vite@5.  Work around this by using vite's
// built-in esbuild JSX transform directly (automatic runtime, React 18).
export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'react',
  },
  resolve: {
    alias: { '@tokens': resolve(__dirname, 'src/tokens.json') },
  },
  css: {
    postcss: { plugins: [] },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'istanbul',
      reporter: ['text', 'lcov', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.stories.{ts,tsx}',
        'src/stories/**',
        'src/assets/**',
        'src/main.tsx',
        'src/test-setup.ts',
      ],
      thresholds: {
        lines: 75,
        functions: 75,
        branches: 75,
        statements: 75,
      },
    },
  },
});
