/**
 * novel_delete_chapter — 删掉某一章（默认进回收站，可恢复）
 *
 * ## 什么时候用它
 *
 * 用户说「删掉第 N 章 / 把这章删了」就走这个工具，**不要用 bash rm 直接删文件**：
 *   rm 不解锁只读位、不清理章名元数据、不清细纲完成标记，也不留可恢复的副本。
 *
 * ## 删前先确认指的是哪一章
 *
 * 同一章可能并存正式稿和改写稿（`第3章.md` + `第3章_另一版.md`）。工具按章号或
 * 文件名解析，**多匹配时停下并列出全部候选**，不猜、不删任何东西；拿不准就先用
 * `novel_read_state` 看章列表，再让作者指认。
 *
 * ## 安全设计
 *
 * ① 不真删：章文件移到 `<书>/.wuqiao-trash/chapters/<时间戳>-<原文件名>`，可恢复。
 * ② 移动前先解除只读（写章 finalize 会把章文件 lock 成 444）。
 * ③ 顺手清掉这一章挂着的书内状态：章名缓存（chapter-titles.json）里以原文件名
 *    为 key 的那一项、细纲里该章标题行的 ✅/✓，以及**这一章的回灌账**——
 *    章节摘要.md 的该章块、时间线.jsonl 里 chapter=N 的 event / char_state /
 *    knowledge / reflow 行、世界观.md 的该章小节。正文都不在了，再把这些
 *    当"已发生的事实"喂给下一章，前后就对不上（返回体会报撤掉了多少条）。
 * ④ 人物库的「当前状态」是单行覆盖、没有章节标签，撤不回去；删章后如果
 *    这一章正好是最后写的一章，作者需要自己看一眼人物库。
 *
 * ## 不动的东西
 *
 * - **后续章号不自动重排**：删掉第 12 章后第 13 章仍是第 13 章。章号是身份，
 *   重排要改文件名、正文章号引用、卷纲、摘要和时间线，那是另一个决定，工具不做。
 * - 字数缓存：本进程摸不到 electron 主进程的内存缓存（`chapter-words.ts` 按
 *   mtimeMs+size 做键），文件移走后该条目自然不再被列出；这里不去清、也不假装清了。
 * - 章节摘要、时间线、人物库、伏笔等回灌记录已随章一起撤（见 ③），
 *   但人物库「当前状态」与伏笔账是全书口径，仍可能残留这一章的痕迹。
 */

import { tool } from '../plugin'
import { deleteChapter } from './novel-core.js'

export default tool({
  description:
    '用户说删章就用它，不要用 bash rm 直接删文件。删之前先确认用户指的是哪一章（章号或文件名）；'
    + '默认把章文件移入回收站（.wuqiao-trash/chapters/，可恢复），不真删。多匹配会停下列出全部候选，不猜不删。'
    + '只删指定这一章，后续章号不自动重排。',
  args: {
    chapter: tool.schema
      .union([tool.schema.number(), tool.schema.string()])
      .describe('要删的章，二选一：章号（数字，或字符串 "12"）；或章节内容/ 下的文件名（"第12章.md" / "第12章-旧名.md"）'),
    reason: tool.schema
      .string()
      .optional()
      .describe('删章原因（只回显在返回里，不落盘）'),
  },
  async execute(args: { chapter: number | string; reason?: string }) {
    let result: ReturnType<typeof deleteChapter>
    try {
      result = deleteChapter(args.chapter)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return `删章失败：${msg}`
    }

    if (!result.ok) {
      const lines = [`删章失败：${result.message}`]
      if (Array.isArray(result.candidates) && result.candidates.length) {
        lines.push(`候选文件：${result.candidates.map((f) => `章节内容/${f}`).join('、')}`)
      }
      if (result.trashRel) {
        lines.push(`注：原稿已进回收站 ${result.trashRel}，可从那里恢复。`)
      }
      return lines.join('\n')
    }

    const titleText =
      result.titles === 'removed'
        ? '已移除'
        : result.titles === 'no-key'
          ? '无记录（章名元数据里本来没有这一章）'
          : '无记录（本书没有章名元数据文件）'

    const planText = result.planCleared
      ? '已清除'
      : '未改动（细纲里没有这一章，或本就没有完成标记）'

    const nextHint =
      result.number != null
        ? `第${result.number + 1}章仍是第${result.number + 1}章，不自动重排`
        : '不自动重排'

    const out = [
      `已把第 ${result.number ?? '?'} 章移入回收站（可恢复）：`,
      `  原文件：章节内容/${result.file}`,
      `  回收站：${result.trashRel}`,
      `  章名缓存：${titleText}`,
      `  细纲完成标记：${planText}`,
      `  回灌账：撤掉 ${result.stateCleared?.entries ?? 0} 条（时间线/摘要）`
        + `${result.stateCleared?.world ? '、世界观该章小节 1 节' : ''}`,
      `  后续章号不变（${nextHint}）`,
    ]
    if (args.reason && String(args.reason).trim()) {
      out.push(`  原因：${String(args.reason).trim()}`)
    }
    return out.join('\n')
  },
})
