import { tool } from '../plugin'
import { z } from 'zod'
import { projectDir, boardRead, boardMark, boardConflicts } from './novel-core.js'

/**
 * 团队记账：看看别的领域留了什么结论，把它标成处理过 / 没处理过。
 *
 * 为什么需要它：黑板是 append-only 的，写进去的东西不会自己消失。
 * 不记账的话，写到第 60 章还会读到第 1 章那条"开头想跳读"，
 * 而没人知道它到底处理过没有。
 */
export default tool({
  description: `团队记账。列出各领域（拆书/评审）留在黑板上的结论，或把某条标成 done / open。
只记事件，不判对错——"这章到底照没照它写"得人看。
action: list（默认）| mark`,
  args: {
    action: z.enum(['list', 'mark']).optional(),
    key: z.string().optional(),
    status: z.enum(['done', 'open']).optional(),
    chapter: z.number().optional(),
    limit: z.number().optional(),
  },
  async execute(args) {
    const dir = projectDir()
    const action = args.action || 'list'

    if (action === 'mark') {
      if (!args.key) return '要标哪一条？给 key（拆书那条是 style，评审那条是 review）。'
      const ok = boardMark(dir, args.key, args.status || 'done')
      if (!ok) return `黑板里没有 key=${args.key} 的记录。先用 action=list 看一眼有哪些。`
      return `已把 ${args.key} 标成 ${args.status || 'done'}。`
    }

    const recs = boardRead(dir, {
      limit: typeof args.limit === 'number' ? args.limit : 20,
      chapter: typeof args.chapter === 'number' ? args.chapter : undefined,
    })
    if (!recs.length) {
      return '黑板上还没有结论。拆一本书、跑一次评审，就会各留一条。'
    }
    const lines = recs.map(
      (r) => `· [${r.from || '?'}] key=${r.key} 第${r.chapter || 0}章 ${r.status === 'done' ? '✓已处理' : '○未处理'}\n  ${String(r.text).slice(0, 200)}`,
    )
    const open = recs.filter((r) => r.status !== 'done').length
    const cf = boardConflicts(recs)
    const cfLine = cf.length
      ? '\n\n⚠ ' + cf.length + ' 组方向相反（挑一个，别两边都照做）：' +
        cf.map((c) => '\n  · [' + (c.a.from || '?') + '] ' + String(c.a.text).slice(0, 50) + '  ⟷  [' + (c.b.from || '?') + '] ' + String(c.b.text).slice(0, 50)).join('')
      : ''
    return `黑板 ${recs.length} 条（未处理 ${open} 条）：\n${lines.join('\n')}${cfLine}`
  },
})
