import { describe, it, expect } from 'vitest'
import {
  deriveConversationTitle, normalizeConversationTitles, TITLE_MAX_CHARS,
} from '../conversation-title'
import type { AgentConversation, AgentMessage } from '../types'

const user = (content: string): AgentMessage => ({
  id: 'm-' + content.slice(0, 4), role: 'user', content, createdAt: 0,
})

const conv = (id: string, title: string, content: string): AgentConversation => ({
  id, title, messages: [user(content)], createdAt: 0, updatedAt: 0, modelId: null,
})

describe('deriveConversationTitle', () => {
  it('跳过共享的项目简报前缀，落到真正的任务上', () => {
    const intro = '无巧 1.0 — Windows 桌面写作工具（源码）\n仓库：E:\\WuQiao-suite\\windows\n'
    const a = deriveConversationTitle(intro + '把首屏预算降到 300 kB 以下，拆 CodeMirror')
    const b = deriveConversationTitle(intro + '修会话恢复：重启后步骤一直转圈')
    expect(a).not.toBe(b)
    expect(a).toContain('首屏预算')
    expect(b).toContain('会话恢复')
  })

  it('整条消息只有版本行时不产出空标题', () => {
    const t = deriveConversationTitle('无巧 1.0 — Windows 桌面写作工具（源码）')
    expect(t.length).toBeGreaterThan(0)
    expect(t).not.toMatch(/^\s*$/)
  })

  it('代码块不参与标题', () => {
    const t = deriveConversationTitle('```ts\nimport x from "y"\n```\n导出 EPUB 时作者字段为空会崩，修一下')
    expect(t).toContain('导出 EPUB')
    expect(t).not.toContain('import')
  })

  it('没有句号的长串按逗号退一层', () => {
    const t = deriveConversationTitle('你好，帮我把设置页的提示词框高度统一成六行，顺便把保存状态行并到框下面')
    expect(t).toContain('设置页')
    expect(Array.from(t).length).toBeLessThanOrEqual(TITLE_MAX_CHARS)
  })

  it('截断去尾标点，不留下半个符号', () => {
    const t = deriveConversationTitle('这是一个非常非常长的标题句子，长到必须在第二十四个字附近被截断，后面还有内容')
    expect(Array.from(t).length).toBeLessThanOrEqual(TITLE_MAX_CHARS)
    expect(t).not.toMatch(/[，,、：:；;]$/)
  })

  it('同名标题补序号，而不是再截一段前缀', () => {
    const first = deriveConversationTitle('继续写下一章')
    const second = deriveConversationTitle('继续写下一章', [first])
    const third = deriveConversationTitle('继续写下一章', [first, second])
    expect(first).toBe('继续写下一章')
    expect(second).toBe('继续写下一章（2）')
    expect(third).toBe('继续写下一章（3）')
  })

  it('空消息给占位名', () => {
    expect(deriveConversationTitle('   ')).toBe('新对话')
  })

  it('未闭合的代码围栏之后的内容不当标题', () => {
    const t = deriveConversationTitle('修一下这个：\n```ts\nconst a = 1\n后面还有半截代码')
    expect(t).toBe('修一下这个')
  })

  it('零宽字符与 BOM 不进标题', () => {
    const t = deriveConversationTitle('\uFEFF\u200b把导出文件名改成书名加日期')
    expect(t).toBe('把导出文件名改成书名加日期')
  })

  it('只有附件时用文件名兜底', () => {
    expect(deriveConversationTitle('第三章节选.md')).toBe('第三章节选.md')
  })
})

describe('normalizeConversationTitles', () => {
  const content = '无巧 1.0 — Windows 桌面写作工具（源码）\n仓库：E:\\WuQiao-suite\\windows\n'
  const legacy = content.slice(0, TITLE_MAX_CHARS)

  it('存量同名标题被就地纠正，且不动消息与 id', () => {
    const list = [
      conv('a', legacy, content + '把首屏预算降到 300 kB 以下'),
      conv('b', legacy, content + '修重启后步骤一直转圈'),
    ]
    const { conversations, changedIds } = normalizeConversationTitles(list)
    expect(changedIds.sort()).toEqual(['a', 'b'])
    expect(conversations[0].title).not.toBe(conversations[1].title)
    expect(conversations[0].id).toBe('a')
    expect(conversations[0].messages).toBe(list[0].messages)
  })

  it('已经纠正过的再跑一遍不再改（幂等）', () => {
    const once = normalizeConversationTitles([
      conv('a', legacy, content + '把首屏预算降到 300 kB 以下'),
      conv('b', legacy, content + '修重启后步骤一直转圈'),
    ]).conversations
    const twice = normalizeConversationTitles(once)
    expect(twice.changedIds).toEqual([])
    expect(twice.conversations.map(c => c.title)).toEqual(once.map(c => c.title))
  })

  it('老数据里天生重复的标题也会被补序号', () => {
    const { conversations } = normalizeConversationTitles([
      conv('a', '继续写下一章', '继续写下一章'),
      conv('b', '继续写下一章', '继续写下一章'),
    ])
    expect(new Set(conversations.map(c => c.title)).size).toBe(2)
  })

  it('没有用户消息的会话保持原样', () => {
    const empty: AgentConversation = {
      id: 'x', title: '新对话', messages: [], createdAt: 0, updatedAt: 0, modelId: null,
    }
    const { conversations, changedIds } = normalizeConversationTitles([empty])
    expect(changedIds).toEqual([])
    expect(conversations[0].title).toBe('新对话')
  })
})
