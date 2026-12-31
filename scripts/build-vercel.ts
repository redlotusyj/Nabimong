// Vercel이 그대로 올리는 .vercel/output 폴더를 만든다.
// 형식: https://vercel.com/docs/build-output-api
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { SECURITY_HEADERS } from '../server/headers.ts';

const root = join(import.meta.dirname, '..');
const out = join(root, '.vercel/output');
const func = join(out, 'functions/api.func');
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2));

rmSync(out, { recursive: true, force: true });
mkdirSync(func, { recursive: true });
cpSync(join(root, 'public'), join(out, 'static'), { recursive: true });

await build({
  entryPoints: [join(root, 'server/vercel.ts')],
  outfile: join(func, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['pg-native'],
  footer: { js: 'module.exports = module.exports.default;' },
  logLevel: 'warning',
});

json(join(func, 'package.json'), { type: 'commonjs' });
json(join(func, '.vc-config.json'), {
  runtime: 'nodejs24.x',
  handler: 'index.js',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  maxDuration: 30,
  regions: ['icn1'], // 서울. Supabase도 서울에 만들어야 빠르다.
});
json(join(out, 'config.json'), {
  version: 3,
  routes: [
    { src: '/.*', headers: SECURITY_HEADERS, continue: true },
    { src: '/api/.*', dest: '/api' },
    // 해몽 사전은 .html 없이 연다. server/local.ts의 staticName과 같아야 한다.
    { src: '^/dream/?$', dest: '/dream/index.html' },
    { src: '^/dream/([\\w-]+)$', dest: '/dream/$1.html' },
    { handle: 'filesystem' },
  ],
});
