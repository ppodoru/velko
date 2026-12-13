import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('dist-electron');
fs.mkdirSync(outDir, { recursive: true });

// Windows: 숨김 콘솔 상속 래퍼(velko-exec.exe) 자동 빌드 (자식·손자 프로세스 콘솔 깜빡임 원천 차단)
if (process.platform === 'win32') {
  const csPath = path.resolve('scripts/velko-exec.cs');
  const exePath = path.resolve('assets/velko-exec.exe');
  const cscPath = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  const needBuild =
    fs.existsSync(csPath) &&
    fs.existsSync(cscPath) &&
    (!fs.existsSync(exePath) || fs.statSync(csPath).mtimeMs > fs.statSync(exePath).mtimeMs);
  if (needBuild) {
    execFileSync(cscPath, ['/target:winexe', '/optimize+', '/nologo', `/out:${exePath}`, csPath], {
      stdio: 'inherit'
    });
    console.log('Built assets/velko-exec.exe');
  }
}

// Copy sql-wasm.wasm next to built main bundle for dev/local runs
const wasmSrc = path.resolve('node_modules/sql.js/dist/sql-wasm.wasm');
if (fs.existsSync(wasmSrc)) {
  fs.copyFileSync(wasmSrc, path.join(outDir, 'sql-wasm.wasm'));
}

await Promise.all([
  esbuild.build({
    entryPoints: ['electron/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: 'dist-electron/main.cjs',
    external: ['electron'],
    sourcemap: true
  }),
  esbuild.build({
    entryPoints: ['electron/preload.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: 'dist-electron/preload.cjs',
    external: ['electron'],
    sourcemap: true
  })
]);

console.log('Electron main & preload built successfully.');
