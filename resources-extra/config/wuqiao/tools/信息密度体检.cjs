#!/usr/bin/env node
/**
 * 信息密度体检 — 查「废话」。
 *
 * 动作密度抓不到真问题：第 1、2 章都只有 0.07，手写样本却能到 0.47–0.55。
 * 真实废话的形态是同义重复、动作拆步、解释已知，问题在信息增量，不在动作数量。
 *
 * 量具改为新信息密度：把段落交给模型，问「这段给了几个读者之前不知道的信息」。
 * 第 1 章停电段 3.16 / 百字、告示段 4.13 / 百字，与人工判断一致，且能指到具体句子。
 *
 * ## 判据
 *
 * · 每百字新信息数 参考 3.5（弱标定：只来自一个 995 字的真人样本，实测 3.51，不是标准）
 * · 空转句 = 0
 *
 * ## 用法
 *
 *   node 信息密度体检.cjs <章节.md>
 *   node 信息密度体检.cjs <章节.md> --json
 *
 * ## 成本
 *
 * 每章 1 次 LLM 调用（约 1-2 秒、几分钱）。分段跑更准也更便宜。
 */

const fs = require('fs')
const path = require('path')

const CFG = path.join(require('os').homedir(), '.config', 'wuqiao', 'wuqiao.json')

function loadKey() {
  const cfg = JSON.parse(fs.readFileSync(CFG, 'utf-8'))
  const ds = cfg.provider && cfg.provider.deepseek
  if (!ds || !ds.options || !ds.options.apiKey) throw new Error('找不到 deepseek apiKey')
  return { key: ds.options.apiKey, base: ds.options.baseURL || 'https://api.deepseek.com' }
}

async function ask(prompt, key, base) {
  const body = JSON.stringify({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
    max_tokens: 1500,
    thinking: { type: 'disabled' },
  })
  const res = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body,
  })
  if (!res.ok) throw new Error('API ' + res.status + ': ' + (await res.text()).slice(0, 200))
  const data = await res.json()
  return data.choices[0].message.content || ''
}

const PROMPT = `你是小说编辑。下面是一段小说原文。

请数出：**这段「叙述部分」给了几个读者之前不知道的新信息点？**

⚠️ 关键规则（必须遵守）：
· **对话（引号里的内容）不算叙述**。真实对话里的短问句——
  「什么意思」「怎么了」「那你呢」「怎么」——**是人在追问，不是废话**，
  **绝对不要列进「空转句」**。
· 对话里如果是纯粹的寒暄（「吃了吗」「天气不错」）才算空转。
· 只有**叙述句中**的东西才判空转：
    · 同义重复（「门没动。再推，还是没动。」）
    · 动作拆步（「摸出钥匙→插进锁孔→转半圈→卡住→拔出来」）
    · 解释已知（「人死了两个钟头，肌肉硬着，这很正常。」）
· 「新信息」= 读者读完，知道了某件之前不知道的事（对话里传达的也算）

输出格式（严格 JSON，不要别的话）：
{"新信息数": 数字, "叙述字数": 数字, "每百字信息数": 数字, "空转的叙述句": ["原句1", "原句2"]}

原文：
---
{text}
---`

// 按空行切段，每段不超过 MAX 字
function chunk(text, MAX = 800) {
  const paras = text.split(/\n\s*\n/).filter((p) => p.trim())
  const out = []
  let cur = ''
  for (const p of paras) {
    if ((cur + '\n\n' + p).length > MAX && cur) {
      out.push(cur)
      cur = p
    } else {
      cur = cur ? cur + '\n\n' + p : p
    }
  }
  if (cur) out.push(cur)
  return out
}

async function main() {
  const args = process.argv.slice(2)
  const jsonMode = args.includes('--json')
  const file = args.find((a) => !a.startsWith('--'))
  if (!file) {
    console.error('用法: node 信息密度体检.cjs <章节.md> [--json]')
    process.exit(1)
  }
  const p = path.resolve(file)
  if (!fs.existsSync(p)) {
    console.error('文件不存在: ' + p)
    process.exit(1)
  }

  const text = fs.readFileSync(p, 'utf-8')
  const { key, base } = loadKey()
  const parts = chunk(text)

  if (!jsonMode) {
    console.log('='.repeat(72))
    console.log(path.basename(p) + '  —— 信息密度体检')
    console.log('='.repeat(72))
    console.log('')
    console.log('总字数: ' + text.length + ' / 分段: ' + parts.length + ' 段（每段喂一次模型）')
    console.log('')
  }

  let totalInfo = 0
  let totalChars = 0
  const allEmpty = []
  const details = []

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]
    let r = null
    try {
      const ans = await ask(PROMPT.replace('{text}', seg), key, base)
      const m = ans.match(/\{[\s\S]*\}/)
      if (m) r = JSON.parse(m[0])
    } catch (e) {
      if (!jsonMode) console.log('  第 ' + (i + 1) + ' 段失败: ' + e.message)
      continue
    }
    if (!r) continue

    totalInfo += Number(r['新信息数']) || 0
    totalChars += Number(r['叙述字数']) || seg.length
    if (Array.isArray(r['空转的叙述句'])) allEmpty.push(...r['空转的叙述句'])
    details.push({ seg: i + 1, chars: seg.length, ...r })

    if (!jsonMode) {
      const d = Number(r['每百字信息数']) || 0
      const flag = d < 3.5 ? ' ←低' : ''
      console.log('  第 ' + String(i + 1).padStart(2) + ' 段: ' + seg.length + ' 字 | 信息 ' + r['新信息数'] + ' 个 | ' + d.toFixed(2) + ' /百字' + flag)
    }
  }

  const overall = totalChars ? (totalInfo / totalChars) * 100 : 0

  if (jsonMode) {
    console.log(JSON.stringify({ 每百字信息数: Number(overall.toFixed(2)), 新信息数: totalInfo, 总字数: totalChars, 空转句: allEmpty, 分段: details }, null, 2))
  } else {
    console.log('')
    console.log('='.repeat(72))
    console.log('汇总')
    console.log('='.repeat(72))
    console.log('  每百字新信息数: ' + overall.toFixed(2) + '   （参考 3.5 —— 弱标定：单个 995 字真人样本实测 3.51，不是标准）')
    console.log('  空转叙述句:   ' + allEmpty.length + ' 处')
    console.log('')
    if (allEmpty.length) {
      console.log('  具体句子：')
      for (const s of allEmpty.slice(0, 15)) console.log('    · ' + s)
      if (allEmpty.length > 15) console.log('    …还有 ' + (allEmpty.length - 15) + ' 处')
      console.log('')
    }
    const problems = []
    if (overall < 3.5) problems.push('信息密度 ' + overall.toFixed(2) + ' 低于参考值 3.5（弱标定，别当判决）—— 具体看下面列出的空转句')
    if (allEmpty.length > 0) problems.push(allEmpty.length + ' 处空转叙述句（对话已排除）')
    if (!problems.length) {
      console.log('  OK 通过')
    } else {
      console.log('  X ' + problems.join(' / '))
      console.log('  怎么改：定点删上面列出的那几句，不要整章重写。')
    }
  }
}

main().catch((e) => {
  console.error('失败: ' + e.message)
  process.exit(1)
})
