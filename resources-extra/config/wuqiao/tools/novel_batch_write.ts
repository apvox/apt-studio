/**
 * novel_batch_write — 挂机连写（日更刚需）
 *
 * 循环：细纲（缺则自动生成）→ 写章（复用 novel_write_chapter 完整逻辑——细纲注入/硬约束/摘要链/回灌全走）→ 下一章
 * 停止：写满 N 章即停；每章独立落盘（中断不丢已写章节——断点恢复靠 nextChapterNumber）
 * 参照：君黎 next-chapter 自动链路 + ainovel-cli 确定性引擎（流程固定，判断不硬编码）
 */
import { tool } from '../plugin'
import { getChapterPlan, readPlan, nextChapterNumber, chapterDir, chapterWriteFile } from './novel-core.js'
import writeChapterTool from './novel_write_chapter'
import planTool from './novel_plan'
import fs from 'node:fs'
import path from 'node:path'

export default tool({
  description: '挂机连写：自动连续写 N 章（细纲自动生成→写章→回灌）。上限 5 章/次，日更批量时用。',
  args: {
    chapterCount: tool.schema.number().describe('写几章（默认 1，上限 5——成本护栏）'),
    requirement: tool.schema.string().describe('本轮写作方向（剧情推进/必须覆盖的事件）'),
    wordTarget: tool.schema.number().optional().describe('每章目标字数（可选；不传就按本章事件写完即止）'),
    startChapter: tool.schema.number().optional().describe('从第几章开始写（默认自动下一章）'),
  },
  async execute(args: { chapterCount?: number; requirement: string; wordTarget?: number; startChapter?: number }) {
    const count = Math.min(Math.max(1, args.chapterCount || 1), 5)  // 成本护栏：单次 ≤5 章
    const target = args.wordTarget

    // 细纲体系检查（硬约束：有体系但无大纲/细纲 → 先 novel_plan init）
    if (!readPlan().trim()) {
      throw new Error('本书还没有细纲体系——挂机连写前必须先 novel_plan init 建大纲（含伏笔计划），再逐章细纲。')
    }

    const results: { chapter: number; words: number; planUsed: boolean; blocked?: boolean }[] = []
    let current = args.startChapter ?? nextChapterNumber()

    // startChapter 不能默默覆盖已存在的章——直接 current = args.startChapter 会盖掉已有内容，
    //   传 3 而第 3 章已存在时会覆盖它（只有 .backup 兜底，且绕过 AGENTS.md 的"重写先过目"）。
    //   现在显式报错：挂机连写是"往后写"的工具，不是"重写"的工具。
    if (args.startChapter != null && fs.existsSync(chapterWriteFile(args.startChapter).file)) {
      throw new Error(
        `第 ${args.startChapter} 章已经存在。挂机连写只往新章写，不会覆盖旧章。\n` +
        `要重写已有章节请用 novel_write_chapter 单独调用（它会先给你过目再落盘）。`
      )
    }

    for (let i = 0; i < count; i++) {
      // 1. 细纲：该章无细纲 → 自动生成（novel_plan action=chapter N——1 次 LLM）
      // 审查修复：原传 { chapter, requirement } 与 schema（action/chapterNumber）不符——action='' 直接 throw——自动生成细纲从未生效
      let planUsed = false
      if (!getChapterPlan(current)) {
        planUsed = true
        await planTool.execute({ action: 'chapter', chapterNumber: current })
      }

      // 2. 写章（复用 novel_write_chapter 完整执行体——细纲注入/硬约束/摘要链/自动回灌）
      const r = await writeChapterTool.execute({
        requirement: args.requirement,
        wordTarget: target,
        chapterNumber: current,
      })
      // 键名对齐：novel_write_chapter 返回的 JSON 里字段是中文 `字数`，
      //   这里读的是 `words` → 恒为 0 → 汇总一直是「挂机连写完成：5 章 / 0 字」。
      //   两个键都认，并顺手判断这章是不是被拒了（占位符拦截那种），
      //   否则被拒的章也会被当成"写完了"计入成功数，AI 以为 5 章都落地了。
      let words = 0
      let blocked = false
      let rawText = ''
      if (typeof r === 'string') {
        try {
          const j = JSON.parse(r) as { 字数?: number; words?: number; 状态?: string; 已写入?: string; 原因?: string }
          words = j.字数 ?? j.words ?? 0
          rawText = r
          /* 没落到章节文件 → 记为未完成。
           * 拒写返回里的状态键是 `状态: 'blocked'`，**没有 `已写入` 这个键**。
           *   以前只判 `j.已写入 === ''`，于是被拒的章一律 blocked=false、words=0，
           *   连写继续往下推进，最后汇报「挂机连写完成」——拒写等于没发生。 */
          blocked = j.状态 === 'blocked' || (typeof j.已写入 === 'string' && j.已写入.trim() === '')
        } catch { rawText = r }
      } else if (r && typeof r === 'object') {
        const o = r as { 字数?: number; words?: number }
        words = o.字数 ?? o.words ?? 0
      }
      results.push({ chapter: current, words, planUsed, blocked })
      if (blocked) {
        console.error(`[novel-batch] 第 ${current} 章被 novel_write_chapter 拒绝（疑似占位符/无细纲），中断连写`)
        break
      }
      current++
    }

    const okCount = results.filter(r => !r.blocked).length
    const totalWords = results.reduce((a, b) => a + b.words, 0)
    const stoppedEarly = okCount < count
    return {
      chapters: results,
      totalChapters: results.length,
      totalWords,
      note: stoppedEarly
        ? `挂机连写中断：成功 ${okCount} 章 / 共 ${totalWords} 字（计划 ${count} 章，第 ${current} 章被拒）。` +
          `已写的章节都在磁盘上，可以续写；先看看第 ${current} 章为什么被拒（通常是细纲缺失或正文里还留着「未完待续」这类占位符）。`
        : `挂机连写完成：${okCount} 章 / ${totalWords} 字${results.some(r => r.planUsed) ? '（含自动生成细纲）' : ''}。下一章从第 ${current} 章继续。`,
    }
  },
})
