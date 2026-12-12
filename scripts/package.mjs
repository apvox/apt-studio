/**
 * package.mjs — 无巧一键打包（纯 Node，跨平台）。
 *
 * 用法：
 *   npm run package          # 完整打包：build + NSIS 安装包（发布用，~5-10 分钟）
 *   npm run package:dir      # 快速打包：build + 只出 win-unpacked（验证用，~2 分钟）
 *
 * 只清理引用 release 目录的目标进程，版本号从 package.json 读取；
 * 不按镜像名终止 node，避免影响调用方、IDE 与其他工具。
 *
 * 步骤：
 *   [1] 清理残留进程（防 EPERM 文件锁）+ 清理旧产物
 *   [2] build（tsc --noEmit && vite build）
 *   [3] electron-builder 打包
 *   [4] verify-package.cjs 产物完整性验证（FAIL 则退出码 1，不发布）
 */
import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const version = pkg.version
const outDir = path.join(root, 'release', version)
const isDir = process.argv.includes('--dir')

// 国内镜像（缺省时可用环境变量覆盖）
process.env.ELECTRON_BUILDER_BINARIES_MIRROR ??= 'https://npmmirror.com/mirrors/electron-builder-binaries/'
process.env.ELECTRON_MIRROR ??= 'https://npmmirror.com/mirrors/electron/'
process.env.CSC_IDENTITY_AUTO_DISCOVERY ??= 'false' // 无代码签名证书——跳过自动查找

function run(cmd, args, label) {
  console.log(`\n=== ${label} ===`)
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
}

function killStale() {
  // 只杀会锁住 release/ 的自身进程——不碰通用 node.exe（会误杀调用方）。
  // WuQiao.exe 是 1.0 之前的可执行名，留着杀掉旧安装，否则它会占住 win-unpacked 里的同名文件。
  const targets = ['apt-studio.exe', 'WuQiao.exe']
  for (const name of targets) {
    try {
      execSync(`taskkill /F /IM ${name}`, { stdio: 'ignore' })
      console.log(`   已终止 ${name}`)
    } catch {
      // 未运行——正常
    }
  }
}

console.log(`WuQiao 打包开始 —— version=${version} mode=${isDir ? 'dir(快速)' : 'full(NSIS 安装包)'}`)


// [1] 清理
console.log('\n=== [1/4] 清理残留进程 + 旧产物 ===')
killStale()
if (fs.existsSync(path.join(root, 'release'))) {
  fs.rmSync(path.join(root, 'release'), { recursive: true, force: true })
}
fs.mkdirSync(path.join(root, 'release'), { recursive: true })

// [1.5] 版权物扫描（10 秒拦下，不用等 6 分钟构建完才发现）
/* 判据只有一份：scripts/check-corpus.cjs（单独可跑 `npm run check:corpus`）。
 * 为什么放这里：的包整份带进过 engine-tools/corpus（build-engine-tools 会复制一份），
 *   又从 git 历史里清过 passages 与 细读-真人手法.md。
 *   只在打包末尾 verify 拦太晚——那时构建已完成、人已经在想"发吧"。
 * 确实要带着语料出包做内部验证：set WUQIAO_ALLOW_CORPUS=1（该包不得发布）。 */
{
  console.log('\n=== [1.5/4] 版权物扫描（仓库内不许有他人正文）===')
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'check-corpus.cjs')], { cwd: root, stdio: 'inherit' })
  } catch {
    console.error('\n❌ 仓库里还有他人小说正文——已中止打包（该包不得发布）')
    process.exit(1)
  }
}

/* [1.8] 原生模块门禁：better-sqlite3 必须是能给 Electron 加载的那一份。
 *   打出来的包里如果放的是 Node ABI 的 .node，用户装完一打开书就崩
 *   （NODE_MODULE_VERSION 137 vs 145），而打包阶段不会有任何报错。
 *   fix-native 幂等：能加载就跳过，不能加载就从镜像换一份。 */
if (process.platform === 'win32') {
  console.log('\n=== [1.8/4] 原生模块 ABI 检查 ===')
  try {
    execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'fix-native.ps1'), '-RootDir', root],
      { cwd: root, stdio: 'inherit' },
    )
  } catch {
    console.error('\n❌ better-sqlite3 不是 Electron 能加载的那份——已中止打包')
    process.exit(1)
  }
}

/* [1.6] 发版元数据门禁：version / 安装包名 / 发布页标题 / README 安装步骤必须是同一个版本。
 *   这条和上面的语料扫描同一个理由——**十秒能查出来的事，不要等六分钟构建完、人已经在想"发吧"**。
 *   典型漏改：改了 package.json 的 version、忘了改 RELEASE_NOTES.md 的标题与附件名，
 *   装出来的包叫 1.0.1、发布页还在叫 1.0.0，下载链接直接 404。 */
{
  console.log('\n=== [1.6/4] 发版元数据检查 ===')
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'check-release.cjs')], { cwd: root, stdio: 'inherit' })
  } catch {
    console.error('\n❌ 版本号 / 安装包名 / 发布页标题 / README 四处不一致——已中止打包')
    process.exit(1)
  }
}

// [2] 构建
run('npm', ['run', 'build'], '[2/4] 构建（tsc --noEmit && vite build）')

/* [2.2] 第三方声明现算一遍。
 *   这份 txt 是要随 asar 发给别人的（Apache-2.0 第 4 条 + 各组件的 MIT/OFL 要求），
 *   手写一份必然随依赖变化而过期——1.0.0 里它连 wuqiao.exe、DeepSeek 令牌、四套字体都没写。
 *   这里在打包前重生成：依赖改了就跟着改，不用谁记得。 */
console.log('\n=== [2.2/4] 重生成 THIRD-PARTY-NOTICES.txt ===')
try {
  execFileSync(process.execPath, [path.join(__dirname, 'gen-notices.mjs')], { cwd: root, stdio: 'inherit' })
} catch (e) {
  console.error('  ✗ 声明生成失败（继续打包，但这份清单会过期）:', e instanceof Error ? e.message : e)
}

/* [2.5] 提示词同步检查（加 —— 防"打包了但改动不生效"）
 *
 * 背景：提示词的运行时真源是 `~/.config/wuqiao/`（LIVE），
 *   而仓库里的 `resources-extra/config/wuqiao/` 只是**出厂模板**。
 *   `electron/wuqiao-manager.ts:26-27` 自己写着：bootstrap 按「目录存在就整体跳过」
 *   保护老用户改动 —— **所以出厂模板对已装用户永远不会送达**。
 *   而 `novel-core.js` 的三处注入读的全是 LIVE 那份。
 * → 后果：改了模板、打了包、装出来，**用户读的还是旧的**，而且不报错。
 *
 * 所以这里做三件事（**只警告、不阻断、不覆盖**）：
 *   ① 比对 REPO 与 LIVE 的提示词文件，列出不一致的
 *   ② 提醒收尾要跑 `npm run sync:prompts`（= sync-wuqiao-config.cjs --to-live）
 *   ③ **绝不自动执行同步** —— 那会覆盖用户本机的 live 配置，是破坏性操作，
 *      必须由人决定。打包流程没有权利替他做这个决定。
 */
{
  console.log('\n=== [2.5/4] 提示词同步检查（只警告，不阻断）===')
  const repoDir = path.join(root, 'resources-extra', 'config', 'wuqiao')
  const liveDir = path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.config', 'wuqiao')
  const rels = ['AGENTS.md', 'skills/skill-authoring/SKILL.md', 'tools/novel-core.js']
  if (!fs.existsSync(liveDir)) {
    console.log('  LIVE 目录不存在（新机器）—— 跳过比对；新用户会直接拿到出厂模板 ✓')
  } else {
    const diff = []
    for (const rel of rels) {
      const a = path.join(repoDir, rel); const b = path.join(liveDir, rel)
      const ea = fs.existsSync(a); const eb = fs.existsSync(b)
      if (ea !== eb) { diff.push(`${rel}  ← 只有${ea ? 'REPO' : 'LIVE'}有`); continue }
      if (!ea) continue
      if (fs.readFileSync(a, 'utf8') !== fs.readFileSync(b, 'utf8')) diff.push(rel)
    }
    if (diff.length === 0) {
      console.log('  REPO 与 LIVE 一致 ✓')
    } else {
      console.log(`  ⚠️ ${diff.length} 处不一致（REPO 模板 ≠ LIVE 运行时真源）：`)
      for (const d of diff) console.log(`      · ${d}`)
      console.log('  → 本包对**新装用户**没问题（他们拿出厂模板）。')
      console.log('  → 但**你这台机器**读的是 LIVE，改了模板也不会生效。')
      console.log('  → 要让自己也看到改动：npm run sync:prompts  （REPO → LIVE，会覆盖 live 的对应文件）')
      console.log('  ★ 那一步是破坏性的（覆盖你本机配置），所以这里不自动做——要你自己决定。')
    }
  }
}

// [3] 打包
run('npx', ['electron-builder', ...(isDir ? ['--dir'] : [])], `[3/4] electron-builder 打包（${isDir ? '--dir' : 'NSIS'}）`)

// [4] 验证
console.log('\n=== [4/4] 产物完整性验证 ===')
try {
  execFileSync(process.execPath, [path.join(__dirname, 'verify-package.cjs'), version, ...(isDir ? ['--dir'] : [])], { cwd: root, stdio: 'inherit' })
} catch {
  console.error('\n❌ 产物验证失败——检查上面 FAIL 项——不要发布')
  process.exit(1)
}

/* 没有自动更新器时，latest.yml / .blockmap 是半套产物：
 * 拿它去配更新服务会指向一个"有新版本"但其实没接 updater 的包，用户永远更新不动。
 * electron-builder 即使没配 publish 也会生成这两个文件，这里明确删掉并说清原因；
 * 将来真接了 electron-updater，把这段删掉再恢复发布。 */
if (!isDir) {
  for (const name of fs.readdirSync(outDir)) {
    if (name === 'latest.yml' || name.endsWith('.blockmap')) {
      fs.rmSync(path.join(outDir, name), { force: true })
      console.log(`  已移除无 updater 的半套产物: ${name}`)
    }
  }
}

console.log('\n=== 完成 ===')
const setup = path.join(outDir, `Apt-Studio-Windows-${version}-Setup.exe`)
const unpacked = path.join(outDir, 'win-unpacked')
if (fs.existsSync(setup)) console.log(`安装包: ${setup} (${(fs.statSync(setup).size / 1024 / 1024).toFixed(0)}MB)`)
if (fs.existsSync(unpacked)) console.log(`免安装目录: ${unpacked}（测试直接跑 win-unpacked/apt-studio.exe）`)
