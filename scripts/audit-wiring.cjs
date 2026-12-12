#!/usr/bin/env node
/**
 * 断链审计 —— 专查「写了但没接上」这一类问题
 *
 * 为什么要有：这个项目反复出现同一类事故——规则写进文档没人读、指标算了没人看、
 * 日志说"注入 3 段"其实一个字节没送到、同一个语义两份实现各自漂移。
 * 这些都不是 bug，是**接线断了**。断链不会报错，只会安静地失效。
 *
 * 五类检查：
 *   ① 导出了没人调（novel-core / novel-metrics 的导出名，tools 里无人使用）
 *   ② 写了没人读（产出物只有写方、没有读方）
 *   ③ 有文件没文档（工具存在，但 AGENTS.md 和任何 skill 里都没提它 → 模型不知道有这东西）
 *   ④ 同一语义多份实现（两份高度相似的词表/数组）
 *   ⑤ 同一阈值多个值（同一个指标在不同文件里写了不同数字）
 *
 * 用法：
 *   node scripts/audit-wiring.cjs             # 报告 + 有问题 exit 1
 *   node scripts/audit-wiring.cjs --json      # 机器可读
 *
 * 白名单：scripts/audit-wiring.allowlist.json（每条要写理由）
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = process.env.AUDIT_ROOT ? path.resolve(process.env.AUDIT_ROOT) : path.join(__dirname, '..')

/* ── 量具自检 ──────────────────────────────────────────────────
 * 审计器自己从来没被验证过：它报「0 处断链」可能只是因为检测逻辑坏了。
 * 所以在一个临时目录里种六类已知缺陷，要求每一类都被抓到——抓不到就说明量具坏了，
 * 这时候它给的绿灯一文不值。 */
if (process.argv.includes('--selftest')) {
  const os = require('node:os')
  const cp = require('node:child_process')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-selftest-'))
  const T = path.join('resources-extra', 'config', 'wuqiao')
  const w = (rel, s) => {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, s, 'utf-8')
  }
  // ① 死导出：deadExport 只在导出表里出现
  w(path.join(T, 'tools', 'novel-core.js'), 'module.exports = {\n  deadExport,\n  usedExport,\n}\n')
  w(path.join(T, 'tools', 'novel-metrics.js'), 'module.exports = {\n  buildBaseline,\n}\n')
  w(path.join(T, 'tools', 'use.js'), 'const x = usedExport(1)\n')
  // ② 只写不读
  w(path.join(T, 'tools', 'novel_write_chapter.ts'), "const f = '.stylecheck-第1章.json'\n")
  // ③ 工具没文档
  w(path.join(T, 'tools', 'novel_undocumented_tool.ts'), 'export default 1\n')
  // ④ 文档点名了不存在的文件
  w(path.join(T, 'AGENTS.md'), '跑 不存在的脚本.cjs 就有了\n')
  // ⑤ 两份一样的词表
  const arr = "['大概', '也许', '恐怕', '想必', '估计', '按理']"
  w(path.join(T, 'tools', 'a.cjs'), 'const A = ' + arr + '\n')
  w(path.join(T, 'tools', 'b.cjs'), 'const B = ' + arr + '\n')
  // ⑥ 同一指标两个值
  w(path.join(T, 'skills', 's', 'SKILL.md'), '# s\n动作密度 0.11\n')
  w(path.join(T, 'tools', 'c.cjs'), '// 动作密度 0.22\n')
  // ⑦ 同名脚本两份实现（内容不同）
  w(path.join(T, 'scripts', 'audit.cjs'), 'console.log(1)\n')
  w(path.join('scripts', 'audit.cjs'), 'console.log(2)\n')
  w(path.join('src', 'x.ts'), 'export const a = 1\n')
  const r = cp.spawnSync(process.execPath, [__filename, '--json'], {
    env: { ...process.env, AUDIT_ROOT: dir },
    encoding: 'utf-8',
  })
  let out = {}
  try { out = JSON.parse(r.stdout || '{}') } catch { /* 解析失败下面会报 */ }
  const expect = ['exported_unused', 'write_no_read', 'undocumented_tool', 'doc_missing_file', 'duplicate_impl', 'duplicate_file', 'threshold_conflict']
  const names = { exported_unused: '①导出了没人调', write_no_read: '②写了没人读', undocumented_tool: '③有文件没文档', doc_missing_file: '④文档点名文件不存在', duplicate_impl: '⑤同一语义两份实现', duplicate_file: '⑦同名脚本两份实现', threshold_conflict: '⑥同一阈值多个值' }
  let bad = 0
  console.log('断链审计 · 量具自检')
  console.log('='.repeat(60))
  for (const k of expect) {
    const n = Array.isArray(out[k]) ? out[k].length : -1
    const ok = n > 0
    if (!ok) bad++
    console.log((ok ? '[PASS] ' : '[FAIL] ') + names[k] + ' 抓到 ' + n + ' 处')
  }
  fs.rmSync(dir, { recursive: true, force: true })
  console.log(bad === 0 ? '\n量具可靠（七类都能抓到）' : '\n量具不可靠：' + bad + ' 类抓不到，它的绿灯不能信')
  process.exit(bad === 0 ? 0 : 1)
}

const JSON_OUT = process.argv.includes('--json')

const SCAN_ROOTS = ['src', 'electron', 'scripts', path.join('resources-extra', 'config', 'wuqiao')]
const EXTS = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.md', '.json', '.jsonl'])
/* engine-tools 是 scripts/build-engine-tools.mjs 的**生成产物**（已 gitignore）：
 *   里面是 esbuild 打包后的 zod 等第三方代码，注释里满是 `locales/ar.cjs`、
 *   `util.cjs` 这类原始路径，扫进来会把 88 个依赖内部文件名报成"文档点名但文件不存在"，
 *   同一份词表在两个产物里各存一份又会报成"词表重复"。整目录跳过，只看真源 tools/*.ts。 */
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|dist|dist-electron|engine-tools|release|release-source|Temp|corpus|\.wuqiao)([\\/]|$)/
const SKIP_FILE = /\.(bak|bak2|log|png|jpg|jpeg|gif|ico|exe|dll|gguf|arrow|lance|db|zip)$|\.bak-|\.bak2-/i

function walk(dir, out) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    /* 跳过判断必须用**相对 ROOT 的路径**。
     *   用绝对路径会误伤：仓库本身放在 ...\Temp\... 或 ...\release\... 下时，
     *   整个仓库都被当成要跳过 → 审计静默返回 0 处断链（量具自检就是这么发现的）。 */
    const relPath = path.relative(ROOT, p)
    if (SKIP_DIR.test(relPath)) continue
    if (e.isDirectory()) walk(p, out)
    else if (EXTS.has(path.extname(e.name).toLowerCase()) && !SKIP_FILE.test(e.name)) out.push(p)
  }
  return out
}

const files = []
for (const r of SCAN_ROOTS) walk(path.join(ROOT, r), files)
const SELF = path.resolve(__filename)
const text = new Map()
for (const f of files) {
  // 审计脚本自己就写着这些标记名——把自己算成"读方"会让这一类永远报不出来
  if (path.resolve(f) === SELF) continue
  try { text.set(f, fs.readFileSync(f, 'utf-8')) } catch { /* 跳过读不了的 */ }
}
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')
const all = [...text.entries()]

function loadAllowlist() {
  const p = path.join(ROOT, 'scripts', 'audit-wiring.allowlist.json')
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')) } catch { return {} }
}
const allow = loadAllowlist()
const allowed = (cat, key) => (allow[cat] || []).some((e) => (typeof e === 'string' ? e === key : e.key === key))

/* ── 豁免自证 ──────────────────────────────────────────────────
 * 白名单最危险的地方不是"挡错了"，是**它一直在那里，但它挡的东西早就没了**：
 * 问题修掉、文件删掉，豁免条目留着，于是同类问题下次再出现时被静默挡掉，
 * 而且没有任何人会发现。所以每条豁免都要自证：
 *   · 指向文件的类别（write_no_read / duplicate_impl / duplicate_file）——
 *     key 里点到的文件名必须真实存在，否则算陈旧豁免，直接报失败；
 *   · 所有类别 —— 必须有理由（少于 10 字等于没写）。
 */
const PATH_KEYED = new Set(['write_no_read', 'duplicate_impl', 'duplicate_file'])
function allowlistProblems() {
  const problems = []
  for (const [cat, entries] of Object.entries(allow)) {
    if (cat.startsWith('_') || !Array.isArray(entries)) continue
    for (const e of entries) {
      const key = typeof e === 'string' ? e : e && e.key
      const reason = typeof e === 'string' ? '' : String((e && e.reason) || '')
      if (!key) {
        problems.push(cat + '：有一条没写 key')
        continue
      }
      if (reason.trim().length < 10) problems.push(cat + '：' + key + ' 没写理由（少于 10 字等于没写）')
      if (!PATH_KEYED.has(cat)) continue
      const names = String(key).match(/[\w\u4e00-\u9fa5.-]+\.(?:ts|tsx|js|cjs|mjs|json|md|ps1)/g) || []
      if (names.length === 0) {
        problems.push(cat + '：' + key + ' 里没有可核对的文件名')
      } else if (!names.some((n) => files.some((f) => path.basename(f) === path.basename(n)))) {
        problems.push(cat + '：' + key + ' 指向的文件已经不在了（陈旧豁免，删掉这一条）')
      }
    }
  }
  return problems
}

const report = { exported_unused: [], write_no_read: [], undocumented_tool: [], doc_missing_file: [], duplicate_impl: [], duplicate_file: [], threshold_conflict: [] }

// ── ① 导出了没人调 ────────────────────────────────────────────
const CORE = path.join(ROOT, 'resources-extra/config/wuqiao/tools/novel-core.js')
const METRICS = path.join(ROOT, 'resources-extra/config/wuqiao/tools/novel-metrics.js')
for (const lib of [CORE, METRICS]) {
  const src = text.get(lib)
  if (!src) continue
  const m = src.match(/module\.exports\s*=\s*\{([\s\S]*?)\n\}/)
  if (!m) continue
  const names = m[1]
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter((l) => l && !l.startsWith('*') && !l.startsWith('/*'))
    .flatMap((l) => l.split(','))
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z_$][\w$]*$/.test(s))
  for (const name of new Set(names)) {
    let uses = 0
    for (const [f, t] of all) {
      if (f === lib) continue
      if (!f.includes('tools')) continue
      // 用 `name(` / `name,` / `name }` 形式计数；允许 `core.name(` 这种点调用
      const re = new RegExp(`(?<![\\w$])${name.replace(/[$]/g, '\\$')}\\s*[(,})\\]]`, 'g')
      uses += (t.match(re) || []).length
    }
    if (uses === 0 && !allowed('exported_unused', name)) {
      report.exported_unused.push({ key: name, lib: rel(lib) })
    }
  }
}

// ── ② 写了没人读 ──────────────────────────────────────────────
const MARKERS = [
  '.stylecheck-', '.lint-', '.writing-progress.json', 'kb-synced.json',
  'kb-rebuild.done', 'passage-log.txt', '.wuqiao-whitelist.md',
  'current-book.json', 'ai-word-bank.json', 'last-crash.json',
]
for (const marker of MARKERS) {
  const hits = all.filter(([, t]) => t.includes(marker)).map(([f]) => rel(f))
  /* 读方必须是**代码**。文档里提到文件名（比如 skill 里写「不要用 .stylecheck」）
   * 不算接线；把它算成读方，这一类问题就永远报不出来。 */
  const codeHits = hits.filter((h) => /\.(ts|tsx|js|cjs|mjs)$/.test(h))
  /* 写方 = novel-core / novel_write_chapter（产出这两个文件的就这两处）。
   *   其余任何代码文件提到它，就算有读方。 */
  const WRITERS = /tools\/(novel-core|novel_write_chapter)\./
  const hasReader = codeHits.some((h) => !WRITERS.test(h))
  /* 只在"有人写、没人读"时报警。
   *   全仓都没提到某个标记名 = 这个功能根本不存在，不是断链（别制造噪音）。 */
  if (codeHits.length > 0 && !hasReader && !allowed('write_no_read', marker)) {
    report.write_no_read.push({ key: marker, files: codeHits.slice(0, 4) })
  }
  void hits
}

// ── ③ 有文件没文档 ────────────────────────────────────────────
const TOOLS_DIR = path.join(ROOT, 'resources-extra/config/wuqiao/tools')
const DOC_FILES = [path.join(ROOT, 'resources-extra/config/wuqiao/AGENTS.md')]
const SKILLS_DIR = path.join(ROOT, 'resources-extra/config/wuqiao/skills')
walk(SKILLS_DIR, DOC_FILES)
const docs = DOC_FILES.map((f) => text.get(f) || '').join('\n')
/* 只要求「模型能调的工具」有文档（novel_*.ts + web-search.ts）。
 *   .cjs 是开发期量具/脚本，模型不需要知道它们存在——算进这一条只会制造噪音。 */
let toolFiles = []
try { toolFiles = fs.readdirSync(TOOLS_DIR).filter((f) => /^novel_.*\.ts$/.test(f) || f === 'web-search.ts') } catch { /* none */ }
for (const f of toolFiles) {
  const name = f.replace(/\.(ts|js|cjs)$/, '')
  if (!docs.includes(name) && !allowed('undocumented_tool', name)) {
    report.undocumented_tool.push({ key: name, file: 'tools/' + f })
  }
}

// ── ⑥ 文档里点名了、但文件不存在 ─────────────────────────────
/* 反向检查：文档叫模型去调 `xxx`，而 `xxx` 根本不存在 —— 模型会一直调失败，
 *   或者更糟：它调不动就自己编一套。这一类在项目里出现过（「压摘要.cjs」、
 *   「能力登记检查.cjs」都是文档里有、仓库里没有）。 */
const KNOWN_TOOL_FILES = new Set()
// 已知文件 = 仓库里所有被扫描到的文件名 + 根目录/脚本目录里的文件名（去扩展名）
const addName = (f) => KNOWN_TOOL_FILES.add(path.basename(f).replace(/\.(ts|tsx|js|cjs|mjs|mts|json|json5|ps1|bat|md)$/i, ''))
for (const f of files) addName(f)
for (const dir of [ROOT, path.join(ROOT, 'scripts'), TOOLS_DIR]) {
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (!e.isDirectory()) addName(e.name) } catch { /* none */ }
}
const mentioned = new Set()
// novel_xxx 形式（工具名）——只查文档，代码注释里提到工具名很常见
for (const m of docs.matchAll(/\bnovel_[a-z][a-z0-9_]{2,}/g)) mentioned.add(m[0])
/* xxx.cjs / xxx.mjs 形式（量具/脚本）——**代码注释也算**。
 *   注释里写「跑 压摘要.cjs 就有了」，而那个文件根本不存在：
 *   下一个人（或下一次的我）照着做会一直失败，然后自己编一套。
 *   这类"指向不存在文件的说明"必须一并查。 */
const codeAndDocs = all
  .filter(([f]) => /\.(ts|tsx|js|cjs|mjs|md)$/.test(f))
  .map(([, t]) => t)
  .join('\n')
/* 注意不能用 `\b`：JS 的 \b 基于 \w，中文不是 \w，所以 `\b压摘要\.cjs` 永远匹配不上——
 *   而这个项目的脚本恰好全是中文名。这类"量具自己挂错方向"的错正是自检要抓的。
 *   破折号同理：`(?<![\w])` 允许从 `check-css-health.cjs` 的 `css-health` 处起匹配，
 *   抓到的残名永远不在文件表里 → 一个真实存在的脚本被报成"点名但不存在"。所以连 `-` 一起排除。 */
for (const m of codeAndDocs.matchAll(/(?<![\w-])([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5\w-]{1,30})\.(cjs|mjs)/g)) mentioned.add(m[1])

/* 程序自己在临时目录里拼出来的文件名不算"文档点名"：
 *   `path.join(tmp, 'bundle.cjs')` 是运行时生成的产物，仓库里本来就不该有它，
 *   照着注释去跑也不会失败。把它们从候选里摘掉，避免把生成物误报成失踪脚本。 */
const constructed = new Set()
for (const [f, t] of all) {
  if (!/\.(ts|tsx|js|cjs|mjs)$/.test(f)) continue
  for (const m of t.matchAll(/\bpath\.join\((?:[^()]|\([^()]*\))*?['"`]([\w.-]+\.(?:cjs|mjs))['"`]/g)) constructed.add(m[1].replace(/\.(cjs|mjs)$/, ''))
}
for (const name of mentioned) {
  if (KNOWN_TOOL_FILES.has(name) || KNOWN_TOOL_FILES.has('.' + name)) continue
  // novel-pacing → novel_pacing 这类写法差异
  if (KNOWN_TOOL_FILES.has(name.replace(/-/g, '_'))) continue
  if (constructed.has(name)) continue
  if (allowed('doc_missing_file', name)) continue
  report.doc_missing_file.push({ key: name })
}

// ── ⑦ 同名脚本两份实现（各存一份，迟早分叉）────────────────────
/* 同一个脚本名出现在两个目录、内容还不一样 —— 这类分叉最坑：
 *   改了一份，另一份还在被别处用，谁都不知道该信哪个。
 *   实测：bookVoiceAudit.js 在 scripts/ 和 wuqiao/scripts/ 各一份，
 *   一份带"基线不可信"的警语、另一份没有，还在拿 AI 稿的 0.18 当强判别证据。 */
const byName = new Map()
for (const f of files) {
  if (!/\.(ts|tsx|js|cjs|mjs)$/.test(f)) continue
  const base = path.basename(f)
  if (!byName.has(base)) byName.set(base, [])
  byName.get(base).push(f)
}
for (const [base, list] of byName) {
  if (list.length < 2) continue
  const bodies = new Set(list.map((f) => (text.get(f) || '').replace(/\s+/g, '')))
  if (bodies.size <= 1) continue   // 内容一样 = 无害的镜像
  const key = base + ' → ' + list.map((f) => rel(f)).join(' / ')
  if (allowed('duplicate_impl', key) || allowed('duplicate_impl', base)) continue
  report.duplicate_file.push({ key, files: list.map((f) => rel(f)) })
}

// ── ④ 同一语义多份实现 ─────────────────────────────────────────
function cnArrayLiterals(src) {
  const out = []
  const re = /\[([^\[\]]{20,4000})\]/g
  let m
  while ((m = re.exec(src)) !== null) {
    const strs = [...m[1].matchAll(/['"]([^'"]{1,8})['"]/g)].map((x) => x[1]).filter((s) => /[\u4e00-\u9fa5]/.test(s))
    if (strs.length >= 6) out.push(strs)
  }
  return out
}
const toolSrcFiles = all.filter(([f]) => f.includes('tools') && /\.(js|cjs|ts)$/.test(f))
const arrays = []
for (const [f, t] of toolSrcFiles) for (const a of cnArrayLiterals(t)) arrays.push({ file: rel(f), set: new Set(a) })
for (let i = 0; i < arrays.length; i++) {
  for (let j = i + 1; j < arrays.length; j++) {
    const A = arrays[i].set, B = arrays[j].set
    const inter = [...A].filter((x) => B.has(x)).length
    const jac = inter / (A.size + B.size - inter)
    if (jac >= 0.5 && A.size >= 6) {
      const key = arrays[i].file + ' ↔ ' + arrays[j].file
      if (!allowed('duplicate_impl', key)) report.duplicate_impl.push({ key, jaccard: Number(jac.toFixed(2)), size: A.size })
    }
  }
}

// ── ⑤ 同一阈值多个值 ─────────────────────────────────────────
const THRESHOLDS = [
  { name: '动作密度', re: /动作密度[^\n]{0,16}?(0\.\d+)/g },
  { name: '动作句占比%', re: /动作句[^\n]{0,16}?(\d{1,2})\s*%/g },
  { name: '自由间接%', re: /自由间接[^\n]{0,16}?(\d{1,2}(?:\.\d)?)\s*%/g },
  { name: '信息密度/百字', re: /(?:每百字新?信息|信息密度)[^\n]{0,16}?(\d\.\d{1,2})/g },
  { name: '比喻/千字', re: /比喻[^\n]{0,12}?(0\.\d+)[^\n]{0,6}\/千字/g },
  { name: '对话占比%', re: /对话[^\n]{0,12}?(\d{2}(?:\.\d)?)\s*%/g },
]
for (const t of THRESHOLDS) {
  const vals = new Map()
  for (const [f, src] of all) {
    if (!/\.(md|js|cjs|ts)$/.test(f)) continue
    let m
    const re = new RegExp(t.re.source, 'g')
    while ((m = re.exec(src)) !== null) {
      const v = m[1]
      if (!vals.has(v)) vals.set(v, [])
      if (vals.get(v).length < 3) vals.get(v).push(rel(f))
    }
  }
  if (vals.size > 1 && !allowed('threshold_conflict', t.name)) {
    report.threshold_conflict.push({
      key: t.name,
      values: [...vals.entries()].map(([v, fs_]) => ({ value: v, where: fs_ })),
    })
  }
}

// ── 输出 ─────────────────────────────────────────────────────
const allowProblems = allowlistProblems()
report.allowlist_stale = allowProblems
const total = Object.values(report).reduce((a, v) => a + v.length, 0)
if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2))
  process.exit(total === 0 ? 0 : 1)
}

const line = (s) => console.log(s)
line('='.repeat(72))
line('断链审计 —— 写了但没接上的一律报出来')
line('='.repeat(72))
line('扫描 ' + files.length + ' 个文件（src / electron / scripts / wuqiao）')
line('')

line('① 导出了没人调：' + report.exported_unused.length)
for (const x of report.exported_unused) line('   · ' + x.key + '   (' + x.lib + ')')
line('')
line('② 写了没人读：' + report.write_no_read.length)
for (const x of report.write_no_read) line('   · ' + x.key + '   ' + x.files.join(' , '))
line('')
line('③ 有文件没文档（模型不知道有这工具）：' + report.undocumented_tool.length)
for (const x of report.undocumented_tool) line('   · ' + x.key + '   (' + x.file + ')')
line('')
line('④ 文档点名但文件不存在：' + report.doc_missing_file.length)
for (const x of report.doc_missing_file) line('   · ' + x.key)
line('')
line('⑤ 同一语义多份实现（词表重复）：' + report.duplicate_impl.length)
for (const x of report.duplicate_impl) line('   · ' + x.key + '   jaccard=' + x.jaccard + ' 词数=' + x.size)
line('')
line('⑦ 同名脚本两份实现：' + report.duplicate_file.length)
for (const x of report.duplicate_file) line('   · ' + x.key)
line('')
line('⑥ 同一阈值多个值：' + report.threshold_conflict.length)
for (const x of report.threshold_conflict) {
  line('   · ' + x.key + ' → ' + x.values.map((v) => v.value + '（' + v.where[0] + '）').join(' / '))
}
line('')
line('⑧ 豁免自证（白名单不能替人挡已经不存在的问题）：' + allowProblems.length)
for (const p of allowProblems) line('   · ' + p)
/* 把"这次被豁免挡掉了什么"也打出来：挡了却看不见，等于把审计悄悄关掉 */
const allowCount = Object.entries(allow)
  .filter(([k, v]) => !k.startsWith('_') && Array.isArray(v))
  .reduce((n, [, v]) => n + v.length, 0)
line('   （本次共 ' + allowCount + ' 条豁免生效，清单见 scripts/audit-wiring.allowlist.json）')
line('')
line(total + allowProblems.length === 0 ? '✓ 没有断链' : '✗ 共 ' + (total + allowProblems.length) + ' 处断链')
process.exit(total + allowProblems.length === 0 ? 0 : 1)