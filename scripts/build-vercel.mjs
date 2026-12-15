// puts exactly what goes online into deploy/vercel/.vercel/output: the site and one bundled function. nothing else is uploaded
import { build } from 'esbuild'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'

const root = new URL('..', import.meta.url).pathname
const out = root + 'deploy/vercel/.vercel/output'
await rm(out, { recursive: true, force: true })
await mkdir(out + '/functions/app.func', { recursive: true })
await cp(root + 'site', out + '/static', { recursive: true, filter: (f) => !f.endsWith('.d.ts') && !f.endsWith('.DS_Store') })
await cp(root + 'site/index.html', out + '/functions/app.func/index.html')
await build({
  entryPoints: [root + 'server/vercel.ts'],
  outfile: out + '/functions/app.func/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  logLevel: 'warning',
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
})
const json = (f, o) => writeFile(out + f, JSON.stringify(o, null, 1))
await json('/functions/app.func/.vc-config.json', { runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60 })
const app = { dest: '/app' }
await json('/config.json', {
  version: 3,
  routes: [
    { src: '^/(?:api/.*|tg|hook)$', ...app },
    { src: '^/(?:index\\.html|after|tx/.*|wallet/.*)?$', ...app },
    { src: '^/(?:img|data)/.*$', headers: { 'cache-control': 'public, max-age=3600' }, continue: true },
    { handle: 'filesystem' },
    { src: '^/.*$', status: 404 },
  ],
})
console.log('built', out)
