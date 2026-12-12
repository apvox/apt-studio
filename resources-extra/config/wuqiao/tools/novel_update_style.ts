/**
 * novel_update_style — 从作家改稿中学习文风偏好（动态文风记忆）
 *
 * 分层（按 L1–L4 组织；纯文件、可白盒、人可手改）：
 *   L1 硬规则（作家明确要求/反复纠正——永不压缩）
 *   L2 文风偏好（作家明示倾向）
 *   L3 改稿学习（作家修改 AI 原文 → 提炼正反例——超过 8KB 滚动压缩）
 *   L4 优质段落（作家认可"这段写得好"的完整段落——笔力示范，写章时注入模仿——保留最新 3 条）
 *
 * 用法：作家修改章节后调用 learn（默认）。作家说"这段写得好"→ sample。
 * 纪律：只记录规律不记录情节；默认只返回建议由作家确认——confirm:true 才写入。
 */
import { tool } from '../plugin'
import { deepseek, novelInfoDir } from './novel-core.js'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 小节替换（根治）
 *
 * 原来的写法是 `next.replace(/## L4 优质段落\n[\s\S]*?$/, ...)`，两个错叠在一起：
 *   ① `$` 无 m 标志 = 匹配到文件末尾 → 一次 replace 把它之后的所有内容全删
 *   ② 小节名和模板标题对不上——模板里是 `## L4 优质段落（笔力示范——作家认可后写入）`，
 *      `includes('## L4 优质段落')` 为真（它是前缀），但 `## L4 优质段落\n` 匹配不上，
 *      replace 原样返回 → 每条 sample 静默丢弃，函数却回报「已写入」
 *   L3 同理：模板是 `## L3 正反例（改稿学习——最新 3 条）`，代码找的是 `## L3 改稿学习`，
 *   第一次匹配不上 → 在文末另起一个小节；第二次才匹配上 → 把上一次的学习结果清空。
 *
 * 现在按「标题前缀 + 到下一个 ## 为止」精确替换，标题后缀怎么改都不会再误删或失配。
 */
function replaceSection(text: string, titlePrefix: string, body: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex(l => l.startsWith('## ') && l.slice(3).trim().startsWith(titlePrefix))
  if (start < 0) return `${text.trim()}\n\n## ${titlePrefix}\n${body}\n`
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) { end = i; break }
  }
  const tail = end < lines.length ? [''] : []
  return [...lines.slice(0, start + 1), ...body.split('\n'), ...tail, ...lines.slice(end)].join('\n')
}

const MAX_STYLE_FILE = 8000  // 超过滚动压缩（保留 L1，压缩 L3）

function styleFilePath(): string {
  return path.join(novelInfoDir(), '文风记忆.md')
}

function readStyleFile(): string {
  try { return fs.readFileSync(styleFilePath(), 'utf-8') } catch { return '' }
}

/** L3 滚动压缩：保留 L1/L2 完整，L3 只留最新 5 条；L4 只留最新 3 条 */
function compactStyle(content: string): string {
  if (content.length <= MAX_STYLE_FILE) return content
  const lines = content.split('\n')
  const sections: Record<string, string[]> = { L1: [], L2: [], L3: [], L4: [], other: [] }
  let current = 'other'
  for (const line of lines) {
    const m = line.match(/^## (L[1234]|.*)/)
    if (m && ['L1', 'L2', 'L3', 'L4'].includes(m[1])) current = m[1]
    else if (line.startsWith('## ')) current = 'other'
    sections[current].push(line)
  }
  // L3 只保留最后 5 条示例（按 "### 示例" 切）
  const l3 = sections.L3.join('\n')
  const examples = l3.split(/### 示例/).filter(Boolean)
  const keep = examples.slice(-5).map((e) => '### 示例' + e).join('\n')
  // L4 保留最后 5 条优质段落（按 "### 段落" 切）
  //
  // 从 3 条提到 5 条。
  //   理由：L4 是**唯一直接给"笔力示范"的地方**——一条真段落胜过十条"不许怎么写"。
  //   而 3 条对一本书来说太少：本书 150 章、五个主要角色，3 条撑不起"照这个写"的示范面。
  //   配套：readStyleMemory 的注入预算已从 1200 提到 6000（见 novel-core.js），
  //     5 条装得下，不会因为条数变多而被截掉。
  //   上限不是无限的：compress 仍在跑，文件超 8000 字符就会按这个条数滚动。
  const l4 = sections.L4.join('\n')
  const paras = l4.split(/### 段落/).filter(Boolean)
  const keepP = paras.slice(-5).map((e) => '### 段落' + e).join('\n')
  return [
    ...sections.other.filter((l) => l !== '## L3 改稿学习' && l !== '## L4 优质段落'),
    ...sections.L1.length ? ['## L1 硬规则', ...sections.L1.slice(1)] : [],
    ...sections.L2.length ? ['## L2 文风偏好', ...sections.L2.slice(1)] : [],
    '## L3 改稿学习',
    keep.trim() ? keep : '（暂无）',
    '## L4 优质段落',
    keepP.trim() ? keepP : '（暂无——作家说"这段写得好"时由 novel_update_style sample 记录）',
  ].join('\n').slice(0, MAX_STYLE_FILE)
}

export default tool({
  description: '文风/文笔学习：learn 从作家改稿提炼规律（默认）；sample 记录作家认可"这段写得好"的优质段落（笔力示范——写章注入模仿）。',
  args: {
    action: tool.schema.enum(['learn', 'sample']).optional().describe('learn=改稿学习（默认）；sample=记录优质段落'),
    original: tool.schema.string().describe('learn: 原文（作家修改前的章节正文）；sample: 作家认可的好段落（完整段落文本）'),
    revised: tool.schema.string().optional().describe('learn: 修改稿（作家修改后的章节正文）'),
    note: tool.schema.string().optional().describe('sample: 为什么好（可选——"动词精准/画面感强/节奏好"等，写章时提示模仿重点）'),
    confirm: tool.schema.boolean().optional().describe('是否确认写入（默认 false——只返回建议）'),
    rulesJson: tool.schema.string().optional().describe('learn 接管模式：已提炼好的规律 JSON（{"rules":[{"type","bad","good","rule"}]}）——传了则跳过 LLM 提炼'),
  },
  async execute(args: { action?: string; original: string; revised?: string; note?: string; confirm?: boolean; rulesJson?: string }) {
    const original = String(args.original || '').trim()
    const action = args.action === 'sample' ? 'sample' : 'learn'

    // sample：记录作家认可的好段落（L4 优质段落——笔力示范，写章时注入模仿）
    if (action === 'sample') {
      if (!original) throw new Error('sample 需要 original（作家认可的好段落完整文本）')
      if (original.length < 40) throw new Error('段落太短（<40字）——请给完整段落，笔力示范需要上下文')
      const note = String(args.note || '').trim() || '笔力示范'
      if (!args.confirm) {
        return JSON.stringify({
          建议: `将以下段落记入文风记忆 L4 优质段落（${note}）——写章时注入模仿其笔力：\n\n${original.slice(0, 300)}`,
          提示: '作家确认"可以"后带 confirm:true 重新调用写入。',
        }, null, 2)
      }
      const existing = readStyleFile()
      const entry = `### 段落：${note}\n${original}\n`
      let next = existing
      // 用小节替换（原来 `## L4 优质段落\n` 匹配不上模板标题 → 静默丢弃还回报已写入）
      next = replaceSection(next, 'L4 优质段落', entry)
      next = compactStyle(next)
      fs.mkdirSync(path.dirname(styleFilePath()), { recursive: true })
      fs.writeFileSync(styleFilePath(), next, 'utf-8')
      return JSON.stringify({ 已写入: '小说资料/文风记忆.md（L4 优质段落）', 段落字数: original.length, 为什么好: note }, null, 2)
    }

    // ===== learn（默认）：从改稿提炼规律 =====
    const revised = String(args.revised || '').trim()
    if (!original || !revised) throw new Error('learn 需要 original 和 revised（原文与修改稿）')

    // 1. 提炼规律：接管模式 rulesJson 直传（0 LLM）；否则 LLM 提炼（1 次调用——按需，作家改稿后才发生）
    const result = (args.rulesJson && args.rulesJson.trim())
      ? args.rulesJson.trim()
      : await deepseek({
      system: '你是资深小说编辑。对比原文与作家的修改稿，提炼作家修改背后的文风规律（正反例）。只输出 JSON。',
      prompt: `对比以下原文与修改稿，提炼 1-4 条可复用的文风规律。
规则：
1. 只提炼"写法层面"的规律（句式/描写/节奏/对话/用词），不提炼情节内容
2. 每条规律给：问题类型 + ❌原文摘录（≤40字）+ ✅修改后摘录（≤40字）+ 规律说明（≤30字）
3. 没有明显规律差异时输出空列表
4. 输出 JSON：{"rules":[{"type":"问题类型","bad":"原文摘录","good":"修改后摘录","rule":"规律说明"}]}

【原文】
${original.slice(0, 4000)}

【修改稿】
${revised.slice(0, 4000)}`,
      temperature: 0.3,
      maxTokens: 1200,
      purpose: 'review',
    })

    let rules: Array<{ type: string; bad: string; good: string; rule: string }> = []
    try {
      const clean = result.trim().replace(/```json\n?/g, '').replace(/```/g, '').trim()
      const parsed = JSON.parse(clean)
      // 校验是数组再往下走。原来直接 `JSON.parse(clean).rules || []`，
      //   模型返回 {"rules":{}} 或 {"rules":"..."} 时 rules.length 是 undefined，
      //   跳过下面的空判据，到 rules.map(...) 直接抛 TypeError——
      //   前面 sample 分支已经写盘的状态不受影响，但 learn 整条路废了。
      if (Array.isArray(parsed?.rules)) {
        rules = parsed.rules.filter((r: { type?: string; bad?: string; good?: string; rule?: string }) =>
          r && typeof r.rule === 'string' && r.rule.trim() !== '')
      }
    } catch { /* 解析失败 → 空 */ }

    if (rules.length === 0) {
      return JSON.stringify({
        建议: '未提炼出可复用的文风规律（本次改稿无明显写法差异，或属于情节调整）',
        原因: '模型返回的结构里没有可用的规律数组（rules 不是数组、或每条都缺 rule 字段）',
      }, null, 2)
    }

    // 2. 默认只返回建议（作家确认后才写入）
    if (!args.confirm) {
      return JSON.stringify({
        提炼结果: rules.map((r) => `【${r.type}】❌${r.bad} → ✅${r.good}（规律：${r.rule}）`),
        提示: '展示给作家确认——作家说"可以"后带 confirm:true 重新调用写入文风记忆。',
      }, null, 2)
    }

    // 3. 确认写入（去重 + 滚动压缩）
    const existing = readStyleFile()
    const additions = rules
      .map((r, i) => `### 示例 ${existing.length > 0 ? i + 1 : i + 1}：${r.type}\n- ❌ 原文: ${r.bad}\n- ✅ 修改后: ${r.good}\n- 规律: ${r.rule}`)
      .join('\n')
    let next = existing
    // 用小节替换（原来找 `## L3 改稿学习`、模板却是 `## L3 正反例（…）`，
    //   结果是首次另起小节、二次清空上一条；而且 `$` 会吃掉后面所有小节）
    next = replaceSection(next, 'L3', additions)
    next = compactStyle(next)
    fs.mkdirSync(path.dirname(styleFilePath()), { recursive: true })
    fs.writeFileSync(styleFilePath(), next, 'utf-8')

    return JSON.stringify({ 已写入: '小说资料/文风记忆.md', 新增规律数: rules.length, 文件字数: next.length }, null, 2)
  },
})
