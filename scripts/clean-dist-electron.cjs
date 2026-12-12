/* 清 dist-electron 里除 main.cjs / preload.cjs 之外的产物。
 *
 * 为什么需要：vite-plugin-electron 分两次 build 写同一个目录（main 一次、preload 一次），
 *   谁也不能先 emptyOutDir（会清掉对方）。结果是每次构建的残留 chunk 一直堆着——
 *   那次就是旧 chunk 和新 main.cjs 混在一起，排查"import 语句"时
 *   多花了十几分钟才确认 main.cjs 本身已经是对的。
 *   打包走 dist-electron 整个目录，脏文件会一起进包。
 *
 * 用法：node scripts/clean-dist-electron.cjs（build 与 package 前自动跑）
 */
const fs = require('node:fs')
const path = require('node:path')

const dir = path.join(__dirname, '..', 'dist-electron')
const keep = new Set(['main.cjs', 'preload.cjs'])

if (!fs.existsSync(dir)) {
  console.log('[clean-dist-electron] 目录不存在，跳过')
  process.exit(0)
}

let removed = 0
for (const name of fs.readdirSync(dir)) {
  if (keep.has(name)) continue
  const p = path.join(dir, name)
  try {
    fs.rmSync(p, { recursive: true, force: true })
    removed++
  } catch (e) {
    console.warn(`[clean-dist-electron] 删除 ${name} 失败:`, e instanceof Error ? e.message : e)
  }
}
console.log(`[clean-dist-electron] 清掉 ${removed} 个残留文件`)
