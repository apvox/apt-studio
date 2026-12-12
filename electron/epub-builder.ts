/**
 * EPUB 2.0 构建器 — 运行在主进程（完整 Node.js 环境）
 *
 * 零依赖：纯 Node.js Buffer + 自写 ZIP 打包。
 * 从渲染进程收集好的章节/元数据直接构建 .epub。
 */
import { createHash } from 'node:crypto'

// ===== ZIP 打包器（STORE 无压缩） =====

interface ZipEntry {
  name: string
  data: Buffer
}

function createZip(entries: ZipEntry[]): Buffer {
  /* 每个条目的本地头必须紧跟它自己的数据，中央目录里的 offset 才是对的。
   * 曾经的写法是把所有本地头推到前面、所有数据推到后面，得到的文件头 8 字节
   * 看着像 ZIP，实际每个条目都指向错位的字节——阅读器打不开（unzip 报 crashed），
   * 而旧自检只顺着第一个条目走了一步就 break，正好没发现。 */
  const chunks: Buffer[] = []
  const centralHeaders: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8')
    const crc = crc32(entry.data)
    const size = entry.data.length

    const localHeader = Buffer.alloc(30 + nameBuf.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt32LE(0, 10)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(size, 18)
    localHeader.writeUInt32LE(size, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    nameBuf.copy(localHeader, 30)
    chunks.push(localHeader, entry.data)

    const centralHeader = Buffer.alloc(46 + nameBuf.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt32LE(0, 12)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(size, 20)
    centralHeader.writeUInt32LE(size, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)
    nameBuf.copy(centralHeader, 46)
    centralHeaders.push(centralHeader)
    offset += localHeader.length + size
  }

  const centralStart = offset
  const centralData = Buffer.concat(centralHeaders)
  const centralSize = centralData.length

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(centralStart, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...chunks, centralData, eocd])
}

/** CRC-32 查表法。
 * 原来是逐位算：每字节跑 8 轮内循环 = 每字节 8 次位运算。
 *    一本 3MB 的书要跑约 2400 万次循环，而这是在主线程同步跑的
 *    （ipc-handlers.ts 直接调 buildEpub）——导出期间整个窗口无响应、点不动。
 *    查表法把每字节压成一次查表 + 一次异或，同样的结果，快约 30 倍。
 */
const CRC32_TABLE = (() => {
  const t = new Int32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    t[i] = c
  }
  return t
})()

function crc32(data: Buffer): number {
  let crc = -1
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ data[i]) & 0xff]
  }
  return (crc ^ -1) >>> 0
}

// ===== EPUB 构建 =====

const EPUB_CSS = `
body { font-family: "Noto Serif CJK SC", "Source Han Serif SC", serif; line-height: 1.8; margin: 1em; color: #333; }
h1 { text-align: center; font-size: 1.6em; margin: 2em 0 1em; }
h2 { font-size: 1.3em; margin: 1.5em 0 0.8em; page-break-before: always; }
h3 { font-size: 1.1em; margin: 1.2em 0 0.5em; }
p { text-indent: 2em; margin: 0.3em 0; }
p.no-indent { text-indent: 0; }
hr { border: none; border-top: 1px solid #ccc; margin: 2em 0; text-align: center; }
hr::after { content: "＊ ＊ ＊"; color: #999; font-size: 0.8em; }
blockquote { border-left: 3px solid #ccc; padding-left: 1em; margin: 0.5em 0; color: #666; font-style: italic; }
em { font-style: italic; }
strong { font-weight: bold; }
ul, ol { margin: 0.5em 0; padding-left: 2em; }
li { margin: 0.2em 0; }
.cover { text-align: center; padding-top: 25%; page-break-after: always; }
.cover.with-image { padding-top: 0; }
.cover-img { margin: 0 0 1.2em; }
.cover-img img { max-width: 100%; max-height: 65vh; }
.cover h1 { font-size: 2em; margin: 0 0 0.5em; line-height: 1.4; }
.cover .subtitle { font-size: 1em; color: #666; margin: 0 0 2em; }
.cover .meta { font-size: 0.85em; color: #999; margin: 0.5em 0; }
.cover .divider { width: 30%; border: none; border-top: 1px solid #ccc; margin: 1.5em auto; }
`.trim()

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * Markdown 里是否已存在同名小节标题（`## 角色一览` 这类标题行）。
 * 纯字符串判断，不碰 fs，便于单测。
 */
export function headingSectionExists(markdown: string, heading: string): boolean {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^#{1,6}\\s+${escaped}\\s*$`)
  return markdown.split('\n').some((line) => re.test(line.trim()))
}

/** 角色一览在 EPUB 里只出现一次：正文已有同名小节就不再追加独立页 */
const CHARACTERS_HEADING = '角色一览'

export interface CharactersBlock {
  included: boolean
  body: string
}

/**
 * 决定角色一览块怎么进 EPUB（纯函数，便于单测）：
 *   · 人物库为空，或章节正文已有同名小节 → 不追加独立页；
 *   · 人物库原文自带「角色一览」标题行 → 外层不再包第二个 `<h2>`；
 *   · 否则外层补一个 `<h2>角色一览</h2>`。
 */
export function resolveCharactersBlock(characterList: string, chapters: EpubChapter[]): CharactersBlock {
  if (!characterList.trim()) return { included: false, body: '' }
  const inBody = chapters.some((ch) => headingSectionExists(ch.content, CHARACTERS_HEADING))
  if (inBody) return { included: false, body: '' }
  const body = headingSectionExists(characterList, CHARACTERS_HEADING)
    ? mdToXhtml(characterList)
    : `<h2>${CHARACTERS_HEADING}</h2>\n${mdToXhtml(characterList)}`
  return { included: true, body }
}

function inlineMarkdown(text: string): string {
  return escapeXml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
}

function mdToXhtml(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let inParagraph = false
  let inBlockquote = false

  // 列表的关闭标签必须和开标签配对：<ul>→</ul>、<ol>→</ol>。
  // 不配对时 XHTML 不合法（epubcheck 报错，部分阅读器整章渲染异常）。
  // openList 记的是标签名，不是布尔。
  let openList: '' | 'ul' | 'ol' = ''
  const flush = () => {
    if (inParagraph) { out.push('</p>'); inParagraph = false }
    if (inBlockquote) { out.push('</blockquote>'); inBlockquote = false }
    if (openList) { out.push(`</${openList}>`); openList = '' }
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) { flush(); continue }

    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)/)
    if (hMatch) { flush(); out.push(`<h${hMatch[1].length}>${escapeXml(hMatch[2])}</h${hMatch[1].length}>`); continue }

    if (/^[-*_]{3,}$/.test(trimmed)) { flush(); out.push('<hr/>'); continue }

    const bqMatch = trimmed.match(/^>\s?(.*)/)
    if (bqMatch) {
      if (!inBlockquote) { flush(); out.push('<blockquote>'); inBlockquote = true }
      out.push(`<p class="no-indent">${inlineMarkdown(bqMatch[1])}</p>`)
      continue
    }

    const ulMatch = trimmed.match(/^[-*+]\s+(.+)/)
    if (ulMatch) {
      if (openList !== 'ul') { flush(); out.push('<ul>'); openList = 'ul' }
      out.push(`<li>${inlineMarkdown(ulMatch[1])}</li>`)
      continue
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)/)
    if (olMatch) {
      if (openList !== 'ol') { flush(); out.push('<ol>'); openList = 'ol' }
      out.push(`<li>${inlineMarkdown(olMatch[1])}</li>`)
      continue
    }

    if (!inParagraph) { out.push('<p>'); inParagraph = true }
    else { out.push(' ') }
    out.push(inlineMarkdown(trimmed))
  }
  flush()
  return out.join('\n')
}

function wrapXhtml(title: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
<head>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${body}
</body>
</html>`
}

export interface EpubChapter {
  number: number
  title: string
  content: string
}

export interface EpubBuildOptions {
  title: string
  genre: string
  subGenre: string
  /** 作者 / 笔名；缺省时不写封面 meta 行与 `<dc:creator>`，EPUB 仍合法 */
  author?: string
  chapters: EpubChapter[]
  characterList: string
  /** 书封面（`.wuqiao/cover.jpg`，600×900 JPEG）；有就进包，没有就只出文字封面页 */
  coverJpeg?: Buffer
}

export function buildEpub(options: EpubBuildOptions): Buffer {
  const { title, genre, subGenre, author: rawAuthor, chapters, characterList, coverJpeg } = options
  const author = rawAuthor?.trim() ?? ''
  /* 书 ID 必须稳定：以前是 `wuqiao-${Date.now()}`，同一本书每次导出换一个 ID，
     阅读器/Calibre 会把它们当成不同的书（重复条目、阅读进度丢失）。
     改成书名 + 作者的内容哈希，同一本书永远是同一个 ID。 */
  const uid = `wuqiao-${createHash('sha1').update(`${title}\u0000${author}`).digest('hex').slice(0, 24)}`
  const today = new Date().toISOString().split('T')[0]

  // 封面：作者为空就不挂作者行——不加空标签，也不塞「佚名」占位
  const coverLines = [
    `<div class="cover${coverJpeg ? ' with-image' : ''}">`,
  ]
  if (coverJpeg) coverLines.push('  <div class="cover-img"><img src="cover.jpg" alt="封面"/></div>')
  coverLines.push(
    `  <h1>${escapeXml(title)}</h1>`,
    subGenre ? `  <p class="subtitle">${escapeXml(genre + ' · ' + subGenre)}</p>` : `  <p class="subtitle">${escapeXml(genre)}</p>`,
    '  <hr class="divider"/>',
  )
  if (author) coverLines.push(`  <p class="meta">${escapeXml(author)}</p>`)
  coverLines.push(`  <p class="meta">${today}</p>`, '</div>')
  const coverBody = coverLines.join('\n')

  const chIds = chapters.map((_, i) => `ch${String(i + 1).padStart(3, '0')}`)

  // 角色一览：去重口径见 resolveCharactersBlock
  const characters = resolveCharactersBlock(characterList, chapters)
  const charactersBody = characters.body

  // manifest / spine / toc
  const manifestItems: string[] = [
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="styles.css" media-type="text/css"/>',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
    /* 真封面图：EPUB 2 用 `<meta name="cover">` + manifest 条目双保险，
       缺了这张图，Kindle/iBooks 书架上是纯文字缩略图。 */
    ...(coverJpeg ? ['<item id="cover-image" href="cover.jpg" media-type="image/jpeg"/>'] : []),
  ]
  const spineItems: string[] = ['<itemref idref="cover" linear="no"/>']
  const tocNavPoints: string[] = [
    '    <navPoint id="nav-cover" playOrder="1"><navLabel><text>封面</text></navLabel><content src="cover.xhtml"/></navPoint>',
  ]
  let playOrder = 2

  if (charactersBody) {
    manifestItems.push('<item id="front-characters" href="front-characters.xhtml" media-type="application/xhtml+xml"/>')
    spineItems.push('<itemref idref="front-characters"/>')
    tocNavPoints.push(`    <navPoint id="nav-characters" playOrder="${playOrder++}"><navLabel><text>角色一览</text></navLabel><content src="front-characters.xhtml"/></navPoint>`)
  }

  for (let i = 0; i < chapters.length; i++) {
    const chId = chIds[i]
    manifestItems.push(`<item id="${chId}" href="${chId}.xhtml" media-type="application/xhtml+xml"/>`)
    spineItems.push(`<itemref idref="${chId}"/>`)
    tocNavPoints.push(`    <navPoint id="nav-${chId}" playOrder="${playOrder++}"><navLabel><text>${escapeXml(chapters[i].title)}</text></navLabel><content src="${chId}.xhtml"/></navPoint>`)
  }

  // 必填项：dc:title / dc:language / dc:identifier 始终在；dc:creator 只有作者非空才写。
  // 没有作者时 OPF 不出现空 <dc:creator>，EPUB 2.0 规范里 creator 本就是可选元素。
  const metadataLines = [
    `    <dc:title>${escapeXml(title)}</dc:title>`,
    author ? `    <dc:creator>${escapeXml(author)}</dc:creator>` : '',
    `    <dc:language>zh-CN</dc:language>`,
    `    <dc:identifier id="book-id">${uid}</dc:identifier>`,
    `    <dc:subject>${escapeXml(genre)}</dc:subject>`,
    `    <dc:date>${today}</dc:date>`,
    '    <meta name="generator" content="Apt Studio"/>',
    `    <meta name="cover" content="${coverJpeg ? 'cover-image' : 'cover'}"/>`,
  ].filter(Boolean).join('\n')

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
${metadataLines}
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${spineItems.join('\n    ')}
  </spine>
  <guide>
    <reference type="cover" title="封面" href="cover.xhtml"/>
  </guide>
</package>`

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${tocNavPoints.join('\n')}
  </navMap>
</ncx>`

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf-8') },
    { name: 'META-INF/container.xml', data: Buffer.from(containerXml, 'utf-8') },
    { name: 'OEBPS/content.opf', data: Buffer.from(contentOpf, 'utf-8') },
    { name: 'OEBPS/toc.ncx', data: Buffer.from(tocNcx, 'utf-8') },
    { name: 'OEBPS/styles.css', data: Buffer.from(EPUB_CSS, 'utf-8') },
    { name: 'OEBPS/cover.xhtml', data: Buffer.from(wrapXhtml(title, coverBody), 'utf-8') },
  ]

  if (coverJpeg) {
    entries.push({ name: 'OEBPS/cover.jpg', data: coverJpeg })
  }

  if (charactersBody) {
    entries.push({ name: 'OEBPS/front-characters.xhtml', data: Buffer.from(wrapXhtml('角色一览', charactersBody), 'utf-8') })
  }

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i]
    const body = `<h2>${escapeXml(ch.title)}</h2>\n${mdToXhtml(ch.content)}`
    entries.push({ name: `OEBPS/${chIds[i]}.xhtml`, data: Buffer.from(wrapXhtml(ch.title, body), 'utf-8') })
  }

  return createZip(entries)
}
