// Builds the Vercel preview with the Build Output API (https://vercel.com/docs/build-output-api/v3):
// the web pages as static files, the API as one Node function. Run by Vercel: see vercel.json.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const out = '.vercel/output';
fs.rmSync(out, { recursive: true, force: true });
execSync('npx vite build', { stdio: 'inherit' });

fs.mkdirSync(`${out}/static`, { recursive: true });
fs.cpSync('dist', `${out}/static`, { recursive: true });

const fn = `${out}/functions/api.func`;
fs.mkdirSync(fn, { recursive: true });
await build({
  // index.cjs: what Vercel calls. app.cjs: the server, loaded again when the demo data changed elsewhere
  entryPoints: { index: 'scripts/vercel/entry.ts', app: 'scripts/vercel/app.ts' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outdir: fn,
  outExtension: { '.js': '.cjs' },
  external: ['vite', 'lightningcss', 'fsevents'],
  logLevel: 'warning',
});
// Read-only files the API serves or reads at runtime
for (const dir of ['public/sample-photos', 'public/manual']) {
  if (fs.existsSync(dir)) fs.cpSync(dir, path.join(fn, dir), { recursive: true });
}
fs.cpSync('dist/index.html', path.join(fn, 'dist/index.html'));
fs.writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.cjs', launcherType: 'Nodejs', maxDuration: 60, memory: 1024 }, null, 2));

fs.writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '^/(api|uploads)(/.*)?$', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/.*', dest: '/index.html' },
  ],
}, null, 2));
console.log('[vercel-build] done');
