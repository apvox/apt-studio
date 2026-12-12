import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { deepseek, projectDir, readChapterText, quickConsistency , rolePrompt } from './novel-core.js'

/**
 * 成稿体检：把"前后对不上"里**机器能判死的那部分**挑出来。
 *
 * ## 为什么只做两种
 *
 * 竞品（lazygophers 的 continuity-auditor）列了六维十八项，但其中大部分
 * ——"人物动机是否可信""世界观规则是否自洽"——机器判不了，硬做只会给
 * 一堆看着专业、实际要人再核一遍的结论。
 *
 * 这里只做两条**判错了就是判错了**的：
 *   ① 时间线记着某角色已死，后面的章节里这个名字又出现了；
 *   ② 正文里"某某说/问/道"的某某，人物库里根本没这个人。
 * 剩下的（生活常识、物件对不上、数字漂移）交给可选的模型一遍，
 * 而且明说"只列三处可疑，不要给结论"——列错了人一眼能驳回，结论错了会被当真。
 *
 * ## 假绿比不查更糟
 *
 * 时间线空着、人物库空着，这两种情况下检查**什么都没查**。
 * 那种时候要报"没查"，不能报"通过"。
 */

/** 从人物库.md 里抠角色名：## 名字 / **名字** / 名字： */
function rosterNames(text: string): Set<string> {
  const names = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    let m = line.match(/^#{1,4}\s*([^\s#：:（(]{1,12})/)
    if (m) { names.add(m[1]); continue }
    m = line.match(/^[-*]\s*\*\*([^*]{1,12})\*\*/)
    if (m) { names.add(m[1]); continue }
    m = line.match(/^[-*]\s*([^：:，,。\s]{1,8})[：:]/)
    if (m) names.add(m[1])
  }
  return names
}

function readSafe(file: string): string {
  try { return fs.readFileSync(file, 'utf8') } catch { return '' }
}

/** 目录里有第几章（只认 章节内容/第N章.md） */
function chapterNumbers(dir: string): number[] {
  try {
    return fs.readdirSync(path.join(dir, '章节内容'))
      .map((f) => f.match(/^第(\d+)章\.md$/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b)
  } catch { return [] }
}

export default tool({
  description:
    '成稿体检：挑出"前后对不上"里机器能判死的部分——已死角色又出场、正文里说话的人没进人物库。'
    + '可带 withLLM 让模型只列三处可疑（常识/物件/数字），不给结论。'
    + '写完一章、或隔几章定期跑一次。',
  args: {
    chapter: tool.schema.number().optional().describe('体检哪一章，默认最后一章'),
    withLLM: tool.schema.boolean().optional().describe('再花一次模型调用，让它列三处可疑（要花钱，默认关）'),
  },
  async execute(args) {
    let dir: string
    try { dir = projectDir() } catch {
      return JSON.stringify({ error: '找不到书目录（先用 novel_read_state 确认当前书）' })
    }

    const chapters = chapterNumbers(dir)
    const chapter = typeof args.chapter === 'number' ? args.chapter : (chapters.length ? chapters[chapters.length - 1] : 0)
    if (!chapter) return JSON.stringify({ error: '这本还没有正文' })

    const text = readChapterText(chapter)
    if (!text.trim()) return JSON.stringify({ error: `第 ${chapter} 章是空的` })

    /* 机器层只有两条，实现在 novel-core 的 quickConsistency 里——写章落盘时
       调的是同一个函数。两边各写一份正则，迟早一处改了另一处没改。 */
    const q = quickConsistency(dir, chapter, text)
    // 三个桶：机器判死的 / 要人看一眼的 / 没查的（没查就不能报"通过"）
    const hard: string[] = []
    const soft: string[] = []
    const notChecked: string[] = []
    hard.push(...q.problems)
    soft.push(...q.soft)
    notChecked.push(...q.notes)
    // ③ 可选的模型一遍：只列可疑，不下结论
    let llmFindings: string[] | null = null
    let llmSkipped = '没开 withLLM（这一步要花钱，默认关）'
    if (args.withLLM) {
      const world = readSafe(path.join(dir, '小说资料', '世界观.md')).slice(0, 800)
      const prev = chapter > 1 ? readChapterText(chapter - 1).slice(-300) : ''
      const system = [
        '你在给一部长篇小说的成稿做"对不上"体检。',
        '只做一件事：找出最多三处**读者会当场觉得别扭**的地方——违反生活常识、物件前后不一致、时间对不上、人物行为跟设定冲突。',
        '输出格式：一行一条，必须是「原文：「…」 ｜ 问题：… ｜ 确信：高」这样三段，用 ｜ 隔开。原文不超过 25 字，原样抄。',
        '不要写过程（不许出现"我逐句看了一遍"），不要给修改方案，不要总结全章，不要评价文笔。',
        '一处都找不到就只输出一个字：无。',
      ].join('\n').concat(rolePrompt('check') ? '\n\n' + rolePrompt('check') : '')

      const rosterText = readSafe(path.join(dir, '小说资料', '人物库.md'))
      const prompt = [
        `【人物库】\n${rosterText.slice(0, 1200)}`,
        world ? `【世界观】\n${world}` : '',
        prev ? `【上一章结尾】\n${prev}` : '',
        `【第 ${chapter} 章正文】\n${text.slice(0, 3000)}`,
      ].filter(Boolean).join('\n\n')
      try {
        const out = (await deepseek({ system, prompt, maxTokens: 900, purpose: 'review' })).trim()
        /* 只认三段式那几行。模型爱先写一段"我检查了什么"再给结论，
           那段不是发现，混进列表会让作家以为里面真有三条。 */
        const rows = out.split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /原文/.test(l) && /(问题|确信)/.test(l))
          .slice(0, 3)
        llmFindings = rows.length ? rows : null
        llmSkipped = rows.length ? '' : '模型那一步：它说没找到明显的不一致'
      } catch (e) {
        llmSkipped = `模型那一步失败：${(e as Error)?.message || '未知原因'}`
      }
    }


    return JSON.stringify({
      书: path.basename(dir),
      章: chapter,
      机器能判的: hard.length ? hard : '✓ 没有"已死角色又出场"这类硬矛盾',
      要人看一眼的: [
        ...soft,
        ...(llmFindings || []),
      ].length ? [...soft, ...(llmFindings || [])] : (llmSkipped ? [] : '没发现可疑的'),
      没查的: notChecked.length ? notChecked : '✓ 时间线与人物库都有内容，两条硬检查都跑了',
      ...(llmSkipped ? { 模型那一步: llmSkipped } : {}),
      说明: '机器能判的那两条是确定的；"要人看一眼的"只是提示，可能全是误报——它列的是疑点，不是结论。',
      下一步: hard.length
        ? '先看这几条硬矛盾：要么改正文，要么在时间线/人物库里更正（用 novel_update_state）'
        : '没有硬矛盾就能继续写。想连常识一起体检，下次带 withLLM=true 再跑一遍（会花一次调用）',
    }, null, 2)
  },
})
