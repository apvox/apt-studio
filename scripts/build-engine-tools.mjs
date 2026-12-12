/**
 * 预编译 wuqiao 工具 → engine-tools/*.cjs
 *
 * 为什么在构建期做：
 *  1. 打包后的应用不该依赖 esbuild（它是 devDependency，且带一个原生二进制）；
 *  2. 二十多个工具在启动时现编译要多花 1~2 秒，用户第一次发消息会明显卡；
 *     （数字不写死：名单以 scripts/engine-tool-list.mjs 为准）
 *  3. 构建期失败会直接让 CI/打包失败，而不是等用户点开写作才发现工具没了。
 *
 * 输出目录会被 electron-builder 整目录带进 app/wuqiao-default/engine-tools。
 */
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listEngineTools } from './engine-tool-list.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = path.join(root, 'resources-extra', 'config', 'wuqiao', 'tools')
const outDir = path.join(root, 'resources-extra', 'config', 'wuqiao', 'engine-tools')

/* 工具名单与「哪些工具跳过」定义在 scripts/engine-tool-list.mjs，与测试共用同一份 */

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

for (const file of ['novel-core.js', 'novel-metrics.js']) {
  const src = path.join(srcDir, file)
  if (existsSync(src)) copyFileSync(src, path.join(outDir, file))
}
for (const dir of ['baselines', 'corpus']) {
  const src = path.join(srcDir, dir)
  /* 目录必须用异步 fs.cp：Windows 上 Node 22 的 cpSync(recursive) 在非 ASCII 路径
     （比如中文用户名下的仓库）会直接把进程打崩（0xC0000409，不是抛异常）。
     异步 cp 走另一条实现，实测正常。 */
  if (existsSync(src)) await cp(src, path.join(outDir, dir), { recursive: true })
}

const names = listEngineTools(srcDir)

let failed = 0
for (const name of names) {
  try {
    await build({
      entryPoints: [path.join(srcDir, `${name}.ts`)],
      outfile: path.join(outDir, `${name}.cjs`),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      sourcemap: false,
      logLevel: 'silent',
      absWorkingDir: root,
      define: { 'import.meta.url': '__filename' },
      external: ['./novel-core.js', './novel-metrics.js', 'electron', 'better-sqlite3', '@lancedb/lancedb', 'node-pty'],
    })
    console.log(`[engine-tools] ${name}.cjs`)
  } catch (err) {
    failed += 1
    console.error(`[engine-tools] ${name} 失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

if (failed) {
  console.error(`[engine-tools] ${failed} 个工具编译失败`)
  process.exitCode = 1
} else {
  console.log(`[engine-tools] 完成：${names.length} 个工具 → ${path.relative(root, outDir)}`)
}
