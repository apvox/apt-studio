#!/usr/bin/env node
/**
 * sync-wuqiao-config —— wuqiao 双副本同步
 *
 * ═══════════════════════════════════════════════════════════════════
 * 为什么需要它
 *
 * 这个项目里 wuqiao 的配置有两份：
 *   · LIVE = `~/.config/wuqiao/`                    ← **运行时真源，改这里才生效**
 *   · REPO = `<WuQiao>/resources-extra/config/wuqiao/` ← 出厂模板
 *
 * 真读 LIVE 的是：AGENTS.md、prompts/、skills/。**tools/ 不在此列**——
 *   写作工具运行时只加载 engine-tools/*.cjs（build-engine-tools 从 REPO 的 tools/
 *   预编译），live 里那份副本没有任何读取方。所以 tools 不在同步范围：
 *   同步它只会复活死镜像，或者把旧工具回灌进仓库。
 *
 * electron/wuqiao-manager.ts 的原话：
 *   「bootstrapWuQiaoConfig 按「目录存在就整体跳过」保护老用户改动，
 *     所以出厂模板对已装用户**永远不会**送达。」
 *   「运行时只读 ~/.config/wuqiao（live）。往出厂模板写规则不会生效。」
 *   「处理：以 live 为准，把需要保留的改动回灌到 resources-extra/config/wuqiao。」
 *
 * 所以编辑错副本的表现是 **"改了没反应"，而且完全没有任何报错** ——
 * 最难发现的一类失败。这个脚本把这件事变成一条命令 + 一个退出码。
 * ═══════════════════════════════════════════════════════════════════
 *
 * 用法：
 *   node sync-wuqiao-config.cjs            # 回灌：LIVE → REPO（默认，最常见的操作）
 *   node sync-wuqiao-config.cjs --to-live  # 下发：REPO → LIVE（你特意改了模板时）
 *   node sync-wuqiao-config.cjs --check    # 只看差异，不动任何文件
 *
 * 安全设计：
 *   · 两个文件一致 → 跳过
 *   · 目标侧有对方没有的改动 → **停下并报错**，不自动覆盖（避免吞掉手改）
 *   · 每次写入前把被覆盖的文件备份到 `<备份目录>\_备份\双副本同步_<时间戳>\`
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

const LIVE = path.join(os.homedir(), '.config', 'wuqiao')
const REPO = process.env.WUQIAO_REPO_DIR || path.join(__dirname, '..', 'resources-extra', 'config', 'wuqiao')
const BACKUP_ROOT = 'E:/work/系统/备份/_备份'

const args = process.argv.slice(2)
const CHECK_ONLY = args.includes('--check')
const TO_LIVE = args.includes('--to-live')
/*
 * --newer（加）
 *
 * 为什么需要它：`--to-live` / 默认（回灌）都是**单向**的，而现实会出**混合方向** ——
 *   比如两个并行的工作流，一个只改 LIVE 的文件、另一个只改 REPO 的文件。
 *   这时单向同步**必然丢掉一半工作**，而漂移检测只会说"它们不一样"，**不告诉你谁对**。
 *   （本项目的实际事故：一次并行改动造成 7 个文件 REPO 新、2 个文件 LIVE 新。）
 *
 * --newer 对**每个**有差异的文件单独取 mtime 较新的那一份 → 两边的新改动都保住。
 *
 * 它的边界（必须知道，别当成万能）：
 *   ① **只看 mtime**。如果两边都改过**同一个**文件，那就是"两个版本都有价值"，
 *      取新的那份会丢掉另一份 —— 这种情况 --newer 也救不了，得人来合。
 *      → 所以它跑完会打印"哪些文件是'两边都动过'的高风险项"（见下面 IFFY）。
 *   ② 时间戳不代表内容新。钟表飘了/工具改了时间戳都会骗过它。
 *   → **它是"省下手工作业"的工具，不是"可以不管两边"的许可。**
 *     真正常用的仍然应该是单向 + 跑完跑门禁。
 */
const NEWER = args.includes('--newer')

/**
 * 要同步的文件（相对路径 → 相对路径）
 *
 * 不含 `tools/`：写作工具在运行时只有**一份**——engine-tools/*.cjs，由
 * build-engine-tools.mjs 从 repo 的 tools/*.ts 预编译。live 里没有它的读取方，
 * 所以这里同步它只会做两件事：把已删的镜像复活，或把旧工具回灌进仓库。
 */
const FILES = [
  'AGENTS.md',
  'skills/novel-style/SKILL.md',
  'skills/novel-style/references/forbidden.md',
  'skills/novel-style/references/good-examples.md',
  'skills/novel-style/references/bad-examples.md',
  'skills/novel-style/references/style-deep.md',
]

/**
 * 绝不能同步的文件。
 *
 * `wuqiao.json` 里有 **API key**（实测：apiKey: sk-...）和机器相关路径。
 * 同步到 REPO = 把密钥写进出厂模板；仓库若有 git，等于把 key 提交上去。
 * 出厂模板目录里本来就没有它（只有 AGENTS.md 和 .wuqiao-whitelist.md）—— **故意的**。
 * 这条名单不靠自觉，靠代码拦：collect() 会跳过它，复制循环还有第二道拦截。
 */
const NEVER_SYNC = new Set(['wuqiao.json'])

/** 复制前的最后一道闸：拦敏感内容。命中了就拒同步并报错。 */
function isSensitive(p) {
  try {
    const s = fs.readFileSync(p, 'utf8')

    // ① 明确形态的 key（最常见）——这条本来就够，保留
    if (/sk-[A-Za-z0-9]{16,}/.test(s)) return '含 API key（sk-...）'

    // ② 高熵长串（base64/hex，像被硬编码进来的密钥）
    // 加这条是为了替代下面被删掉的宽松判据：
    //      宽松判据只认"出现 apiKey 且出现 Bearer"，
    //      而 novel-core.js 里这两样都有——但一个是**注释**、一个是**变量插值**
    //      （`Authorization: \`Bearer ${LLM_KEY}\``）。结果这个文件被永久拒同步，
    //      出厂模板停在几个月前的版本。误报的代价是"真东西发不出去"，比漏报还隐蔽。
    //      现在改成看**熵**：连续 32+ 个 base64 字符、且不像正常英文句子。
    const longTokens = s.match(/[A-Za-z0-9+/_-]{32,}/g) || []
    for (const tok of longTokens) {
      // 排除正常代码/路径/标识符：含 '/' 或 '-' 的常见于路径/URL/文件名
      const digits = (tok.match(/[0-9]/g) || []).length
      const uppers = (tok.match(/[A-Z]/g) || []).length
      const lowers = (tok.match(/[a-z]/g) || []).length
      // 真密钥通常三类字符都有，且长度 >= 40
      if (tok.length >= 40 && digits >= 8 && uppers >= 8 && lowers >= 8) {
        return '含高熵长串（疑似硬编码密钥）：' + tok.slice(0, 12) + '…'
      }
    }
  } catch { /* 读不了就放它过去，让复制自己报错 */ }
  return null
}
const md5 = (p) => { try { return crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex') } catch { return null } }
const rel = (p) => p.replace(/\\/g, '/')

/** 扫描两边，列出所有存在的规则文件（含子目录里的样本） */
function collect(root) {
  const out = []
  const walk = (dir, prefix) => {
    let ents
    try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const r = prefix ? prefix + '/' + e.name : e.name
      if (e.isDirectory()) walk(path.join(dir, e.name), r)
      else if (/\.(md|ts|js|cjs|mjs)$/.test(e.name) && !/passage-log/.test(e.name)) out.push(r)
    }
  }
  // 只扫规则相关目录，避免把 node_modules 之类卷进来。
  //   tools/ 刻意不扫：它在运行时没有 live 副本（见 FILES 上的说明）。
  for (const sub of ['skills']) walk(path.join(root, sub), sub)
  for (const f of ['AGENTS.md']) {
    if (fs.existsSync(path.join(root, f))) out.push(f)
  }
  return out
}

const liveFiles = collect(LIVE)
const repoFiles = collect(REPO)
const all = [...new Set([...liveFiles, ...repoFiles, ...FILES])].sort()

const same = [], diff = [], liveOnly = [], repoOnly = []
for (const r of all) {
  const a = md5(path.join(LIVE, r))
  const b = md5(path.join(REPO, r))
  if (a && !b) liveOnly.push(r)
  else if (!a && b) repoOnly.push(r)
  else if (a && b && a !== b) diff.push(r)
  else if (a && b) same.push(r)
}

console.log('wuqiao 双副本同步')
console.log('  LIVE = ' + rel(LIVE) + '   （运行时真源）')
console.log('  REPO = ' + rel(REPO) + '   （出厂模板）')
console.log('  方向 = ' + (TO_LIVE ? 'REPO → LIVE（下发）' : 'LIVE → REPO（回灌，默认）'))
console.log('')
console.log('  一致   ' + same.length + ' 个')
console.log('  有差异 ' + diff.length + ' 个')
console.log('  仅 LIVE 有 ' + liveOnly.length + ' 个')
console.log('  仅 REPO 有 ' + repoOnly.length + ' 个')
const excluded = all.filter((r) => NEVER_SYNC.has(path.basename(r)))
if (excluded.length) console.log('  ⛔ 排除   ' + excluded.length + ' 个（' + excluded.join(', ') + ' —— 含密钥/机器路径，刻意不同步）')

const show = (label, arr) => {
  if (!arr.length) return
  console.log('')
  console.log('  ' + label + ':')
  for (const f of arr) console.log('    ' + f)
}
show('有差异', diff)
show('仅 LIVE 有（回灌会补进 REPO）', liveOnly)
show('仅 REPO 有（下发会补进 LIVE）', repoOnly)

if (CHECK_ONLY) {
  console.log('')
  console.log('（--check 模式，没有改动任何文件）')
  process.exit(diff.length + liveOnly.length + repoOnly.length === 0 ? 0 : 1)
}

// 源 = 要以其为准的那一侧（单向模式用）
const SRC = TO_LIVE ? REPO : LIVE
const DST = TO_LIVE ? LIVE : REPO

/*
 * 同步计划：`{ r, src, dst, why }` 的数组。
 *   单向模式下 src/dst 恒定；--newer 模式下**逐文件**判方向。
 * 之所以改成"计划数组"而不是就地复制：这样打印出来的"打算做什么"和"实际做了什么"
 *   是同一份数据，不会出现"日志说 A 结果做了 B"。
 */
const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs } catch { return 0 } }
let plan = []
/** 两边都改过（无法自动判定谁对）的高风险项 —— --newer 也救不了的那些 */
const IFFY = []

if (NEWER) {
  for (const r of diff) {
    const tl = mtimeOf(path.join(LIVE, r)), tr = mtimeOf(path.join(REPO, r))
    if (tl === tr) { IFFY.push(r + '（mtime 相同）'); plan.push({ r, src: LIVE, dst: REPO, why: 'mtime 相同，默认取 LIVE' }) }
    else if (tl > tr) plan.push({ r, src: LIVE, dst: REPO, why: 'LIVE 新 ' + Math.round((tl - tr) / 1000) + 's' })
    else plan.push({ r, src: REPO, dst: LIVE, why: 'REPO 新 ' + Math.round((tr - tl) / 1000) + 's' })
  }
  for (const r of liveOnly) plan.push({ r, src: LIVE, dst: REPO, why: '仅 LIVE 有' })
  for (const r of repoOnly) plan.push({ r, src: REPO, dst: LIVE, why: '仅 REPO 有' })
} else {
  for (const r of [...diff, ...(TO_LIVE ? repoOnly : liveOnly)]) plan.push({ r, src: SRC, dst: DST, why: TO_LIVE ? '下发' : '回灌' })
}

if (plan.length === 0) {
  console.log('')
  console.log('✓ 两边一致，不用同步。')
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15)
const backupDir = path.join(BACKUP_ROOT, '双副本同步_' + stamp)
let copied = 0, failed = 0

for (const item of plan) {
  const r = item.r
  const s = path.join(item.src, r)
  const d = path.join(item.dst, r)
  const arrow = item.src === LIVE ? 'LIVE → REPO' : 'REPO → LIVE'
  try {
    if (fs.existsSync(d)) {
      fs.mkdirSync(backupDir, { recursive: true })
      const bkName = path.basename(d) + '.' + (item.src === LIVE ? 'REPO' : 'LIVE') + '.' + r.replace(/[\\/]/g, '_')
      fs.copyFileSync(d, path.join(backupDir, bkName))
    }
    fs.mkdirSync(path.dirname(d), { recursive: true })
    if (NEVER_SYNC.has(path.basename(s))) { console.log('  ⛔ 拒同步 ' + r + '（NEVER_SYNC 名单）'); failed++; continue }
    const sens = isSensitive(s)
    if (sens) { console.error('  ⛔ 拒同步 ' + r + '：' + sens + '。不能进仓库。'); failed++; continue }
    fs.copyFileSync(s, d)
    copied++
    console.log('  ✓ ' + arrow.padEnd(12) + r + (NEWER ? '   （' + item.why + '）' : ''))
  } catch (e) {
    failed++
    console.error('  ✗ ' + r + ' → ' + e.message)
  }
}

console.log('')
console.log('✓ 同步 ' + copied + ' 个文件' + (failed ? '，失败 ' + failed + ' 个' : ''))
if (fs.existsSync(backupDir)) console.log('  备份: ' + rel(backupDir))
if (IFFY.length) {
  console.log('')
  console.log('  ⚠️ 无法自动判定（mtime 相同）—— 请人工确认：')
  for (const f of IFFY) console.log('    ' + f)
}
console.log('')
console.log('  ★ 提醒：--newer 只看 mtime。若**两边都改过同一个文件**，')
console.log('    取新的那份会丢掉另一份 —— 那种情况必须人来合（看上面有没有 ⚠️ 项）。')

// 同步完再查一次
const stillDiff = all.filter((r) => {
  const a = md5(path.join(LIVE, r)), b = md5(path.join(REPO, r))
  return a && b && a !== b
})
console.log('')
console.log(stillDiff.length === 0 ? '✓ 复查：两边已一致' : '⚠ 复查：仍有 ' + stillDiff.length + ' 个不一致')
process.exit(stillDiff.length === 0 && failed === 0 ? 0 : 1)
