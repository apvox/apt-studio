/**
 * verify-package.cjs — 打包产物验证（防散架 P1）
 * 用法：node scripts/verify-package.cjs [version]
 * 检查（对照权威——掘金实录"构建成功≠产物完整" + flatbuffers 教训）：
 *   1. app.asar 存在
 *   2. asar 关键依赖链（lancedb→arrow→flatbuffers——曾经缺失崩溃）
 *   3. asar dist 资源（index.html/assets/logos/fonts/themes——曾经缺封面/壁纸）
 *   4. native 模块解包（better-sqlite3/lancedb .node——asarUnpack）
 *   5. Setup.exe 生成
 * 输出：每项 ✅/❌——全过=PASS——任一失败=FAIL（exit 1——阻断发布）
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

// 修复：默认版本从 package.json 动态读（曾硬编码 5.0.0——版本升级后 verify 找错目录误报缺失）
const version = process.argv[2] || require(path.join(__dirname, '..', 'package.json')).version
const outDir = path.join(__dirname, '..', 'release', version)
const unpackedDir = path.join(outDir, 'win-unpacked')
const resourcesDir = path.join(unpackedDir, 'resources')
const asarPath = path.join(resourcesDir, 'app.asar')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`)
}

// --dir 模式（package:dir）只出 win-unpacked，不生成 Setup.exe——跳过那项检查
const isDirMode = process.argv.includes('--dir')

try {
  // 1. 基础产物
  check('app.asar 存在', fs.existsSync(asarPath))
  if (!isDirMode) {
    // 不写死文件名：artifactName 不是 ${productName}，品牌名改过（WuQiao → Apt Studio）
    const setups = fs.existsSync(outDir)
      ? fs.readdirSync(outDir).filter((f) => /-Setup\.exe$/i.test(f))
      : []
    check('Setup.exe 生成', setups.length > 0, setups.join(', '))
  } else {
    console.log('⏭️  跳过 Setup.exe 检查（--dir 模式只出目录）')
  }

  if (!fs.existsSync(asarPath)) {
    console.log('\n❌ FAIL: app.asar 缺失——打包不完整')
    process.exit(1)
  }

  // 2. asar 内容检查（@electron/asar list——Windows 反斜杠路径→统一正斜杠匹配）
  // ENOBUFS 修复：maxBuffer 20MB（asar 变大后默认 1MB 溢出——打包验证失败）
  const asarList = execSync(`npx asar list "${asarPath}"`, { maxBuffer: 20 * 1024 * 1024 }).toString().replace(/\\/g, '/')

  // 2a. 关键依赖链（lancedb → arrow → flatbuffers——曾经缺失崩溃）
  const deps = ['flatbuffers', 'apache-arrow', '@lancedb/lancedb', 'better-sqlite3']
  for (const d of deps) {
    check(`asar 依赖: ${d}`, asarList.includes(d), d === 'flatbuffers' ? 'lancedb 传递依赖——曾经缺失' : '')
  }

  // 2b. dist 资源（index.html/assets/logos/fonts——曾经缺封面/壁纸）
  //   `dist/themes` 是 撤掉的自定义背景壁纸（连同 public/themes 与
  //   背景图设置一起删了）。检查还留着它 → 每次打包都固定失败，属于"让人学会无视红灯"的
  //   假门禁，已移除；要用壁纸时再连同功能一起加回来。
  const distChecks = [
    ['dist/index.html', '渲染入口（缺→白屏）'],
    ['dist/assets', '构建资源'],
    ['dist/logos', 'logo 资源'],
    ['dist/fonts', '字体'],
  ]
  for (const [p, why] of distChecks) {
    check(`asar 资源: ${p}`, asarList.includes(p), why)
  }

  // 3. native 模块解包（asarUnpack——asar 内无法运行）
  const unpackedList = fs.existsSync(path.join(resourcesDir, 'app.asar.unpacked'))
    ? execSync(`dir /s /b "${path.join(resourcesDir, 'app.asar.unpacked')}"`, { maxBuffer: 20 * 1024 * 1024 }).toString()
    : ''
  check('unpacked: better-sqlite3', unpackedList.includes('better-sqlite3'), 'node')
  check('unpacked: @lancedb/lancedb', unpackedList.includes('lancedb'), 'native 绑定')
  // pnpm 隔离模式平台包在 .pnpm 嵌套目录，必须在 optionalDependencies + asarUnpack 里显式带上；
  //   缺它主进程一启动就报 "Cannot find native binding"（asar 里有 JS 壳、没有 .node）。
  check(
    'unpacked: @lancedb/lancedb-win32-x64-msvc',
    unpackedList.includes('lancedb-win32-x64-msvc'),
    '平台原生绑定（缺→主进程崩）',
  )

  // 能力内置（打包完整性——原生引擎/人设/技能/工具必须在包内——否则新用户 AI 挂）
  // AI 引擎是进程内的 pi-agent-core，不再带 wuqiao.exe起运行时就不用了）
  const defaultDir = path.join(resourcesDir, 'app', 'wuqiao-default')
  check('内置: 人设 AGENTS.md', fs.existsSync(path.join(defaultDir, 'AGENTS.md')), '身份/写作铁律')
  // 出厂只带 skill-authoring + novel-style：novel-write / novel-init 归入 skills-optional
  //（作者自装的写作方法论，见 AGENTS.md「出厂只带 skill-authoring」与打包排除规则）。
  // 判据按名字精确检查；不能按 novel-* 数量——数量能被凑，名字不会。
  const skillNames = fs.existsSync(path.join(defaultDir, 'skills'))
    ? fs.readdirSync(path.join(defaultDir, 'skills')).filter((n) => !n.startsWith('.'))
    : []
  check('内置: 技能 skill-authoring', skillNames.includes('skill-authoring'), `现有 ${skillNames.length} 个：${skillNames.join(' / ') || '空'}`)
  check('内置: 技能 novel-style', skillNames.includes('novel-style'), '文风技能随包（写正文调语气要用）')
  const toolsCount = fs.existsSync(path.join(defaultDir, 'tools')) ? fs.readdirSync(path.join(defaultDir, 'tools')).filter(n => !n.startsWith('.')).length : 0
  check('内置: 写作工具（novel_*）', toolsCount >= 5, `${toolsCount} 个（≥5: 写章/规划/检索/更新）`)
  // 原生引擎工具：构建期从 tools/*.ts 编译出的 CJS，运行时由 engine/tools/runtime.ts 加载。
  const engineToolsDir = path.join(defaultDir, 'engine-tools')
  const engineToolsCount = fs.existsSync(engineToolsDir) ? fs.readdirSync(engineToolsDir).filter(n => n.endsWith('.cjs')).length : 0
  check('内置: 原生引擎工具（engine-tools）', engineToolsCount >= 20, `${engineToolsCount} 个 .cjs（≥20）`)

  // 版权语料必须在包外清雷：corpus 内是 51 篇热门小说正文切片）
  // 运行时改为读用户自备目录（WUQIAO_CORPUS_DIR → Documents/WuQiao/corpus），见 tools/novel-metrics.js resolveCorpusDir()
  const corpusDir = path.join(defaultDir, 'tools', 'corpus')
  const corpusFiles = fs.existsSync(corpusDir) ? fs.readdirSync(corpusDir).filter(n => !n.startsWith('.')) : []
  check('不含版权语料 corpus', corpusFiles.length === 0,
    corpusFiles.length === 0 ? '已排除（运行时读用户自己的语料目录）' : `⚠️ ${corpusFiles.length} 个文件——安装包内含他人小说正文，不得发布`)
  // 原生引擎工具也带一份 corpus 目录（build-engine-tools.mjs 复制），同样必须在包外。
  const engineCorpusDir = path.join(defaultDir, 'engine-tools', 'corpus')
  const engineCorpusFiles = fs.existsSync(engineCorpusDir) ? fs.readdirSync(engineCorpusDir).filter(n => !n.startsWith('.')) : []
  check('不含版权语料 engine-tools/corpus', engineCorpusFiles.length === 0,
    engineCorpusFiles.length === 0 ? '已排除' : `⚠️ ${engineCorpusFiles.length} 个文件——安装包内含他人小说正文，不得发布`)

  /* 同一类东西还有两种，之前没人查——
   *   · passages/ 真人原句池（从热门小说里按结构切出来的原文段落）
   *   · 细读-真人手法.md（逐段引用四本书原文做拆解）
   * 都已在 git 历史里清掉。这里按"递归找有没有"查，不写死路径：
   * 包的 skills 布局改过一次，写死路径的检查会在布局变更后静默失效。 */
  const refHits = []
  ;(function walkRef(dir) {
    if (!fs.existsSync(dir)) return
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'passages') {
          const n = fs.readdirSync(p).filter(x => !x.startsWith('.')).length
          if (n) refHits.push(`${path.relative(defaultDir, p)}（${n} 个文件）`)
          continue
        }
        walkRef(p)
      } else if (/^(细读|拆书)-.*\.md$/.test(ent.name)) {
        refHits.push(path.relative(defaultDir, p))
      }
    }
  })(defaultDir)
  check('不含真人原句池 / 拆书原文', refHits.length === 0,
    refHits.length === 0 ? '已排除' : `⚠️ ${refHits.join('、')}——含他人作品原文，不得发布`)

  /* 发布包检查：
   *   · 包内不得有独立运行时二进制；
   *   · 模板 node_modules 不得被复制，第三方许可需声明。 */
  const bannedBinaries = []
  ;(function walkBanned(dir) {
    if (!fs.existsSync(dir)) return
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules') { bannedBinaries.push(`${path.relative(defaultDir, p)}（嵌套 node_modules）`); continue }
        walkBanned(p)
      } else if (/wuqiao\.exe$/i.test(ent.name) || /bun\.exe$/i.test(ent.name)) {
        bannedBinaries.push(path.relative(defaultDir, p))
      }
    }
  })(defaultDir)
  check('不含独立运行时二进制 / 嵌套 node_modules', bannedBinaries.length === 0,
    bannedBinaries.length === 0 ? '已排除' : `⚠️ ${bannedBinaries.join('、')}——运行时二进制/依赖不得随包分发`)

  // 汇总
  const failed = results.filter(r => !r.ok)
  if (failed.length === 0) {
    console.log(`\n🎉 PASS — 打包产物完整（${results.length} 项全过）`)
    process.exit(0)
  } else {
    console.log(`\n❌ FAIL — ${failed.length}/${results.length} 项失败:`)
    failed.forEach(f => console.log(`   - ${f.name}`))
    process.exit(1)
  }
} catch (e) {
  console.log('\n❌ FAIL — 验证脚本错误:', e.message)
  process.exit(1)
}
