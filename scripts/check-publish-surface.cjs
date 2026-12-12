#!/usr/bin/env node
/**
 * 发布面检查：确保只有“该公开的东西”会进版本库。
 *
 * 为什么单独一门：`.gitignore` 只保护 `git`，保护不了“网页拖拽整个文件夹上传”。
 * 这门检查看的是 **git 已跟踪清单**（`git ls-files`），不是工作区里有什么：
 * 工作区可以有私有技能、语料、旧安装包，但它们绝不能出现在跟踪清单里。
 *
 * 退出码：0 = 跟踪清单干净；1 = 有禁止项被跟踪；2 = 不是 git 仓库/无法读取。
 */
'use strict'

const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

/** 绝不允许进版本库的路径前缀（工作区可以有，跟踪清单不能有） */
const FORBIDDEN_TRACKED = [
  'resources-extra/config/wuqiao/skills-optional/',
  'resources-extra/config/wuqiao/skills/novel-style/references/passages/',
  'resources-extra/config/wuqiao/tools/corpus/',
  'resources-extra/config/wuqiao/engine-tools/',
  'release/',
  'release-source/',
  '.archive/',
  '.reference/',
]

/** 只提示、不判失败：这些目录在本机存在是正常的，但发布方式必须走 git push */
const LOCAL_ONLY_WARN = [
  'resources-extra/config/wuqiao/skills-optional',
  'release',
  'release-source',
]

function trackedFiles() {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split(/\r?\n/).filter(Boolean)
  } catch {
    return null
  }
}

const files = trackedFiles()
if (!files) {
  /* 区分两种「读不到」：源码包（没有 .git）是正常的，跳过并说清楚；
     git 在、仓库也在却读不出来，才是真故障。以前一律 exit 2，
     解压源码包跑 verify 的人会以为是发布面检查红了。 */
  let inRepo = false
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    inRepo = true
  } catch {
    inRepo = false
  }
  if (!inRepo) {
    console.warn('· 跳过发布面检查：当前目录不是 git 仓库（源码包 / 解压副本没有跟踪清单）')
    process.exit(0)
  }
  console.error('✗ 读不到 git 跟踪清单（在 git 仓库里但 git ls-files 失败）')
  process.exit(2)
}

const forbidden = files.filter(file => FORBIDDEN_TRACKED.some(prefix => file.startsWith(prefix)))
const localPathHits = []

for (const file of files) {
  if (!/\.(ts|tsx|js|cjs|mjs|md|json|css|html|yml|yaml)$/i.test(file)) continue
  let text = ''
  try { text = fs.readFileSync(path.join(ROOT, file), 'utf8') } catch { continue }
  // 本机绝对路径不能进仓库：两种工作目录名都可能出现（目录改名前 WuQiao-suite，改名后 apt-studio）
  if (/C:\\Users\\(?!<)[^\\\s]+|E:\\(WuQiao-suite|apt-studio)/i.test(text)) localPathHits.push(file)
}

console.log(`跟踪文件：${files.length}`)
console.log(`禁止项：${forbidden.length}`)
for (const file of forbidden) console.log(`  ✗ ${file}`)

const presentLocal = LOCAL_ONLY_WARN.filter(rel => fs.existsSync(path.join(ROOT, rel)))
if (presentLocal.length) {
  console.log('\n本机存在仅本地目录（未跟踪，正常；但发布请用 git push，不要网页拖拽整个文件夹）：')
  for (const rel of presentLocal) console.log(`  · ${rel}`)
}

if (localPathHits.length) {
  console.log(`\n跟踪文件里出现本机绝对路径：${localPathHits.length} 个文件（建议清理，不是阻断项）`)
  for (const file of localPathHits.slice(0, 20)) console.log(`  - ${file}`)
}

if (forbidden.length) {
  console.log('\n✗ 发布面检查未通过：先移除禁止项，再提交。')
  process.exit(1)
}

console.log('\n✓ 发布面检查通过：跟踪清单里没有私有技能、语料或旧产物。')
