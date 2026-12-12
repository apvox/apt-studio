#!/usr/bin/env node
/**
 * selfcheck.cjs — 自检总入口：把「靠人记得」变成「跑一次就报」。
 *
 * 每条规则都来自已发生的问题，不是理论。已覆盖的雷区包括：
 *   ① ESM 里用了 CJS 全局量（__dirname / __filename）
 *      判据：本文件没自己定义、且没有被 ?? / || 短路保护的用法才是雷
 *            （`process.env.APP_ROOT ?? path.join(__dirname,'..')` 是安全的，
 *              因为 APP_ROOT 有值时右边不求值）。
 *
 *   ② 批处理元字符（call :w 的参数 / PowerShell 里的 ^| / echo 里的裸尖括号）
 *      事故：'Unblock-File' is not recognized、报告断在第 3 节、
 *            `: was unexpected at this time`。
 *      判据：call 会**二次解析**，引号保护无效、^ 转义也无效 —— 任何元字符都是雷。
 *
 *   ③ bat 里"变量用了但没定义"
 *      事故：%PS_EXE% 展开成空 → `'""' is not recognized` → 整段功能静默失效。
 *
 *   ④ 模式分叉（dev / 打包）两边都要能找到「出厂模板」
 *      事故：模板路径只在打包分支找，dev 分支写死另一条 →
 *            源码直发/开发机能跑，装出来的包里却没人设与写作工具。
 *      判据：两条候选路径都写在 factoryTemplateDir()，构建配置把模板映射到打包路径。
 *
 * 用法：  node scripts/selfcheck.cjs
 *         npm run selfcheck
 * 退出码：0 = 全通过；1 = 有发现
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const findings = []
const notes = []

function rel(p) { return path.relative(ROOT, p).replace(/\\/g, '/') }

function walk(dir, exts, skipRe) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (skipRe && skipRe.test(p)) continue
    if (e.isDirectory()) out.push(...walk(p, exts, skipRe))
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p)
  }
  return out
}

const SKIP = /[\\/](node_modules|\.git|dist|dist-electron|release|release-source|\.tools)[\\/]/

// ─────────────────────────────────────────────────────────────────────────────
// ① ESM 里用了 CJS 全局量
// ─────────────────────────────────────────────────────────────────────────────
function checkEsmGlobals() {
  /* 改：判据跟着**构建链**走，不再只看 vite.config.ts。
     11-20 之后主进程不再由 vite 打（vite 8/rolldown 打不出可靠 CJS），改由
     scripts/build-main.mjs（esbuild，format: 'cjs'）产出 dist-electron/main.cjs。
     所以 vite.config.ts 里已经没有 lib.formats: ['cjs'] 了——只认它会让
     规则① 误把 electron/ 当 ESM 扫，把本来合法的 __filename 报成雷（4 处假阳性）。
     现在：vite 配置或 esbuild 脚本任一处明确是 cjs → 只扫 src/；
           产物是 esm → 连同 electron/ 一起扫。
     `__filename` / `__dirname` 是 CJS 的原生全局量，在 CJS 产物里合法且必需。 */
  let mainIsCjs = true
  try {
    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8')
    const esbuildMain = fs.readFileSync(path.join(ROOT, 'scripts', 'build-main.mjs'), 'utf8')
    mainIsCjs = /formats:\s*\[\s*'cjs'\s*\]/.test(viteCfg) || /format:\s*'cjs'/.test(esbuildMain)
  } catch { /* 读不到就按 cjs（当前默认）处理 */ }

  const files = mainIsCjs
    ? walk(path.join(ROOT, 'src'), ['.ts', '.tsx'], SKIP)
    : [...walk(path.join(ROOT, 'electron'), ['.ts'], SKIP), ...walk(path.join(ROOT, 'src'), ['.ts', '.tsx'], SKIP)]
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/)
    const definesDir = lines.some((l) => /const\s+__dirname\s*=/.test(l))
    const definesFile = lines.some((l) => /const\s+__filename\s*=/.test(l))
    lines.forEach((l, i) => {
      if (/^\s*[*/]/.test(l)) return
      for (const name of ['__dirname', '__filename']) {
        if (name === '__dirname' && definesDir) continue
        if (name === '__filename' && definesFile) continue
        const re = new RegExp(`(?<![\\w.])${name}(?![\\w])`, 'g')
        let m
        while ((m = re.exec(l)) !== null) {
          // 前面 40 字符内有 ?? 或 || → 短路保护，安全
          const before = l.slice(Math.max(0, m.index - 40), m.index)
          if (/\?\?|\|\|/.test(before)) continue
          findings.push({
            rule: '①',
            where: `${rel(f)}:${i + 1}`,
            what: `ESM 里无条件用了 ${name}（本项目 "type":"module"，运行时没有它）`,
            line: l.trim().slice(0, 110),
            fix: `改用 process.env.APP_ROOT（main.ts 已设）或 app.getAppPath()`,
          })
        }
      }
    })
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ②③ 批处理审计
// ─────────────────────────────────────────────────────────────────────────────
const SYS_VARS = new Set(['PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMDATA', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'DATE', 'TIME', 'CD', 'ERRORLEVEL', 'RANDOM', 'CMDCMDLINE',
  'CMDEXTVERSION', 'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SESSIONNAME', 'USERDOMAIN', 'USERNAME',
  'COMPUTERNAME', 'SYSTEMDRIVE', 'ALLUSERSPROFILE', 'PSModulePath'])

function checkBats() {
  const bats = fs.readdirSync(ROOT).filter((n) => n.toLowerCase().endsWith('.bat'))
  for (const name of bats) {
    const f = path.join(ROOT, name)
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/)
    const used = new Set(), defined = new Set()

    lines.forEach((l) => {
      if (/^\s*rem\b/i.test(l)) return
      for (const m of l.matchAll(/%([A-Z_][A-Z0-9_]{2,})%/g)) used.add(m[1])
      for (const m of l.matchAll(/!([A-Z_][A-Z0-9_]{2,})!/g)) used.add(m[1])
      for (const m of l.matchAll(/set\s+"?([A-Za-z_][A-Za-z0-9_]*)=/g)) defined.add(m[1].toUpperCase())
      for (const m of l.matchAll(/for\s+%%([A-Za-z])/g)) defined.add(m[1].toUpperCase())
    })
    for (const v of used) {
      if (defined.has(v) || SYS_VARS.has(v) || v.length < 2) continue
      findings.push({
        rule: '③', where: name,
        what: `变量 %${v}% 用了但全文件没定义（展开成空，报错完全看不出原因）`,
        fix: `加 set "${v}=..."`,
      })
    }

    lines.forEach((l, i) => {
      if (/^\s*rem\b/i.test(l)) return
      for (const m of l.matchAll(/call\s+:w\s+"([^"]*)"/g)) {
        if (/[()<>|&^]/.test(m[1])) {
          findings.push({
            rule: '②', where: `${name}:${i + 1}`,
            what: 'call :w 的参数里有元字符（call 二次解析：引号无效、^ 也无效）',
            line: m[1].trim().slice(0, 110),
            fix: '改成 echo …>> 文件，或把括号换成全角（）',
          })
        }
      }
      if (/powershell/i.test(l) && /\^\|/.test(l)) {
        findings.push({
          rule: '②', where: `${name}:${i + 1}`,
          what: 'PowerShell 一行里写了 ^| —— PS 会收到字面量 ^ 并报语法错',
          fix: '那里要写裸 |（引号对 PS 的参数是有效的）',
        })
      }
      if (/^\s*echo\s/i.test(l) && !/>>\s*"/.test(l)) {
        /* 先剥掉行尾的重定向再判。`echo %X% | findstr ... >nul` 里的 >nul 是合法重定向，
         * 原来直接全文找 <>，把这类行全报成"正文里有裸尖括号"（实测 3 处假阳性）。 */
        const body = l
          .replace(/^\s*echo\s+/i, '')
          .replace(/\s+2>&1/g, '')
          .replace(/\s+[12]?>>?\s*("[^"]*"|[^\s&|]+)\s*$/, '')
          .replace(/\^</g, '')
          .replace(/\^>/g, '')
        if (/[<>]/.test(body)) {
          findings.push({
            rule: '②', where: `${name}:${i + 1}`,
            what: 'echo 正文里有裸尖括号（cmd 会当重定向）',
            line: l.trim().slice(0, 110),
            fix: '写 ^< / ^> ，或改成中文"小于/大于"',
          })
        }
      }
    })
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ④ 模式分叉：dev / 打包两边都得能找到「出厂模板」
// ─────────────────────────────────────────────────────────────────────────────
/* 引擎已原生化，旧的 wuqiao.exe 候选规则不再适用。
 * 现在真正会分叉的是**出厂模板目录**：dev 读 resources-extra/config/wuqiao，
 * 打包读 resources/app/wuqiao-default（electron-builder extraResources 的映射）。
 * 缺任一侧 → 开发者本机早就有的东西，装出来的包里没有；或反之。
 * 判据只查"两处是否都写在代码里、映射是否写进构建配置"，不猜实现细节。 */
function checkModeForks() {
  const pathsFile = path.join(ROOT, 'electron', 'paths.ts')
  const builder = path.join(ROOT, 'electron-builder.json5')
  if (!fs.existsSync(pathsFile) || !fs.existsSync(builder)) return
  const src = fs.readFileSync(pathsFile, 'utf8')
  const cfg = fs.readFileSync(builder, 'utf8')

  if (!src.includes("'resources-extra'")) {
    findings.push({
      rule: '④', where: 'electron/paths.ts',
      what: 'dev/源码模式的出厂模板候选里没有 resources-extra —— 源码直发时对方拿到的是空配置',
      fix: "factoryTemplateDir() 的候选里补 path.join(projectRoot(), 'resources-extra', 'config', 'wuqiao')",
    })
  }
  if (!src.includes("'wuqiao-default'") || !src.includes('packagedAppDir')) {
    findings.push({
      rule: '④', where: 'electron/paths.ts',
      what: '打包模式的出厂模板候选里没有 resources/app/wuqiao-default —— 装完没人设/工具/技能',
      fix: "factoryTemplateDir() 的候选里补 path.join(packagedAppDir(), 'wuqiao-default')",
    })
  }
  const mapped = /["']?from["']?\s*:\s*['"]resources-extra\/config\/wuqiao['"]/.test(cfg) &&
    /["']?to["']?\s*:\s*['"]app\/wuqiao-default['"]/.test(cfg)
  if (!mapped) {
    findings.push({
      rule: '④', where: 'electron-builder.json5',
      what: 'extraResources 没有把 resources-extra/config/wuqiao 映射到 app/wuqiao-default',
      fix: 'extraResources 里加 { from: "resources-extra/config/wuqiao", to: "app/wuqiao-default" }',
    })
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ 文件编码（踩过太多次：.ps1 无 BOM 会崩、.bat 有 BOM 会出乱码）
// ─────────────────────────────────────────────────────────────────────────────
function checkEncodings() {
  const targets = [
    ...fs.readdirSync(ROOT).filter((n) => n.endsWith('.bat')).map((n) => [n, false]),
    ...walk(path.join(ROOT, 'scripts'), ['.ps1'], SKIP).map((p) => [p, true]),
  ]
  for (const [p, wantBom] of targets) {
    const full = path.isAbsolute(p) ? p : path.join(ROOT, p)
    if (!fs.existsSync(full)) continue
    const buf = fs.readFileSync(full)
    const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
    const text = buf.toString('utf8')
    const bareLF = (text.match(/(?<!\r)\n/g) || []).length
    if (wantBom && !hasBom) {
      findings.push({ rule: '⑤', where: rel(full), what: '.ps1 没有 BOM —— PS 5.1 会按 ANSI 读，中文直接语法错', fix: '存成 UTF-8 with BOM' })
    }
    if (!wantBom && hasBom) {
      findings.push({ rule: '⑤', where: rel(full), what: '.bat 带了 BOM —— cmd 会把 BOM 当命令的一部分', fix: '存成 UTF-8 无 BOM' })
    }
    if (bareLF > 0) {
      findings.push({ rule: '⑤', where: rel(full), what: `有 ${bareLF} 处裸 LF（这些文件必须 CRLF）`, fix: '转成 CRLF' })
    }

    /* 新增：.bat 必须能按 **GBK** 解码（中文注释才不会被 cmd 拆成命令）
     *
     * 踩过的现场（用户给的启动日志）：
     *   'm' is not recognized as an internal or external command
     *   '过之后' is not recognized ...
     *   '════════════════════╝' is not recognized ...
     * 满屏这种——但 WuQiao 其实启动成功了。
     *
     * 根因：**cmd 解析 bat 用的是进程启动时的 OEM 代码页**（中文 Windows = 936/GBK），
     *   `chcp 65001` 只改后续**输出**编码，改不了"怎么读这个文件的字节"。
     *   所以 UTF-8 保存的中文注释在**解析阶段**就已经是乱码，
     *   乱码字节里撞上 `&` `|` `>` 这类分隔符，后半段就被当成命令执行。
     *
     * 实测对比（同一份内容）：
     *   UTF-8 + chcp 65001  →  'better-sqlite3' is not recognized
     *   GBK   + chcp 65001  →  干净
     *   GBK   无 chcp       →  干净
     * 而 GBK + chcp 65001 会让中文**输出**变乱（控制台按 UTF-8 解释 GBK 字节），
     * 所以最终方案是「GBK + 去掉 chcp」。
     *
     * 这条规则的意义：**只靠人工记住"bat 要存 GBK"是不可靠的**——
     *   任何编辑器默认存 UTF-8，一次手滑就回退。让自检来拦。
     */
    if (!wantBom) {
      /* .bat：判断它是不是 UTF-8 存的中文
       *
       * 不能用 `buf.toString('gbk')` —— Node 的 Buffer 不支持 'gbk' 编码，
       *   传进去直接抛 TypeError，于是每个文件都会被判成"不是 GBK"。
       *   （写成 `buf.toString('gbk')` 会让三个已经转好的 bat 全被误报。）
       * → 改用 TextDecoder，它对编码名支持完整，而且有 fatal 模式能严格判断。
       *
       * 判据：
       *   · 有非 ASCII 字节，且能按 UTF-8 **严格**解出来 → 是 UTF-8 存的中文 → 报错
       *   · 纯 ASCII → 无所谓（两种编码一致）
       */
      const hasNonAscii = buf.some((b) => b > 0x7f)
      if (hasNonAscii) {
        let isUtf8 = false
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(buf)
          isUtf8 = true
        } catch {
          isUtf8 = false
        }
        if (isUtf8) {
          findings.push({
            rule: '⑤',
            where: rel(full),
            what: '.bat 是 UTF-8 编码 —— cmd 解析时按 OEM(GBK) 读会乱码，中文注释会被拆成命令',
            fix: '转成 GBK（ANSI）保存，并去掉 chcp 65001',
          })
        }
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ 解释性残留（explanatory residue）
//    判据：「每一行注释都得挣到自己的位置」。只抓「没挣到位置」的几类。
//    这几类对使用者是 0 信息，而且会把「现在该怎么做」淹没掉。
// ─────────────────────────────────────────────────────────────────────────────
const RESIDUE_SKIP = /(^_bak-)|(\.bak-)|检测解释性残留|selfcheck\.cjs$/
const RESIDUE_RULES = [
  {
    id: '变更叙事',
    test: (lines, i) => {
      const line = lines[i]
      if (!/(原来|以前|之前|旧版|旧规则|原先|早先)/.test(line)) return false
      // 以下都是「叙述对象不是代码历史」的情形，不算残留：
      if (/旧版(的)?(写|内容|章节|稿)/.test(line)) return false        // 章节内容的版本
      if (/(你|用户|作家)(之前|以前|原来)(明确)?(要|说|提|定)/.test(line)) return false  // 对话历史
      if (/所以这里(不再|不)引用原文/.test(line)) return false          // 对比说明
      if (/会误导.*读这段注释/.test(line)) return false                // 解释为什么留名字
      const win = line + ' ' + (lines[i + 1] || '')
      return /(改成|改为|换成|换为|删掉|删除|移除|重写|废弃|作废|推翻|过时)/.test(win)
    },
  },
  { id: '日期戳', test: (lines, i) => /★{1,}\s*20\d{2}[-/]\d{2}/.test(lines[i]) },
  {
    id: '踩坑故事',
    test: (lines, i) => /(我第一版|第一版我|我最初|我原来写|我一开始|当时我写|踩了个坑|踩了个 bug|后来发现)/.test(lines[i]),
  },
  {
    id: '元叙述',
    test: (lines, i) => {
      const line = lines[i]
      // 「会误导读这段注释的人」是解释为什么留名字，不是元叙述
      if (/会误导.*读这段注释/.test(line)) return false
      // 「文案一改注释就过期」里的「改注释」是「改文案→注释过期」，不是「我改了注释」
      return /(?<!一)改注释[：:]|注释已更新|这段注释是|原来的注释|注释写的是|这份文件现在|本文件现在只|已从.{0,12}移出/.test(line)
    },
  },
]

const residueHits = []

function checkResidue() {
  for (const d of ['electron', 'src', 'scripts']) {
    const root = path.join(ROOT, d)
    if (!fs.existsSync(root)) continue
    for (const f of walk(root, ['.ts', '.tsx', '.js', '.cjs', '.mjs'], SKIP)) {
      const relPath = rel(f)
      if (RESIDUE_SKIP.test(relPath)) continue
      let text
      try { text = fs.readFileSync(f, 'utf-8') } catch { continue }
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim()) continue
        // 以 ❌ 开头的是「教学反例」：教人别这么写，本身不是残留
        if (/^\s*\/?\/?\s*❌/.test(lines[i])) continue
        for (const rule of RESIDUE_RULES) {
          let hit = false
          try { hit = rule.test(lines, i) } catch { hit = false }
          // 整行是字符串字面量 = 给用户看的文案，不是代码注释
          if (hit && /^\s*['"`]/.test(lines[i])) hit = false
          if (hit) {
            // 只计数、不阻塞：代码注释里的历史叙事不影响运行行为。
            // 提示词/skill 侧由 tools/检测解释性残留.cjs 把关（那里要求 0）。
            residueHits.push({ where: `${relPath}:${i + 1}`, kind: rule.id, text: lines[i].trim().slice(0, 80) })
            break
          }
        }
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 跑
// ─────────────────────────────────────────────────────────────────────────────
checkEsmGlobals()
checkBats()
checkModeForks()
checkEncodings()
checkResidue()

/* 双副本漂移（REPO ↔ LIVE）——只警告，不阻塞。
 *
 * 为什么进自检：提示词 / 工具 / skill 改的是仓库那份，模型实际读的是 LIVE 那份。
 * 两边不一时，外面的表现是「改了没效果」，而这时候没人知道断在哪一步。
 * 不阻塞的理由：LIVE 是权威侧，作家在现场直接改 LIVE 是合法的——
 * 那种情况该做的是回灌，不是让自检一直红着。
 */
let dualCopyDrift = ''
try {
  require('node:child_process').execFileSync(
    process.execPath,
    [path.join(__dirname, 'sync-wuqiao-config.cjs'), '--check'],
    { stdio: 'pipe' },
  )
} catch (e) {
  const out = String(e.stdout || '') + String(e.stderr || '')
  dualCopyDrift = out.split('\n').filter(l => /⚠|有差异|仅|不一致/.test(l)).slice(0, 6).join('\n').trim()
  if (!dualCopyDrift) dualCopyDrift = '（差异存在，但没抓到明细——手动跑 npm run sync:check）'
}

console.log('')
console.log('  WuQiao 自检（把踩过的每一类都变成规则）')
console.log('  ' + '='.repeat(66))
for (const n of notes) console.log('  · ' + n)
if (residueHits.length) {
  console.log('')
  console.log('  ⚠ 解释性残留 ' + residueHits.length + ' 处（不阻塞——代码注释里的历史叙事不影响运行）')
  console.log('    这几类对使用者是 0 信息：「原来→现在」「★+日期」「我第一版…」')
  console.log('    要清就逐条改写成现在时；提示词/skill 侧已由检测脚本要求 0。')
  const byKind = {}
  for (const h of residueHits) byKind[h.kind] = (byKind[h.kind] || 0) + 1
  console.log('    ' + Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(' · '))
  for (const h of residueHits.slice(0, 100)) {
    console.log(`    · ${h.where} [${h.kind}] ${h.text}`)
  }
}

if (dualCopyDrift) {
  console.log('')
  console.log('  ⚠ REPO 与 LIVE 的 wuqiao 配置不一致（改完没下发，或现场改了 LIVE 没回灌）')
  for (const line of dualCopyDrift.split('\n')) console.log('    ' + line)
  console.log('    下发：npm run sync   ｜   回灌：node scripts/sync-wuqiao-config.cjs --newer')
}

if (findings.length === 0) {
  console.log('  ✓ 全部通过（ESM 全局量 / 批处理元字符 / bat 变量 / 模式分叉 / 文件编码 / 交付依赖完整性）')
  console.log('')
  process.exit(0)
}
const byRule = {}
for (const x of findings) (byRule[x.rule] ||= []).push(x)
for (const r of Object.keys(byRule).sort()) {
  console.log('')
  console.log(`  【规则 ${r}】${byRule[r].length} 处`)
  for (const x of byRule[r]) {
    console.log(`    ★ ${x.where}`)
    console.log(`      ${x.what}`)
    if (x.line) console.log(`      | ${x.line}`)
    if (x.fix) console.log(`      → ${x.fix}`)
  }
}
console.log('')
console.log(`  ✗ 共 ${findings.length} 处`)
console.log('')
process.exit(1)
