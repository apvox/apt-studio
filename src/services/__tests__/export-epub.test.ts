import { describe, expect, it } from 'vitest'
import {
  buildEpub,
  headingSectionExists,
  resolveCharactersBlock,
  type EpubBuildOptions,
  type EpubChapter,
} from '../../../electron/epub-builder'

/**
 * EPUB 角色一览去重口径。
 *
 * 旧版症状：服务层包了一层 `## 角色一览`，builder 外层又包一个 `<h2>`，
 * 目录和正文里「角色一览」出现两次。现在去重规则收成 resolveCharactersBlock：
 *   · 人物库为空 → 不追加；
 *   · 章节正文已有同名小节 → 不追加独立页；
 *   · 人物库原文自带标题行 → 外层不再包第二个 `<h2>`。
 */

const chapter = (content: string): EpubChapter => ({ number: 1, title: '第1章', content })

describe('headingSectionExists —— 同名小节识别', () => {
  it('认出一到六级标题行的同名小节', () => {
    expect(headingSectionExists('## 角色一览\n- 甲', '角色一览')).toBe(true)
    expect(headingSectionExists('# 角色一览', '角色一览')).toBe(true)
  })

  it('相近标题、普通正文行不算同名小节', () => {
    expect(headingSectionExists('## 角色卡\n- 甲', '角色一览')).toBe(false)
    expect(headingSectionExists('角色一览：甲和乙', '角色一览')).toBe(false)
    expect(headingSectionExists('', '角色一览')).toBe(false)
  })
})

describe('resolveCharactersBlock —— 角色一览只出现一次', () => {
  it('人物库非空且正文没有同名小节 → 独立页带一个外层标题', () => {
    const block = resolveCharactersBlock('## 陆昭\n- 读尸的', [])
    expect(block.included).toBe(true)
    expect(block.body.match(/<h2>角色一览<\/h2>/g)).toHaveLength(1)
  })

  it('章节正文已有「角色一览」小节 → 不再追加独立页', () => {
    const block = resolveCharactersBlock('## 陆昭\n- 读尸的', [chapter('## 角色一览\n- 甲')])
    expect(block.included).toBe(false)
    expect(block.body).toBe('')
  })

  it('人物库原文自带标题行 → 外层不包第二个标题', () => {
    const block = resolveCharactersBlock('## 角色一览\n## 陆昭\n- 读尸的', [])
    expect(block.included).toBe(true)
    expect(block.body.match(/<h2>角色一览<\/h2>/g)).toHaveLength(1)
  })

  it('人物库为空 / 纯空白 → 不追加', () => {
    expect(resolveCharactersBlock('', []).included).toBe(false)
    expect(resolveCharactersBlock('   \n ', []).included).toBe(false)
  })
})

// EPUB 里没有作者 / 笔名数据字段：缺省时不写 `<dc:creator>`，也不在封面挂作者行，
// 更不塞「佚名」占位。ZIP 是 STORE 无压缩，XML 原文在 Buffer 里可直接检索。

function baseEpubOptions(): EpubBuildOptions {
  return { title: '测试书', genre: '小说', subGenre: '', chapters: [], characterList: '' }
}

describe('作者 / 笔名可选', () => {
  it('不传作者时 OPF 不出现 <dc:creator>，封面不挂作者行', () => {
    const raw = buildEpub(baseEpubOptions()).toString('utf8')
    expect(raw).not.toContain('<dc:creator>')
    expect(raw).not.toContain('佚名')
  })

  it('作者为纯空白按缺省处理：同样不写 creator', () => {
    const raw = buildEpub({ ...baseEpubOptions(), author: '   ' }).toString('utf8')
    expect(raw).not.toContain('<dc:creator>')
  })

  it('传作者时 OPF 出现 <dc:creator>，封面 meta 行带上作者', () => {
    const raw = buildEpub({ ...baseEpubOptions(), author: '陆昭' }).toString('utf8')
    expect(raw).toContain('<dc:creator>陆昭</dc:creator>')
    expect(raw).toContain('<p class="meta">陆昭</p>')
  })
})

/**
 * ZIP 布局回归：以前把所有本地头拼在前面、所有数据拼在后面，
 * 文件头像 ZIP、中央目录也齐全，但第二条起所有条目都读不出来
 * （.NET / unzip 报 "A local file header is corrupt"）。
 * 这里按规范逐条读本地头 + 数据，并要求中央目录里的 offset 指回同一个头。
 */
function readLocalEntries(buf: Buffer): Array<{ name: string; data: Buffer; offset: number }> {
  const out: Array<{ name: string; data: Buffer; offset: number }> = []
  let off = 0
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const nameLen = buf.readUInt16LE(off + 26)
    const extraLen = buf.readUInt16LE(off + 28)
    const size = buf.readUInt32LE(off + 18)
    const start = off + 30 + nameLen + extraLen
    out.push({ name: buf.toString('utf8', off + 30, off + 30 + nameLen), data: buf.subarray(start, start + size), offset: off })
    off = start + size
  }
  return out
}

function readCentralEntries(buf: Buffer): Array<{ name: string; offset: number }> {
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('没有 EOCD')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  const out: Array<{ name: string; offset: number }> = []
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目录头损坏')
    const nameLen = buf.readUInt16LE(off + 28)
    out.push({ name: buf.toString('utf8', off + 46, off + 46 + nameLen), offset: buf.readUInt32LE(off + 42) })
    off += 46 + nameLen + buf.readUInt16LE(off + 30) + buf.readUInt16LE(off + 32)
  }
  return out
}

describe('ZIP 结构：每个条目都能按规范读出来', () => {
  const epub = buildEpub({
    ...baseEpubOptions(),
    chapters: [{ number: 1, title: '第1章 夜班', content: '第一段。\n\n第二段。' }],
    characterList: '## 林澈\n- 夜班快递员',
  })

  it('mimetype 是第一条且内容正确（阅读器靠它认格式）', () => {
    const first = readLocalEntries(epub)[0]
    expect(first.name).toBe('mimetype')
    expect(first.data.toString('utf8')).toBe('application/epub+zip')
  })

  it('本地头后紧跟自身数据：条目内容与名字对得上', () => {
    const entries = readLocalEntries(epub)
    expect(entries.map((e) => e.name)).toEqual([
      'mimetype',
      'META-INF/container.xml',
      'OEBPS/content.opf',
      'OEBPS/toc.ncx',
      'OEBPS/styles.css',
      'OEBPS/cover.xhtml',
      'OEBPS/front-characters.xhtml',
      'OEBPS/ch001.xhtml',
    ])
    const opf = entries.find((e) => e.name === 'OEBPS/content.opf')!
    expect(opf.data.toString('utf8')).toContain('<package')
    const chapter = entries.find((e) => e.name === 'OEBPS/ch001.xhtml')!
    expect(chapter.data.toString('utf8')).toContain('第一段。')
  })

  it('中央目录的 offset 指回同名的本地头（解压器的查找依据）', () => {
    const locals = readLocalEntries(epub)
    const central = readCentralEntries(epub)
    expect(central).toHaveLength(locals.length)
    for (const c of central) {
      const local = locals.find((l) => l.name === c.name)
      expect(local, c.name).toBeTruthy()
      expect(c.offset).toBe(local!.offset)
    }
  })
})
