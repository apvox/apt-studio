/**
 * engine-smoke-build.cjs —— 把原生引擎打成一个能在纯 Node 里 import 的 ESM 产物。
 *
 * 为什么不直接跑 TS：引擎依赖 pi-ai / pi-agent-core / zod，Node 不能直接吃 TS。
 * 为什么是 ESM 而不是 CJS：`@mariozechner/pi-ai` 只有 ESM 入口，CJS 里 require 会
 *   ERR_PACKAGE_PATH_NOT_EXPORTED；打包它又会把它那堆可选 SDK（mistral 等）带进来。
 *   → 结论：产物用 ESM、第三方一律 external，从仓库 node_modules 解析。
 * ESM 里没有 __filename/__dirname，但运行时工具加载（createRequire(__filename)）要用，
 *   所以用 banner 补一份。
 *
 * `electron` 标成 external：config-utils 只在 app.getPath 那里用，非 Electron 环境已有 try/catch 兜。
 */
const path = require('node:path')
const fs = require('node:fs')
const esbuild = require('esbuild')

const root = path.resolve(__dirname, '..')
const out = path.join(root, '.tmp', 'engine-smoke.mjs')
fs.mkdirSync(path.dirname(out), { recursive: true })

const banner = [
  "import { createRequire as __wqCreateRequire } from 'node:module'",
  "import { fileURLToPath as __wqFileURLToPath } from 'node:url'",
  "import { dirname as __wqDirname } from 'node:path'",
  'const __filename = __wqFileURLToPath(import.meta.url)',
  'const __dirname = __wqDirname(__filename)',
  'const require = __wqCreateRequire(import.meta.url)',
].join('\n')

/* electron 垫片：仓库里的 electron 包导出的是二进制路径字符串，
   `import { app } from 'electron'` 在纯 Node 里会直接 SyntaxError。
   引擎只用到 app.getPath('home'|'documents'|'userData')，给个够用的壳。 */
const electronStub = {
  name: 'electron-stub',
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron-stub', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: [
        "const home = process.env.WUQIAO_SMOKE_HOME || process.env.USERPROFILE || process.env.HOME || '/'",
        'const app = {',
        '  isPackaged: false,',
        '  getPath: (k) => {',
        "    if (k === 'home') return home",
        "    if (k === 'documents') return home + '/Documents'",
        '    return home',
        '  },',
        '  getAppPath: () => process.cwd(),',
        '  on() {},',
        '  whenReady: async () => {},',
        '}',
        'export { app }',
        'export default { app }',
      ].join('\n'),
      resolveDir: root,
      loader: 'js',
    }))
  },
}

esbuild
  .build({
    entryPoints: [path.join(root, 'electron', 'engine', 'manager.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    plugins: [electronStub],
    banner: { js: banner },
    outfile: out,
    logLevel: 'warning',
  })
  .then(() => {
    console.log('[smoke-build] 产物', out, fs.statSync(out).size, 'bytes')
  })
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

