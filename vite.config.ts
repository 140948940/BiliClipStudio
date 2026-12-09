import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => {
  // 生产打包（command === 'build'）强制剔除所有测试/演示数据，任何环境变量均无法绕过；
  // 开发环境默认纯净零测试数据，仅当显式指定 VITE_ENABLE_DEMO_DATA=true（如 pnpm dev:demo）时挂载演示数据。
  const enableDemoSeed =
    command === 'serve' && process.env.VITE_ENABLE_DEMO_DATA === 'true';
  const seedFile = enableDemoSeed
    ? path.resolve(__dirname, 'tests/fixtures/demoSeed.ts')
    : path.resolve(__dirname, 'src/utils/emptySeed.ts');

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@biliclip/seed': seedFile,
      },
    },
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      port: 5199,
      strictPort: true,
    },
    preview: {
      host: '127.0.0.1',
      port: 5199,
      strictPort: true,
    },
    test: {
      environment: 'jsdom',
      globals: true,
      include: ['tests/**/*.test.{ts,tsx}'],
    },
  };
});
