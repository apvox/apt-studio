/**
 * novel_foreshadow — 伏笔档案（埋设/回收/检查——0 LLM 纯文件）
 *
 * 场景：长篇读者留存核心。写章时埋了新伏笔 → add 登记；到计划回收章节 → recycle 标记；
 * 写章前/拿不准时 → check 检查"本章该回收的 + 超期未回收的"。
 * 数据：小说资料/伏笔.md（纯文件，人可手改）。
 */
import { tool } from '../plugin'
import {
  readForeshadows, addForeshadow, recycleForeshadow, checkForeshadows,
  nextChapterNumber, listChapterNumbers,
} from './novel-core.js'

export default tool({
  description: '伏笔管理：add 登记 / list 查看 / recycle 回收。埋伏笔/收伏笔时用。',
  args: {
    action: tool.schema.enum(['add', 'list', 'recycle', 'check']).describe('add=登记；list=查看；recycle=标记回收；check=检查该回收的'),
    name: tool.schema.string().optional().describe('伏笔名（add/recycle 需要）'),
    content: tool.schema.string().optional().describe('伏笔内容（add 需要——埋的是什么，回收时要点破什么）'),
    recycleChapter: tool.schema.number().optional().describe('计划回收章节（add 需要——不填则待定）'),
    chapterNumber: tool.schema
      .number()
      .optional()
      .describe(
        '【埋设章】这条伏笔埋在第几章（add 用）。不填 = 已写的最后一章。' +
          '★ 写完之后补登记用默认值；预登记下一章的伏笔就显式传。'
      ),
  },
  // 必须 async：wuqiao 侧对 execute 的返回值直接 `.then()`，
  //   同步函数返回字符串 → `xxx.then is not a function` → 工具在运行时直接 error，
  //   模型只看到"调用失败"，伏笔功能等于一直没通。
  //   （这个坑是端到端冒烟测试抓出来的：单独 require 这个文件跑是好的，只有真进 wuqiao 才炸。）
  async execute(args: { action: string; name?: string; content?: string; recycleChapter?: number; chapterNumber?: number }) {
    const action = String(args.action || '')
    // 修 P1 级 bug（助手体检发现）：
    //
    //   原来：`const current = nextChapterNumber() || 1` —— 用它当**埋设章号**。
    //   而 nextChapterNumber() = 已写章数 + 1 = **"下一章"**。
    //
    //   后果：写完第 N 章后补登记伏笔 → 写成「埋设第 N+1 章」，**错位一章**。
    //        而自动回灌路径用的是正确章号（chapterNumber）→
    //        同一条伏笔可能出现两个埋设章号，check 和销账体检对不上。
    //
    //   修法：两个概念分开。
    //     · 埋设章 = args.chapterNumber ?? 已写的最后一章（listChapterNumbers 最大值）
    //       —— 伏笔通常是"已经写了的内容里埋的"，所以默认是最后一章，不是下一章。
    //     · 当前章（只用于 recycleChapter 的合法性校验）= nextChapterNumber()
    //       —— 回收章必须大于已写章，否则没法跟踪。
    const nextToWrite = nextChapterNumber() || 1
    const lastWritten = (() => {
      try {
        const nums = listChapterNumbers()
        return nums.length ? Math.max(...nums) : 0
      } catch {
        return 0
      }
    })()
    const explicitCh = Number(args.chapterNumber)
    const current = Number.isInteger(explicitCh) && explicitCh > 0 ? explicitCh : lastWritten || nextToWrite

    if (action === 'add') {
      const name = String(args.name || '').trim()
      const content = String(args.content || '').trim()
      if (!name || !content) throw new Error('add 需要 name（伏笔名）和 content（伏笔内容）')
      // 回收章必填根治（用户实测:三条伏笔"计划回收第?章"没法跟踪）——
      //   伏笔档案要可跟踪——不填回收章的伏笔后续没法提醒回收（novel_foreshadow check 也查不到）
      const recycleAt = Number(args.recycleChapter)
      if (!recycleAt || recycleAt <= current) {
        throw new Error(`add 需要 recycleChapter（计划回收章节——当前第${current}章，请填大于 ${current} 的章号；不填的伏笔没法跟踪回收）`)
      }
      const line = addForeshadow(name, content, current, recycleAt)
      // 原来不管成没成都回报「已登记伏笔」——addForeshadow 去重命中时返回空串，
      //   于是伏笔文件根本没变，AI 却以为登记成功继续往下走。空串要说实话。
      if (!line) {
        return JSON.stringify({
          结果: '这一条已经登记过了，本次没有改动伏笔文件',
          伏笔名: name, 当前章: current,
          提示: `第 ${current} 章已经登记过同名伏笔「${name}」。要改内容请先手动编辑 小说资料/伏笔.md，或换个伏笔名。`,
        }, null, 2)
      }
      return JSON.stringify({ 结果: '已登记伏笔', 伏笔: line, 当前章: current, 提示: `计划第${recycleAt || '?'}章回收——到章时用 novel_foreshadow check 提醒` }, null, 2)
    }

    if (action === 'recycle') {
      const name = String(args.name || '').trim()
      if (!name) throw new Error('recycle 需要 name（伏笔名）')
      const n = recycleForeshadow(name)
      // recycleForeshadow 现在返回标记条数（同名伏笔可能埋了多次，全部要标）
      return JSON.stringify({ 结果: n > 0 ? `已标记回收：${name}（${n} 处）` : `未找到未回收的伏笔：${name}（检查名字/格式）` }, null, 2)
    }

    if (action === 'check') {
      const r = checkForeshadows(current)
      return JSON.stringify({
        结果: `伏笔检查（当前第${current}章）：共 ${r.count} 条，未回收 ${r.open.length} 条`,
        本章该回收: r.due.map((f) => f.line),
        超期未回收: r.overdue.map((f) => f.line),
        未回收清单: r.open.map((f) => f.line),
        ...(r.undated.length
          ? {
              回收章待定: r.undated.map((f) => f.line),
              待定说明: '这些伏笔没有计划回收章（档案里写作「第?章」），不会进到期提醒。'
                + '问作者打算哪一章收，然后把「第?章」改成具体章号（手改 小说资料/伏笔.md 即可）。',
            }
          : {}),
      }, null, 2)
    }

    // list
    const r = readForeshadows()
    const done = r.filter((f) => f.done)
    const open = r.filter((f) => !f.done)
    return JSON.stringify({
      结果: `伏笔共 ${r.length} 条：未回收 ${open.length}，已回收 ${done.length}`,
      未回收: open.map((f) => f.line),
      已回收: done.map((f) => f.line),
    }, null, 2)
  },
})
