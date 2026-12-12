import { describe, expect, it } from 'vitest'
import {
  stepStatus,
  stepCategory,
  stepAction,
  stepActionParts,
  countFailed,
  previewLines,
  failureLine,
  stepDetails,
  classifyTool,
  pickToolPath,
  TOOL_PATH_KEYS,
} from '../tool-labels'

/**
 * 「工作步骤」词表与纯函数测试。
 * 只钉数据层口径：状态映射、类别名词、动作短语、摘要计数、格式化、详情段落。
 * 不测视觉（颜色 / 字号 / 动效归组件与 CSS 层）。
 */

describe('stepStatus —— 状态映射表（唯一一处）', () => {
  it('pending → waiting / 等待中 / muted', () => {
    expect(stepStatus('pending')).toEqual({ key: 'waiting', label: '等待中', tone: 'muted' })
  })

  it('running → running / 进行中 / accent', () => {
    expect(stepStatus('running')).toEqual({ key: 'running', label: '进行中', tone: 'accent' })
  })

  it('waiting_confirm 归 running 档，但文案是「等你确认」', () => {
    // 它卡在等用户操作，不是完成；色调仍用强调色提示需要你。
    expect(stepStatus('waiting_confirm')).toEqual({ key: 'running', label: '等你确认', tone: 'accent' })
  })

  it('completed → ok / 完成 / muted', () => {
    expect(stepStatus('completed')).toEqual({ key: 'ok', label: '完成', tone: 'muted' })
  })

  it('failed → failed / 失败 / danger', () => {
    expect(stepStatus('failed')).toEqual({ key: 'failed', label: '失败', tone: 'danger' })
  })

  it('interrupted → interrupted / 已中断 / muted（不是错误，不用红字）', () => {
    expect(stepStatus('interrupted')).toEqual({ key: 'interrupted', label: '已中断', tone: 'muted' })
  })
})

describe('stepCategory —— 工具名 → 类别 / 名词', () => {
  it('bash → command / 运行命令', () => {
    expect(stepCategory('bash')).toEqual({ kind: 'command', noun: '命令' })
  })

  it('read → read / 读文件', () => {
    expect(stepCategory('read_file')).toEqual({ kind: 'read', noun: '读' })
  })

  it('search → search / 检索', () => {
    expect(stepCategory('grep_notes')).toEqual({ kind: 'search', noun: '检索' })
  })

  it('普通 write → write / 修改文件', () => {
    expect(stepCategory('edit_file')).toEqual({ kind: 'write', noun: '写' })
  })

  it('novel_write_chapter / novel_batch_write 单独数成「写章」', () => {
    expect(stepCategory('novel_write_chapter')).toEqual({ kind: 'write', noun: '写' })
    expect(stepCategory('novel_batch_write')).toEqual({ kind: 'write', noun: '写' })
  })

  it('source=skill 或 skill 前缀 → skill / 技能', () => {
    expect(stepCategory('skill_run', 'skill')).toEqual({ kind: 'skill', noun: '技能' })
    expect(stepCategory('skill')).toEqual({ kind: 'skill', noun: '技能' })
  })

  it('未知工具 → other / 工具', () => {
    expect(stepCategory('mcp_xyz')).toEqual({ kind: 'other', noun: '工具' })
  })

  it('回归：write_file 不能被 file 误判成 read', () => {
    // 旧 bug：read 正则里混进名词 `file`，write_file 被吃成 read。
    expect(classifyTool('write_file')).toBe('write')
    expect(stepCategory('write_file').kind).toBe('write')
  })
})

describe('stepAction —— 一行「动词 + 对象」', () => {
  it('read 路径 → 读取 第3章.md（不再写「读第 3 章」）', () => {
    expect(stepAction('read_file', { path: '章节内容/第3章.md' })).toBe('读取 第3章.md')
    expect(stepAction('read_file', { path: '小说资料/世界观.md' })).toBe('读取 世界观.md')
  })

  it('novel_write_chapter 带 chapterNumber → 写第 12 章', () => {
    expect(stepAction('novel_write_chapter', { chapterNumber: 12 })).toBe('写第 12 章')
  })

  it('没有章号字段时从 requirement 文案里抠「第 N 章」', () => {
    expect(
      stepAction('novel_write_chapter', { requirement: '请写第7章，主角出场' }),
    ).toBe('写第 7 章')
  })

  it('两头都抠不到章号 → 退化「写章节」', () => {
    expect(stepAction('novel_write_chapter', { requirement: '续写本章' })).toBe('写章节')
  })

  it('novel_search_knowledge → 检索前文', () => {
    expect(stepAction('novel_search_knowledge', {})).toBe('检索前文')
  })

  it('edit/patch → 修改；write/create → 写入', () => {
    expect(stepAction('edit_file', { path: '章节内容/第12章.md' })).toBe('修改 第12章.md')
    expect(stepAction('write_file', { path: '设定.md' })).toBe('写入 设定.md')
  })

  it('search 关键词加直角引号', () => {
    expect(stepAction('grep', { pattern: '伏笔' })).toBe('检索「伏笔」')
  })

  it('bash 取命令首行、截 40 字', () => {
    expect(stepAction('bash', { command: 'pnpm test\n--watch' })).toBe('运行 pnpm test')
    const long = 'x'.repeat(60)
    const out = stepAction('bash', { command: long })
    expect(out.startsWith('运行 ')).toBe(true)
    expect(out.endsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(3 + 40 + 1)
  })

  it('web 只写域名', () => {
    expect(stepAction('fetch', { url: 'https://example.com/a/b?q=1' })).toBe('访问 example.com')
  })

  it('skill 行 → 加载技能 <名>；取不到名字只说「加载技能」', () => {
    expect(stepAction('skill_run', { name: 'anysearch' }, 'skill')).toBe('加载技能 anysearch')
    expect(stepAction('skill', {}, 'skill')).toBe('加载技能')
  })

  it('novel_* 内部工具名翻成动作，不把原名甩给用户', () => {
    expect(stepAction('novel_preflight', {})).toBe('开写前检查')
    expect(stepAction('novel_read_state', {})).toBe('读全书状态')
    expect(stepAction('novel_review', {})).toBe('评审')
    expect(stepAction('novel_board', {})).toBe('看任务板')
    expect(stepAction('novel_name', {})).toBe('起名')
    expect(stepAction('novel_pacing', {})).toBe('测节奏')
    expect(stepAction('novel_consistency', {})).toBe('一致性检查')
    expect(stepAction('novel_humanize', {})).toBe('真人味检查')
    expect(stepAction('novel_restore', {})).toBe('恢复章节')
    expect(stepAction('novel_deconstruct', {})).toBe('拆书')
    expect(stepAction('novel_scan_rank', {})).toBe('扫榜')
    expect(stepAction('novel_voice_profile', {})).toBe('声音画像')
    expect(stepAction('novel_context_slim', {})).toBe('精简上下文')
    expect(stepAction('novel_create_project', {})).toBe('建书')
  })

  it('未登记的 novel_* 至少拆成人话，不落原始工具名', () => {
    expect(stepAction('novel_some_new_tool', {})).toBe('some new tool')
  })

  it('未知工具 → 调用 <工具名>（参数进详情，不占行）', () => {
    expect(stepAction('mcp_foo', { query: '天气' })).toBe('调用 mcp_foo')
    expect(stepAction('mcp_foo', {})).toBe('调用 mcp_foo')
  })

  it('stepActionParts 标出需要等宽渲染的对象', () => {
    const read = stepActionParts('read_file', { path: '章节内容/第3章.md' })
    expect(read).toEqual({ verb: '读取', object: '第3章.md', mono: true })
    const search = stepActionParts('grep', { pattern: '伏笔' })
    expect(search).toEqual({ verb: '检索', object: '「伏笔」' })
    expect(search.mono).toBeUndefined()
  })
})

describe('countFailed —— 失败计数', () => {
  it('只数 status=failed', () => {
    expect(countFailed([
      { status: 'completed' },
      { status: 'failed' },
      { status: 'failed' },
      { status: 'running' },
    ])).toBe(2)
  })

  it('无失败 → 0；空组 → 0', () => {
    expect(countFailed([{ status: 'completed' }])).toBe(0)
    expect(countFailed([])).toBe(0)
  })
})



describe('previewLines —— 详情预览截断', () => {
  it('不超过 8 行：原样返回，hidden=0', () => {
    const text = 'a\nb\nc'
    expect(previewLines(text, 8)).toEqual({ text, hidden: 0 })
  })

  it('正好 8 行不截', () => {
    const text = Array.from({ length: 8 }, (_, i) => `L${i + 1}`).join('\n')
    expect(previewLines(text, 8)).toEqual({ text, hidden: 0 })
  })

  it('12 行只给前 8 行 + 还有 4 行', () => {
    const text = Array.from({ length: 12 }, (_, i) => `L${i + 1}`).join('\n')
    const r = previewLines(text, 8)
    expect(r.hidden).toBe(4)
    expect(r.text.split('\n')).toHaveLength(8)
    expect(r.text.endsWith('L8')).toBe(true)
  })

  it('空文本安全', () => {
    expect(previewLines('', 8)).toEqual({ text: '', hidden: 0 })
  })
})

describe('failureLine —— 失败原因首行', () => {
  it('多行只取首行并去空白', () => {
    expect(failureLine('第一行报错\n第二行堆栈\n第三行')).toBe('第一行报错')
  })

  it('超长截断加 …（默认 160 字）', () => {
    const long = 'a'.repeat(200)
    const out = failureLine(long)
    expect(out.length).toBe(161) // 160 字 + …
    expect(out.endsWith('…')).toBe(true)
  })

  it('空值 → 空串', () => {
    expect(failureLine(undefined)).toBe('')
    expect(failureLine('')).toBe('')
  })
})

describe('stepDetails —— 详情段落组装', () => {
  it('命令类：第一段是「命令」，且不再重复「结果」', () => {
    const sections = stepDetails({
      toolName: 'bash',
      arguments: { command: 'ls -la' },
      result: 'file1',
    })
    expect(sections[0].label).toBe('命令')
    expect(sections[0].kind).toBe('code')
    expect(sections.some(s => s.label === '结果')).toBe(false)
  })

  it('有错误时「错误」永远在最后，kind 为 error', () => {
    const sections = stepDetails({
      toolName: 'read_file',
      arguments: { path: 'a.md' },
      result: '正文',
      error: 'boom',
    })
    const last = sections[sections.length - 1]
    expect(last.label).toBe('错误')
    expect(last.kind).toBe('error')
  })

  it('空参数只剩结果：出一段「结果」', () => {
    const sections = stepDetails({
      toolName: 'read_file',
      arguments: {},
      result: '正文',
    })
    expect(sections).toEqual([{ label: '结果', text: '正文', kind: 'text' }])
  })

  it('不产生 diff 专用段：所有段 kind 只在 code/text/error 内', () => {
    const sections = stepDetails({
      toolName: 'edit_file',
      arguments: { path: 'a.md', old_str: 'x', new_str: 'y' },
      result: '@@ -1 +1 @@',
      error: undefined,
    })
    for (const s of sections) {
      expect(['code', 'text', 'error']).toContain(s.kind)
    }
    expect(sections.some(s => s.label === 'diff')).toBe(false)
  })
})

describe('classifyTool / pickToolPath —— 迁移自旧模块的兼容接口', () => {
  it('路径键表顺序：path 最前，file 最泛放最后', () => {
    expect(TOOL_PATH_KEYS[0]).toBe('path')
    expect(TOOL_PATH_KEYS[TOOL_PATH_KEYS.length - 1]).toBe('file')
  })

  it('pickToolPath 按键序取第一个非空字符串', () => {
    expect(pickToolPath({ file_path: 'a.md' })).toBe('a.md')
    expect(pickToolPath({})).toBeUndefined()
    expect(pickToolPath(undefined)).toBeUndefined()
  })
})