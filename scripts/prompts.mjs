#!/usr/bin/env node
/**
 * 提示词同步器 —— prompts/manifest.json 是清单，prompts/*.md 是唯一真源。
 *
 * 为什么需要它：工具运行时读的是 ~/.config/wuqiao/（打包版读 app/wuqiao-default/），
 * 而作家改的是仓库里的 prompts/。中间没有同步，改了就不生效——这正是"摸黑"的来源。
 *
 *   node scripts/prompts.mjs          # 同步：真源 → resources-extra/config/wuqiao/ → ~/.config/wuqiao/
 *   node scripts/prompts.mjs --check  # 只校验：仓库内副本（打包用）的 sha 和真源一致
 *   node scripts/prompts.mjs --audit  # 只校验 L0 的条文内容（防"改回去"和"漏条目"）
 *
 * `--check` 的两个口径修）：
 *   · 仓库内副本（`resources-extra/config/wuqiao/`）**必须**一致 —— 这是随包发布的真源，
 *     不一致就是"改了提示词没同步，打包出去的还是旧的"。
 *   · 本机 live 副本（`~/.config/wuqiao/`）**只在它存在时**比对。CI / 新机器上根本没有
 *     这个目录，以前把"没有 live"也算成 57 项漂移 → 全门禁在干净机器上必红，
 *     于是这条检查被当成"跑不过的门"绕过去，真漂移也就没人看了。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG = path.join(REPO, 'resources-extra', 'config', 'wuqiao')
const LIVE = path.join(os.homedir(), '.config', 'wuqiao')
const STATE = path.join(REPO, 'prompts', '.sync-state.json')
const checkOnly = process.argv.includes('--check')
const auditOnly = process.argv.includes('--audit')
/** live 副本是否参与校验：目录不存在时不比（CI / 新机器没有这个目录，不是漂移） */
const LIVE_EXISTS = fs.existsSync(LIVE)
const checkLive = checkOnly && LIVE_EXISTS

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)

function listFiles(p) {
  if (!fs.existsSync(p)) return []
  const st = fs.statSync(p)
  if (st.isFile()) return [p]
  return fs.readdirSync(p, { withFileTypes: true }).flatMap((d) => {
    const child = path.join(p, d.name)
    return d.isDirectory() ? listFiles(child) : [child]
  })
}

function isInside(child, parent) {
  const rel = path.relative(parent, child)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'prompts', 'manifest.json'), 'utf8'))
const state = { version: manifest.version, syncedAt: new Date().toISOString(), entries: {} }
const drift = []
let written = 0

for (const item of manifest.files) {
  const src = path.join(REPO, item.src)
  const files = listFiles(src)
  if (!files.length) {
    drift.push(`缺失真源：${item.id} → ${item.src}`)
    continue
  }

  const entries = []
  const srcIsDir = fs.statSync(src).isDirectory()
  for (const file of files) {
    const rel = isInside(file, src) ? path.relative(src, file) : path.basename(file)
    const targetRel = srcIsDir ? path.join(item.target, rel) : item.target
    const buf = fs.readFileSync(file)
    entries.push({ rel: targetRel, sha: sha(buf), bytes: buf.length })

    // 真源已经在 config 目录里的（L1/L2 就住在那儿），只往 live 复制
    const srcInConfig = isInside(file, CONFIG)
    const configDest = path.join(CONFIG, targetRel)
    if (!srcInConfig) {
      if (!checkOnly) {
        fs.mkdirSync(path.dirname(configDest), { recursive: true })
        fs.writeFileSync(configDest, buf)
        written++
      } else if (!fs.existsSync(configDest) || sha(fs.readFileSync(configDest)) !== sha(buf)) {
        drift.push(`未同步：${path.relative(REPO, file)} → ${path.relative(REPO, configDest)}`)
      }
    }

    // live 副本（作家本机 wuqiao 实际加载的就是它）
    const liveDest = path.join(LIVE, targetRel)
    if (!checkOnly) {
      fs.mkdirSync(path.dirname(liveDest), { recursive: true })
      fs.writeFileSync(liveDest, buf)
      written++
    } else if (checkLive && (!fs.existsSync(liveDest) || sha(fs.readFileSync(liveDest)) !== sha(buf))) {
      drift.push(`live 副本落后：${path.relative(REPO, file)} → ${liveDest}`)
    }
  }
  state.entries[item.id] = { src: item.src, target: item.target, cap: item.cap, files: entries }
}

if (checkOnly) {
  if (drift.length) {
    console.error(`✗ 提示词副本与真源不一致（${drift.length} 项）：`)
    for (const d of drift) console.error('  - ' + d)
    console.error('\n跑 `npm run prompts:sync` 同步。')
    process.exit(1)
  }
  console.log(`✓ 提示词副本与真源一致（${Object.keys(state.entries).length} 组）`)
  if (!LIVE_EXISTS) console.log(`  （本机 live 副本不存在，跳过：${LIVE}）`)
  process.exit(0)
}

// --audit：断言 L0 内容本身（不只是同步状态），专抓"改回去"和"漏条目"
if (auditOnly) {
  const l0Item = manifest.files.find((f) => f.id === 'l0')
  const l0Text = fs.readFileSync(path.join(REPO, l0Item.src), 'utf8')
  const problems = []

  if (l0Text.length > l0Item.cap) {
    problems.push(`L0 超预算：${l0Text.length} > ${l0Item.cap} 字符`)
  }
  // 已经验证错误的旧口径：出现即是回退
  for (const bad of ['默认第一人称', '全章零比喻', '一个都不许出现']) {
    if (l0Text.includes(bad)) problems.push(`L0 里出现了已废弃的口径：「${bad}」`)
  }
  // 必须同时在场的关键条文，少一条就等于"改漏了"
  // 断言表跟 L0 现状对齐。`【常识自检】` 早就改名成
  //   `【现实成立】`+`【前后一致】`（自查从"常识"扩成了"现实 + 一致性"），
  //   断言没跟着改 → --audit 永远红 → 这条检查被当摆设。现在按当前条文逐条钉住。
  const required = [
    ['第一句的画面', '开局'], ['开局', '开局'], ['一个压力', '结构'], ['决定', '结构'], ['章尾', '结构'],
    ['分段', '节奏'], ['句长', '节奏'], ['密度', '节奏'], ['观察上限', '节奏'],
    ['规划不外露', '信息'], ['禁讲动机', '人'], ['禁解释', '人'], ['禁怪癖', '人'], ['禁假具体', '人'],
    ['对话', '人'], ['视角渗透', '人'], ['人称', '语言'], ['比喻', '语言'], ['引号', '语言'],
    ['现实成立', '自查'], ['前后一致', '自查'],
  ]
  for (const [key, group] of required) {
    if (!l0Text.includes('【' + key + '】')) problems.push(`缺条文：【${key}】（${group}）`)
  }
  if (!l0Text.includes('第三人称')) problems.push('人称条文没有写明默认第三人称')

  if (problems.length) {
    console.error(`✗ L0 内容自检失败（${problems.length} 项）：`)
    for (const p of problems) console.error('  - ' + p)
    process.exit(1)
  }
  console.log(`✓ L0 内容自检通过：${l0Text.length} 字符 / ${required.length} 条必备 / 无废弃口径`)
  process.exit(0)
}

fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n')

// L0 版本戳：运行时读它拼进注入文本，改没改、模型收的是哪一版，一眼可查
const l0 = state.entries.l0
if (l0?.files.length === 1) {
  for (const root of [CONFIG, LIVE]) {
    fs.mkdirSync(path.join(root, 'prompts'), { recursive: true })
    fs.writeFileSync(path.join(root, 'prompts', '.version'), l0.files[0].sha + '\n')
  }
}

const totalFiles = Object.values(state.entries).reduce((n, e) => n + e.files.length, 0)
console.log(`✓ 已同步 ${totalFiles} 个文件（L0 ${state.entries.l0?.files[0]?.sha ?? 'missing'}）`)
console.log(`  真源  ${path.relative(REPO, path.join(REPO, 'prompts'))}`)
console.log(`  打包  ${path.relative(REPO, CONFIG)}`)
console.log(`  本机  ${LIVE}`)
