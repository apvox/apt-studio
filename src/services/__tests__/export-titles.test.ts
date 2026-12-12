import { describe, expect, it } from 'vitest'
import {
  parseChapterTitles,
  bodyHeadingOf,
  headingHasChapterNumber,
  resolveChapterLabel,
} from '../export-service'

/**
 * 导出章名解析口径（四格式共用）。
 *
 * 规则钉在这里：
 *   ① `chapter-titles.json` 按文件名取作者章名，是权威来源；
 *   ② 缺条目 / 坏文件 / 空值 → 退回正文首行标题；
 *   ③ 正文也没有标题行 → 只留章号。
 * TXT 双拼章号的回归用例也在这一组：首行自带「第N章」时不再补前缀。
 */

describe('parseChapterTitles —— chapter-titles.json 容错解析', () => {
  it('按文件名收非空字符串值，并去掉首尾空白', () => {
    expect(parseChapterTitles('{"第3章.md":" 血月 ","第7章.md":"归途"}')).toEqual({
      '第3章.md': '血月',
      '第7章.md': '归途',
    })
  })

  it('丢掉空串、数字、布尔这类非法值', () => {
    expect(parseChapterTitles('{"第1章.md":"","第2章.md":3,"第3章.md":true}')).toEqual({})
  })

  it('坏 JSON / 数组 / 非对象都退回空表', () => {
    expect(parseChapterTitles('{oops')).toEqual({})
    expect(parseChapterTitles('[1,2,3]')).toEqual({})
    expect(parseChapterTitles('"str"')).toEqual({})
    expect(parseChapterTitles(undefined)).toEqual({})
    expect(parseChapterTitles(null)).toEqual({})
  })
})

describe('bodyHeadingOf —— 正文首行标题提取', () => {
  it('剥掉 Markdown 标题标记', () => {
    expect(bodyHeadingOf('# 第一章 启程\n他推开门。')).toBe('第一章 启程')
    expect(bodyHeadingOf('## 第3章 血月\n夜色压下来。')).toBe('第3章 血月')
  })

  it('剥掉整行粗体包裹', () => {
    expect(bodyHeadingOf('**61《松山》**\n正文')).toBe('61《松山》')
  })

  it('跳过开头空行', () => {
    expect(bodyHeadingOf('\n\n## 标题\n正文')).toBe('标题')
  })

  it('首行是正文叙述时原样保留，不硬造标题', () => {
    expect(bodyHeadingOf('他推开门，风灌进领口。\n第二段')).toBe('他推开门，风灌进领口。')
  })

  it('空正文 / 纯空白返回空串', () => {
    expect(bodyHeadingOf('')).toBe('')
    expect(bodyHeadingOf('   \n\t\n')).toBe('')
  })
})

describe('headingHasChapterNumber —— 首行是否已自带章号', () => {
  it('章号与本章一致才算自带', () => {
    expect(headingHasChapterNumber('第3章 血月', 3)).toBe(true)
    expect(headingHasChapterNumber('第 3 章 血月', 3)).toBe(true)
  })

  it('章号对不上、或根本没有章号，都不算自带', () => {
    expect(headingHasChapterNumber('第4章 血月', 3)).toBe(false)
    expect(headingHasChapterNumber('血月', 3)).toBe(false)
  })
})

describe('resolveChapterLabel —— 导出章标签拼装', () => {
  it('json 章名在 → `第N章 名`，且压过正文首行', () => {
    expect(resolveChapterLabel(3, '血月', '别的首行')).toBe('第3章 血月')
  })

  it('无 json 名、首行是裸章名 → 补章号前缀', () => {
    expect(resolveChapterLabel(3, '', '血月')).toBe('第3章 血月')
  })

  it('无 json 名、首行已自带「第N章」→ 原样用，不二次拼前缀（TXT 双拼回归）', () => {
    expect(resolveChapterLabel(3, '', '第3章 血月')).toBe('第3章 血月')
  })

  it('无 json 名、正文无标题行 → 只留章号，不把文件名再拼一遍', () => {
    expect(resolveChapterLabel(3, '', '')).toBe('第3章')
  })
})
