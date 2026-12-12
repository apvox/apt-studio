#!/usr/bin/env node
/**
 * check-release.cjs —— 发版元数据一致性门禁
 *
 * 为什么要有：发版只有一处会真出错——四处写的版本 / 名字对不上。
 *   ① `package.json` 的 version（决定 tag、安装包名、release 目录）
 *   ② `electron-builder.json5` 的 artifactName（决定用户下载到的文件名）
 *   ③ `RELEASE_NOTES.md` 的标题与正文（GitHub 发布页直接贴它）
 *   ④ `README.md` 的安装步骤（用户照着做）
 *   这四处漏改任何一处都不报错：包能打出来、页面能发出去，只是下载链接 404，
 *   或者发布页标题还写着上一个版本。这类错只能靠机器查。
 *
 * 用法：
 *   node scripts/check-release.cjs          # 校验，不过 exit 1
 *   node scripts/check-release.cjs --print  # 打印可直接贴进 GitHub 的 tag / 标题 / 附件名
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const PRINT = process.argv.includes('--print')

const problems = []
const passed = []
const check = (name, fn) => {
  try {
    const detail = fn()
    passed.push(detail ? `${name}：${detail}` : name)
  } catch (e) {
    problems.push(`${name}：${e instanceof Error ? e.message : String(e)}`)
  }
}
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg)
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

// ── 单一真源：package.json 的 version ─────────────────────────
const pkg = JSON.parse(read('package.json'))
const version = pkg.version
assert(typeof version === 'string', 'package.json 里没有 version')
assert(/^\d+\.\d+\.\d+$/.test(version), `版本号必须是 X.Y.Z 且不带前导零，现在是「${version}」`)
const tag = `v${version}`

// ── ② electron-builder 的产物名 ───────────────────────────────
const builderSrc = read('electron-builder.json5')
const pick = (key) => {
  const m = builderSrc.match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`))
  assert(m, `electron-builder.json5 里找不到 ${key}`)
  return m[1]
}
const productName = pick('productName')
const artifactName = pick('artifactName')
const installer = artifactName
  .replace(/\$\{productName\}/g, productName)
  .replace(/\$\{version\}/g, version)
  .replace(/\$\{ext\}/g, 'exe')

// ── ① 发布页标题与正文 ────────────────────────────────────────
const notes = read('RELEASE_NOTES.md')
const firstHeading = notes.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? ''
const headingMatch = firstHeading.match(/^v(\d+\.\d+\.\d+)\s+[—–-]\s+(.+)$/)

/* 发布页标题 = tag + 一句短语。
 *   为什么要求标题必须以 tag 开头：GitHub 上 tag 与标题分两栏显示，
 *   两边版本号不一致时，用户无法确认自己下的是哪个版本的说明。 */
check('发布页标题', () => {
  assert(firstHeading, 'RELEASE_NOTES.md 第一行必须是 `# vX.Y.Z — <一句话>`')
  assert(headingMatch, `标题必须是「vX.Y.Z — 一句话」，现在是「${firstHeading}」`)
  assert(headingMatch[1] === version, `标题版本 ${headingMatch[1]} 与 package.json 的 ${version} 不一致`)
  return firstHeading
})

/* 发布页标题只有一句短语，不写「Stable」。
 *   stable 是用户用一段时间之后的评价，发版当天无法自证；写上去就是不可验证的承诺。
 *   真正的稳定信号是版本线本身：1.x 内只加不破。 */
check('标题不自称 Stable', () => {
  assert(!/\bstable\b/i.test(firstHeading), '发布页标题里不要写 Stable（1.0.0 已表示版本线向后兼容，不等于没有 bug）')
})

/* 标题里不许出现 conventional commit 类型前缀。
 *   首版曾写成「feat: release WuQiao 1.0 for Windows」——feat 是提交信息的类型标记，
 *   发布页标题是给人看的，不是给 changelog 工具解析的。 */
check('标题无提交前缀', () => {
  assert(
    !/^(feat|fix|chore|refactor|perf|docs|test|build|ci|style|revert)(\([^)]*\))?!?:/i.test(firstHeading),
    `标题不要带 feat/fix/chore 这类提交前缀：「${firstHeading}」`,
  )
})

// ── ③ 正文里的附件名 ─────────────────────────────────────────
check('正文附件名', () => {
  assert(notes.includes(installer), `RELEASE_NOTES.md 里必须出现实际产物名 ${installer}`)
  // 旧版本号残留：用户会照着下一个不存在的包去下载
  const prefix = installer.replace(version, '@@')
  const stalePattern = new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('@@', '(\\d+\\.\\d+\\.\\d+)'), 'g')
  const stale = [...notes.matchAll(stalePattern)]
    .map((m) => m[1])
    .filter((v) => v !== version)
  assert(stale.length === 0, `正文里还有旧版本安装包名：${[...new Set(stale)].join(', ')}`)
  return installer
})

// ── ④ 正文小标题不照搬提交类型 ───────────────────────────────
check('正文小标题', () => {
  const bad = [...notes.matchAll(/^#{2,6}\s+(.+)$/gm)]
    .map((m) => m[1].trim())
    .filter((h) => /^(feat|fix|chore|refactor|perf|docs|test|build|ci|style|revert)(\([^)]*\))?!?:/i.test(h))
  assert(bad.length === 0, `小标题不要沿用提交前缀：${bad.join(' / ')}`)
})

// ── ⑤ README 的安装步骤 ──────────────────────────────────────
check('README 安装步骤', () => {
  const readme = read('README.md')
  const stem = installer.slice(0, installer.indexOf(version))
  assert(readme.includes(stem), `README.md 的安装步骤里没有指向 ${stem}…-Setup.exe`)
  assert(readme.includes('-Setup.exe'), 'README.md 的安装步骤里没有写 -Setup.exe')
})

// ── 输出 ─────────────────────────────────────────────────────
if (PRINT) {
  console.log('GitHub 发布页（照抄，不要另写一套）')
  console.log('='.repeat(56))
  console.log(`tag          ${tag}`)
  console.log(`title        ${firstHeading}`)
  console.log(`asset        ${installer}`)
  console.log(`body         RELEASE_NOTES.md（整份粘贴）`)
  console.log(`prerelease   false（正式版不勾；只有 -beta.N / -rc.N 才勾）`)
  console.log('')
  console.log('源码包不用手传：GitHub 按 tag 自动生成 Source code (zip / tar.gz)。')
  console.log('')
  console.log(`  git tag -a ${tag} -m "${tag}"`)
  console.log(`  git push origin ${tag}`)
  process.exit(0)
}

console.log('发版元数据检查')
console.log('='.repeat(56))
for (const p of passed) console.log(`✓ ${p}`)
for (const p of problems) console.log(`✗ ${p}`)
console.log('')
if (problems.length) {
  console.log(`✗ ${problems.length} 处不一致——改完再发版`)
  process.exit(1)
}
console.log('✓ 版本号 / 安装包名 / 发布页标题 / README 四处一致')
console.log(`  下一步：node scripts/check-release.cjs --print 拿到 ${tag} 的发布页字段`)
