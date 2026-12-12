/**
 * check-corpus.cjs —— 仓库内「样本正文」扫描
 *
 * 为什么单独一个脚本、而不是塞进 package.mjs：
 *   · `npm run package` 会先 taskkill 正在跑的 WuQiao，只是"想查一下"的人不该付这个代价；
 *   · 打包前（秒级）和 CI/提交前（随时）要的是同一套判据，复制两份就会分叉。
 *
 * 查四类（都是作品正文或其段落池，外加一条许可残留）：
 *   corpus/      —— 整本或整章正文切片
 *   passages/    —— 按结构切出来的原句池
 *   细读-*.md / 拆书-*.md —— 逐段引用原文的拆解
 *   源码里出现 GPL / AGPL / LGPL / SSPL / CC-BY-NC 的许可头 —— 本项目是 Apache-2.0，
 *     混进强 copyleft 文件等于把整个分发条款换掉新增，按文件内容查）
 *
 * 真要做实验：语料放 `文档/WuQiao/corpus`（运行时读那里，见 novel-metrics resolveCorpusDir），
 *   别放仓库——仓库里有一份，某天就会有一份进包。
 * 确实要带着语料出包做内部验证：set WUQIAO_ALLOW_CORPUS=1（该包不得发布）。
 *
 * 用法：node scripts/check-corpus.cjs        # 0=干净，1=有版权物
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
/** 大目录跳过：node_modules/.git 里同名目录不是"我们的语料" */
const SKIP_DIRS = new Set(['node_modules', '.git', 'release', 'dist', 'dist-electron', '.vite'])
const SCAN_ROOTS = ['resources-extra', 'public', 'prompts', 'docs', 'tools', 'src', 'electron', 'scripts']

/** 会进分发物的文本后缀（二进制与锁文件不读） */
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.css', '.md', '.json', '.txt', '.html', '.yml', '.yaml'])
const MAX_TEXT_BYTES = 512 * 1024

/** 强 copyleft 的许可证头：出现即说明有文件不再受 Apache-2.0 约束 */
const COPYLEFT_MARKER = /(GNU (?:General|Affero|Lesser) Public License|Server Side Public License|SPDX-License-Identifier: (?:GPL|AGPL|LGPL|SSPL)|Creative Commons [^\n]*NonCommercial)/i

function scan() {
  const hits = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const ent of entries) {
      if (SKIP_DIRS.has(ent.name)) continue
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'corpus' || ent.name === 'passages') {
          let n = 0
          try { n = fs.readdirSync(p).filter(x => !x.startsWith('.')).length } catch { n = 0 }
          if (n) hits.push({ rel: path.relative(root, p), note: `${n} 个文件` })
          continue
        }
        walk(p)
      } else if (/^(细读|拆书)-.*\.md$/.test(ent.name)) {
        hits.push({ rel: path.relative(root, p), note: '含原文引用' })
      } else if (TEXT_EXT.has(path.extname(ent.name).toLowerCase())) {
        /* 本脚本自己带着这些判据字样，跳过它自己（否则永远红） */
        if (p === __filename) continue
        let body = ''
        try {
          if (fs.statSync(p).size <= MAX_TEXT_BYTES) body = fs.readFileSync(p, 'utf-8')
        } catch { continue }
        if (COPYLEFT_MARKER.test(body)) {
          hits.push({ rel: path.relative(root, p), note: '含 copyleft 许可头' })
        }
      }
    }
  }
  for (const d of SCAN_ROOTS) walk(path.join(root, d))
  return hits
}

const hits = scan()
if (hits.length === 0) {
  console.log('✓ 仓库内无 corpus / passages / 拆书原文 / copyleft 许可头')
  process.exit(0)
}

const allow = process.env.WUQIAO_ALLOW_CORPUS === '1'
const log = allow ? console.log : console.error
log(`${allow ? '⚠️' : '❌'} 仓库内有不该带的东西（${hits.length} 处）：`)
for (const h of hits) log(`   · ${h.rel}（${h.note}）`)
if (allow) {
  log('   WUQIAO_ALLOW_CORPUS=1 —— 继续，但这个包不得发布。')
  process.exit(0)
}
log('   一旦进包就是「发行包含作品正文」。挪到 文档/WuQiao/corpus 再打包；')
log('   确实要带着做实验：set WUQIAO_ALLOW_CORPUS=1（只能自用）。')
process.exit(1)
