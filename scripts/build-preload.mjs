/* 构建 Electron preload → dist-electron/preload.cjs（CommonJS）。
 *
 * 和 build-main.mjs 同样的理由：vite-plugin-electron 在 vite 8 / rolldown 下
 * 输出 format 不可靠，main 已经改用 esbuild，preload 一起搬过来，
 * 构建链路就只剩一条确定的路径（renderer 继续用 vite，它本来就没问题）。
 *
 * preload 必须 bundle：它 import 了 src/shared/ipc-runtime 里的通道表。
 */
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.join(root, '..')

await build({
  entryPoints: [path.join(projectRoot, 'electron/preload.ts')],
  outfile: path.join(projectRoot, 'dist-electron/preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'warning',
})

console.log('[build-preload] dist-electron/preload.cjs 已生成')
