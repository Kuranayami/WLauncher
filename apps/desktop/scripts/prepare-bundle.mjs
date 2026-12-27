import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const repoRoot = path.resolve(__dirname, '../../..');
const serverEntry = path.join(repoRoot, 'apps/server/src/index.ts');
const webDistDir = path.join(repoRoot, 'apps/web/dist');
const resourcesDir = path.join(repoRoot, 'apps/desktop/src-tauri/resources');
const outServerDir = path.join(resourcesDir, 'server');
const outWebDir = path.join(resourcesDir, 'web');

fs.rmSync(resourcesDir, { recursive: true, force: true });
fs.mkdirSync(outServerDir, { recursive: true });
fs.mkdirSync(outWebDir, { recursive: true });

console.log('[prepare-bundle] Bundling WLauncher server with esbuild...');
await build({
  entryPoints: [serverEntry],
  outfile: path.join(outServerDir, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: false,
  // Provide CJS require() shim inside ESM bundle for CJS dependencies (fastify/socket.io/qrcode/webtorrent)
  banner: {
    js: `import { createRequire as __wlCreateRequire } from 'node:module'; const require = __wlCreateRequire(import.meta.url);`,
  },
  // Exclude optional native addons that webtorrent/ws gracefully fall back from in pure JS
  external: ['utp-native', 'bufferutil', 'utf-8-validate', 'node-datachannel'],
});

if (!fs.existsSync(webDistDir)) {
  throw new Error(`Web dist folder missing at ${webDistDir}. Run "npm run build" first.`);
}

console.log('[prepare-bundle] Copying built Web UI...');
fs.cpSync(webDistDir, outWebDir, { recursive: true });

console.log('[prepare-bundle] Bundling standalone Node runtime...');
const nodeBinName = process.platform === 'win32' ? 'node.exe' : 'node';
fs.copyFileSync(process.execPath, path.join(resourcesDir, nodeBinName));

const bundleSizeMB = (fs.statSync(path.join(outServerDir, 'index.mjs')).size / (1024 * 1024)).toFixed(2);
console.log(`[prepare-bundle] Done! Standalone server bundle: ${bundleSizeMB} MB + web UI + ${nodeBinName}`);
