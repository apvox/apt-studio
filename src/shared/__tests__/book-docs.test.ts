import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BOOK_DOCS,
  BOOK_DOC_TOOL_KEYS,
  BOOK_DOC_DIR,
  bookDocPath,
  resolveBookDocKey,
} from '../book-docs'

/**
 * 契约测试：资料文件路径。
 *
 * 工具小名、作者起的显示名、真实文件名以前各有一套拼法，症状是同一份资料
 * 工具读得到、界面却拼出另一个路径。收敛到 shared 之后，这里钉住映射口径。
 *
 * 第二段是**两份表对拍**：界面这份（BOOK_DOCS）和工具那份
 * （novel-core 的 BOOK_DOCS）必须同名同文件。缺一个键的后果不是报错，
 * 而是「工具写成功，聊天里那张产物卡点开是坏的」——那种坏法没人会当场发现。
 */

describe('resolveBookDocKey —— 工具小名到真实文件', () => {
  const root = 'E:/书架/某本书'

  it('worldbuilding / characters / summary 映射到小说资料下的真实文件', () => {
    expect(resolveBookDocKey(root, 'worldbuilding')).toBe(`${root}/${BOOK_DOC_DIR}/世界观.md`)
    expect(resolveBookDocKey(root, 'characters')).toBe(`${root}/${BOOK_DOC_DIR}/人物库.md`)
    expect(resolveBookDocKey(root, 'summary')).toBe(`${root}/${BOOK_DOC_DIR}/章节摘要.md`)
  })

  it('其余可写文档的键也认（含文件名不是显示名的创作罗盘）', () => {
    expect(resolveBookDocKey(root, 'material')).toBe(`${root}/${BOOK_DOC_DIR}/素材库.md`)
    expect(resolveBookDocKey(root, 'author_intent')).toBe(`${root}/${BOOK_DOC_DIR}/author_intent.md`)
    expect(resolveBookDocKey(root, 'foreshadows')).toBe(`${root}/${BOOK_DOC_DIR}/伏笔.md`)
    expect(resolveBookDocKey(root, 'style_memory')).toBe(`${root}/${BOOK_DOC_DIR}/文风记忆.md`)
    expect(resolveBookDocKey(root, 'voice_profile')).toBe(`${root}/${BOOK_DOC_DIR}/角色语气档案.md`)
  })

  it('显示名与去扩展名的文件名也认', () => {
    expect(resolveBookDocKey(root, '伏笔')).toBe(bookDocPath(root, '伏笔'))
    expect(resolveBookDocKey(root, '细纲')).toBe(`${root}/${BOOK_DOC_DIR}/细纲.md`)
  })

  it('真路径原样交给调用方，不在这里改写', () => {
    expect(resolveBookDocKey(root, 'E:/书架/某本书/小说资料/世界观.md')).toBeUndefined()
    expect(resolveBookDocKey(root, '小说资料/世界观.md')).toBeUndefined()
    expect(resolveBookDocKey(root, '世界观.md')).toBeUndefined()
  })

  it('认不出来的键返回 undefined，调用方按原值处理', () => {
    expect(resolveBookDocKey(root, 'somethingelse')).toBeUndefined()
    expect(resolveBookDocKey(root, '   ')).toBeUndefined()
  })
})

describe('BOOK_DOCS 与工具侧 BOOK_DOCS 对拍', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const corePath = path.resolve(here, '../../../resources-extra/config/wuqiao/tools/novel-core.js')
  const core = createRequire(import.meta.url)(corePath) as {
    BOOK_DOCS: Array<{ key: string; name: string; file: string; writtenBy?: string }>
  }

  it('同名、同文件、同顺序', () => {
    expect(core.BOOK_DOCS.map((d) => `${d.name}→${d.file}`))
      .toEqual(BOOK_DOCS.map((d) => `${d.name}→${d.file}`))
  })

  it('界面认得工具能写的每一份文档', () => {
    for (const def of core.BOOK_DOCS) {
      if (def.writtenBy) continue
      expect(BOOK_DOC_TOOL_KEYS[def.key], `工具键 ${def.key} 没有对应的界面映射`).toBe(def.name)
    }
  })

  it('界面映射里没有工具不认的键', () => {
    const keys = new Set(core.BOOK_DOCS.map((d) => d.key))
    for (const key of Object.keys(BOOK_DOC_TOOL_KEYS)) {
      expect(keys.has(key), `界面映射 ${key} 在工具侧不存在`).toBe(true)
    }
  })
})
