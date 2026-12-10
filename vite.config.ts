import { defineConfig } from 'vite';

const WS_TARGET = process.env.WALLGO_SERVER ?? 'http://localhost:8787';

export default defineConfig({
  server: {
    port: 5181,
    strictPort: true,
    // 開發時前端在 5181、連線伺服器在 8787，透過 proxy 讓兩者同源
    proxy: { '/ws': { target: WS_TARGET, ws: true, changeOrigin: true } },
  },
  // 用相對路徑，這樣同一份 dist 放在網站根目錄（自架）或子路徑
  // （GitHub Pages 的 /wall-go-2/）都能正確載入資源
  base: './',
  build: { target: 'es2022' },
  test: { globals: true, environment: 'node', include: ['tests/**/*.test.ts'] },
} as never);
