/* 构建 Electron 主进程 → dist-electron/main.cjs（CommonJS）。
 *
 * 为什么不用 vite 构建 main：
 *   vite 8 换成 rolldown 之后，`build.rollupOptions.output.format: 'cjs'` 在 main 上
 *   不再可靠地生效——产物第一行仍然是 `import { app } from "electron"`，
 *   而文件名是 .cjs，Electron 直接抛 "Cannot use import statement outside a module"。
 *   同一个配置反复构建还会时好时坏（取决于缓存），排查成本极高踩了两次）。
 *
 *   esbuild 的 cjs 输出是确定的：platform=node + format=cjs + external 原生模块。
 *   preload 继续由 vite-plugin-electron 负责（它一直是 CJS，没出过事）。
 */
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.join(root, '..')

await build({
  entryPoints: [path.join(projectRoot, 'electron/main.ts')],
  outfile: path.join(projectRoot, 'dist-electron/main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  // 原生模块不能进 bundle；Electron 自己提供。
  // pi-ai 是全 provider 包（内含 Mistral/OpenAI 等 SDK），bundle 会拖进未使用的
  // pi-ai 是 ESM-only，主进程是 CJS；打进 bundle，不能再 external。
  // @opentelemetry/api 等是 provider SDK 的可选依赖，保持 external 交给 node_modules。
  external: ['electron', 'better-sqlite3', '@lancedb/lancedb', 'node-pty', '@opentelemetry/api'],
  sourcemap: false,
  logLevel: 'warning',
})

console.log('[build-main] dist-electron/main.cjs 已生成')

/* 只重建 main 不重建 preload = "点了没反应"。
 *   preload 里 bundle 了 src/shared/ipc-runtime 的通道白名单；主进程加了新通道、
 *   preload 还是旧的一份，渲染层 invoke 会被白名单挡住，界面上就是"点了没动静"。
 *   两个产物必须同一次构建出，别让人手动记两条命令。
 */
await import('./build-preload.mjs')
