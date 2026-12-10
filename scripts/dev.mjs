// 同時啟動 Vite 前端與連線伺服器；任何一邊掛掉就一起收掉。
// 直接用 node 執行各自的 CLI 進入點，不經過 shell，避免跨平台的引號問題。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

// tsx 的 package.json exports 擋住子路徑，所以直接指到檔案位置
const resolveBin = (rel) => fileURLToPath(new URL('../node_modules/' + rel, import.meta.url));

const WEB_PORT = process.env.WALLGO_WEB_PORT ?? '5181';
const SERVER_PORT = process.env.WALLGO_PORT ?? '8787';

const children = [];
let stopping = false;

function run(name, args, env) {
  const child = spawn(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  child.on('error', (err) => {
    console.error(`[dev] ${name} 啟動失敗：${err.message}`);
    shutdown(1);
  });
  child.on('exit', (code) => {
    if (stopping) return;
    console.log(`[dev] ${name} 結束（code ${code}）`);
    shutdown(code ?? 0);
  });
  children.push(child);
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill();
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('server', [resolveBin('tsx/dist/cli.mjs'), 'server/index.ts'], {
  // preview 工具會塞 PORT 進來，這裡要明確覆蓋，否則會跟 Vite 搶同一個埠
  PORT: SERVER_PORT,
  WALLGO_PORT: SERVER_PORT,
});
/** 列出可以讓同一個網路上的手機、平板直接連進來的網址 */
function printLanUrls() {
  const addrs = Object.values(networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address);
  if (addrs.length === 0) return;
  console.log('\n[dev] 同一個 Wi-Fi 下的其他裝置可以開：');
  for (const a of addrs) console.log(`        http://${a}:${WEB_PORT}/`);
  console.log('');
}
setTimeout(printLanUrls, 1500).unref?.();

run('vite', [resolveBin('vite/bin/vite.js'), '--port', WEB_PORT, '--strictPort', '--host'], {
  WALLGO_SERVER: `http://localhost:${SERVER_PORT}`,
});
