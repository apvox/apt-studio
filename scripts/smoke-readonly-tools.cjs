/* 冒烟：真调一次每个只读工具，看它是否抛错。
 *
 * tsc、esbuild 与静态扫描都发现不了这类错（扫描器曾在 11 个文件报 32 处假阳性），
 * 唯一可靠的办法是真跑一次。
 *
 * 以 ESM 打包：工具里用了 `createRequire(import.meta.url)`，CJS 下它会是 undefined。
 *
 * 用法：node scripts/smoke-readonly-tools.cjs "<书目录>"
 * 退出码 0 = 全部通过；1 = 有工具抛错。
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REPO = path.resolve(__dirname, '..')
const TOOLS = path.join(REPO, 'resources-extra/config/wuqiao/tools')
const TMP = path.join(require('node:os').tmpdir(), 'wuqiao-smoke')   // 不能在仓库里：根 package.json 是 type:module，.js 会被当 ESM

/**
 * 默认用**临时骨架书**，不指向某台机器上的真实书稿。
 * 原来写死的是作者本机的旧路径（`Documents/WuQiao/小说/零点之后…`），
 * 换机 / 改名 / 删书之后这个冒烟脚本直接 ENOENT —— 一条"验工具"的尺子自己先坏了，
 * 于是它再也不会被人跑，坏掉的工具也就没人发现。
 * 要拿真书跑就 `node scripts/smoke-readonly-tools.cjs "<书目录>"`。
 */
function makeFixtureBook() {
  const root = path.join(TMP, 'book')
  for (const d of ['小说资料', '章节内容', '.wuqiao']) fs.mkdirSync(path.join(root, d), { recursive: true })
  fs.writeFileSync(path.join(root, '章节内容', '第1章.md'), '# 第1章\n\n他在门口站了一会儿，没进去。\n', 'utf8')
  fs.writeFileSync(path.join(root, '小说资料', '卷纲.md'), '# 卷纲\n\n## 第一卷（第1-30章）\n', 'utf8')
  for (const f of ['世界观.md', '人物库.md', '章节摘要.md']) {
    const p = path.join(root, '小说资料', f)
    if (!fs.existsSync(p)) fs.writeFileSync(p, '', 'utf8')
  }
  return root
}

const BOOK = process.argv[2] || process.env.WUQIAO_SMOKE_BOOK || makeFixtureBook()

const CASES = [
  { file: 'novel_read_state.ts', args: {} },
  { file: 'novel_board.ts', args: { action: 'list' } },
  { file: 'novel_pacing.ts', args: { action: 'book' } },
  { file: 'novel_foreshadow.ts', args: { action: 'list' } },
]

/** 把 tools/ 下的 .js（novel-core.js / novel-metrics.js 等）复制到冒烟目录 */
function copyLocalJs() {
  fs.mkdirSync(TMP, { recursive: true })
  for (const f of fs.readdirSync(TOOLS)) {
    if (!f.endsWith('.js')) continue
    fs.copyFileSync(path.join(TOOLS, f), path.join(TMP, f))
  }
}
function bundle(file) {
  fs.mkdirSync(TMP, { recursive: true })
  const out = path.join(TMP, file.replace(/\.ts$/, '.mjs'))
  execFileSync(
    process.execPath,
    [
      path.join(REPO, 'node_modules/esbuild/bin/esbuild'),
      path.join(TOOLS, file),
      '--bundle', '--platform=node', '--format=esm',
      // esbuild 的 ESM 产物里 require 是动态的，CJS 依赖会炸；补一行 createRequire 垫片
      '--banner:js=import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
      `--outfile=${out}`, '--log-level=warning',
    ],
    { stdio: 'pipe' },
  )
  return 'file:///' + out.replace(/\\/g, '/')
}

;(async () => {
  let failed = 0
  copyLocalJs()
  process.chdir(BOOK)
  for (const c of CASES) {
    let mod
    try {
      mod = await import(bundle(c.file))
    } catch (e) {
      console.log(`✗ ${c.file}  打包失败：${e && e.message}`)
      failed++
      continue
    }
    try {
      const fn = mod.default || mod
      const r = fn.execute ? fn.execute(c.args) : fn(c.args)
      if (r && typeof r.then === 'function') await r
      console.log(`✓ ${c.file}`)
    } catch (e) {
      console.log(`✗ ${c.file}  ${e && e.message}`)
      failed++
    }
  }
  console.log(failed ? `\n${failed} 个工具抛错` : '\n全部通过')
  process.exitCode = failed ? 1 : 0
})()
