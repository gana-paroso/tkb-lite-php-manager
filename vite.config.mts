import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 렌더러(React) 빌드 설정. Electron은 file:// 로 로드하므로 base를 상대경로로 둔다.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
