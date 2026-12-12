/**
 * `npm run relink` —— 手动重连 node_modules。
 *
 * 实际逻辑在 scripts/lib/node-modules-relink.mjs；dev.mjs 启动时也会自动调用它。
 * 这里只负责 CLI：打印体检结论、必要时修复、失败时给可执行的下一步。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureNodeModules, inspectNodeModules } from './lib/node-modules-relink.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const before = inspectNodeModules(root)
if (before.state === 'ok') {
  console.log('node_modules 正常，无需重连（' + before.actual + '）')
  process.exit(0)
}
if (before.state === 'incomplete') {
  console.error('[relink] ' + before.reason)
  console.error('         先跑 pnpm install，再试 npm run relink。')
  process.exit(1)
}

console.log('[relink] 需要重连：' + before.reason)
try {
  const result = ensureNodeModules(root, { log: (msg) => console.log('[relink] ' + msg) })
  console.log(`[relink] 完成：重建 ${result.repaired} 个链接，跳过 ${result.skipped} 个正常链接。`)
} catch (error) {
  console.error('[relink] ' + (error instanceof Error ? error.message : String(error)))
  if (error instanceof Error && error.hint) console.error('         ' + error.hint.replace(/\n/g, '\n         '))
  process.exit(1)
}

const after = inspectNodeModules(root)
if (after.state !== 'ok') {
  console.error('[relink] 修复后体检仍未通过：' + after.reason)
  process.exit(1)
}
