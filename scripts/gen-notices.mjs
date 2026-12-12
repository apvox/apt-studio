#!/usr/bin/env node
/**
 * gen-notices.mjs — 生成 THIRD-PARTY-NOTICES.txt（进安装包的那份）
 *
 * 为什么要有个脚本，而不是手写一份：
 *   依赖一变，手写清单就开始骗人。这份文件是要给别人看的（Apache-2.0 第 4 条 +
 *   各组件的 MIT/OFL 要求"随副本附上声明"），所以它必须是**能从 node_modules 现算**的。
 *
 * 覆盖两段东西：
 *   ① npm 生产依赖树（从 package.json 的 dependencies 出发，递归读每个包的
 *      license / repository）——这部分随 lock 走。
 *   ② 不通过 npm 分发的内容：四套字体随安装包分发（OFL-1.1）。
 *      ②这一段是手写的常量——它们不来自 node_modules，没法自动扫；
 *      改的时候连版本号一起改（见下面 nonNpm 的注释）。
 *
 * 用法：node scripts/gen-notices.mjs
 * 产物：<root>/THIRD-PARTY-NOTICES.txt
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

/** 从 fromDir 往上找 node_modules/<name>/package.json（Node 的解析规则，不猜） */
function resolvePkgDir(name, fromDir) {
  let dir = fromDir
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      // 必须取 realpath。pnpm 的 node_modules/<pkg> 是符号链接，指向
      //   node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>；不解析真身就往上走，
      //   永远走不到那个虚拟目录的 node_modules，传递依赖会整片丢失
      //   （第一版只扫出 28 个包，就是这么来的）。那 28 个之外全漏。
      try {
        return fs.realpathSync(candidate)
      } catch {
        return candidate
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function licenseOf(p) {
  if (typeof p.license === 'string' && p.license.trim()) return p.license.trim()
  if (p.license && typeof p.license === 'object' && p.license.type) return String(p.license.type)
  if (Array.isArray(p.licenses) && p.licenses.length) {
    return p.licenses.map((l) => (typeof l === 'string' ? l : l?.type)).filter(Boolean).join(' OR ')
  }
  return '未声明'
}

function repoOf(p) {
  const r = p.repository
  const url = typeof r === 'string' ? r : r?.url
  return String(url || p.homepage || '').replace(/^git\+/, '').replace(/\.git$/, '')
}

/* ── ① npm 生产依赖树 ───────────────────────────────────────── */
const seen = new Map() // "name@version" -> info
const queue = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).map((name) => ({ name, from: root }))
const visitedDirs = new Set()

while (queue.length) {
  const { name, from } = queue.shift()
  const dir = resolvePkgDir(name, from)
  if (!dir || visitedDirs.has(dir)) continue
  visitedDirs.add(dir)

  let info
  try {
    info = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  } catch {
    continue
  }
  const key = `${info.name || name}@${info.version || '0.0.0'}`
  if (!seen.has(key)) {
    seen.set(key, { name: info.name || name, version: info.version || '0.0.0', license: licenseOf(info), repo: repoOf(info) })
  }
  for (const dep of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) {
    // 从**这个包自己的目录**往上解析下一个依赖，不要统一从仓库根解析：
    //   pnpm 的传递依赖只挂在 node_modules/.pnpm/<pkg>/node_modules/ 下，
    //   从根上找只能找到直接依赖（第一版就是这么把 400 多个包缩成 28 个的）。
    queue.push({ name: dep, from: dir })
  }
}

const rows = [...seen.values()].sort((a, b) =>
  `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`, 'en'),
)

/* ── ② 不随 npm 分发、但在包里的东西 ───────────────────────── */
const oflPath = path.join(root, 'public', 'fonts', 'OFL-1.1.txt')
const OFL_TEXT = fs.existsSync(oflPath) ? fs.readFileSync(oflPath, 'utf8').trim() : '（缺少 public/fonts/OFL-1.1.txt）'

const nonNpm = `────────────────────────────────────────────────────────────
以下内容不通过 npm 分发
────────────────────────────────────────────────────────────

【1】字体（随安装包分发）
  随包位置: resources/app/dist/fonts/
  · Inter（Latin 正文/数字）  Copyright (c) The Inter Project Authors
  · 霞鹜文楷 LXGW WenKai     Copyright (c) LXGW / 落霞孤鹜
  · Noto Sans SC             Copyright (c) The Noto Project Authors
  · Noto Serif SC            Copyright (c) The Noto Project Authors
  四套字体均以 SIL Open Font License 1.1 分发，许可全文随包在 fonts/OFL-1.1.txt，
  也附在下方：

${OFL_TEXT}
`

/* ── 输出 ─────────────────────────────────────────────────── */
const header = `无巧（Apt Studio）第三方开源组件许可清单

本项目以 Apache-2.0 发布。下列为打包分发的生产依赖及其许可证，各自仍按其声明授权；完整许可证文本随各 npm 包附带。
若同一组件有多个许可证，以 npm 包声明为准。
构建期依赖（devDependencies，如 electron-builder、vite）不随安装包分发，不列入本清单。
`

const body = rows
  .map((r) => `${r.name}@${r.version}\n  许可证: ${r.license}\n  仓库: ${r.repo || '（未声明）'}\n`)
  .join('\n')

const out = `${header}\n${body}\n${nonNpm}`
fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.txt'), out, 'utf8')
console.log(`[notices] ${rows.length} 个 npm 生产依赖 + 字体 → THIRD-PARTY-NOTICES.txt`)
