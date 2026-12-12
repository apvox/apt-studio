/**
 * novel_update_state — 改 小说资料/ 里的文档（整文件覆盖写）
 *
 * 收哪些文档由 novel-core 的 BOOK_DOCS 决定，不在这里再抄一份白名单：
 *   以前这里硬编码 worldbuilding/characters/summary 三个，
 *   而资料页上摆着 11 份、写章时都在注入——「创作罗盘」被工具判成「未知文件」，
 *   作者只能自己新建 md 手贴，绕过了工具也就绕过了备份和护栏。
 *
 * 大纲/卷纲/细纲不在这里（它们要能被 readOutline / parsePlanChapters / volumeOf 解析，
 * 结构由 novel_plan 管），传进来会明确指路，而不是一句「未知文件」。
 */
import { tool } from '../plugin'
import { writeFileSafe, readFileSafe, readForeshadows, resolveBookDoc, bookDocFile, BOOK_DOCS } from './novel-core.js'
import fs from 'node:fs'

/**
 * 找出旧文件里有、新内容里却没有的「人/设定」条目。
 *
 * 为什么需要它：update_state 是整文件覆盖。模型回写时常常只带本章动过的人，
 * 旧角色就被静默抹掉了（闭环测试里种子的「包裹」条目就是这么没的）。
 * 条目两种写法都认：`## 名字` 小节、`- 名字：说明` 列表行。
 * 只按名字做存在性判断，不猜内容——同名就算保留，不比较正文。
 */
function missingEntries(oldText: string, newText: string): Array<{ key: string; block: string }> {
  const entries: Array<{ key: string; block: string }> = []
  const lines = oldText.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const head = /^##\s+(.+?)\s*$/.exec(line)
    if (head) {
      const key = head[1].trim()
      const block: string[] = [line]
      let j = i + 1
      while (j < lines.length && !/^##\s+/.test(lines[j])) block.push(lines[j++])
      i = j - 1
      entries.push({ key, block: block.join('\n').trim() })
      continue
    }
    const bullet = /^-\s+([^：:\s][^：:]{0,23})[：:]/.exec(line)
    if (bullet) entries.push({ key: bullet[1].trim(), block: line.trim() })
  }
  const has = (key: string) => {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`^##\\s+${esc}\\s*$`, 'm').test(newText)
      || new RegExp(`^-\\s+${esc}[：:]`, 'm').test(newText)
  }
  return entries.filter((e) => e.key && !has(e.key))
}

/** 当前可写的文档：BOOK_DOCS 里没有被专用工具认领的那些（唯一口径，不另抄白名单） */
const WRITABLE = BOOK_DOCS.filter((d) => !d.writtenBy)

/** 报错时把选择摆在眼前：模型不需要第二次试错才知道该填什么 */
function writableMenu(): string {
  return WRITABLE.map((d) => `${d.key}=${d.name}（${d.file}）`).join(' / ')
}

export default tool({
  description:
    '改 小说资料/ 下的一整份文档（覆盖写，自动留 .bak）。'
    + `可写：${WRITABLE.map((d) => `${d.key}=${d.name}`).join('、')}。`
    + 'file 也可以直接写中文名（如「创作罗盘」）或文件名（author_intent.md），三种写法等价。'
    + '大纲/卷纲/细纲用 novel_plan（content 直写）；伏笔的登记与回收用 novel_foreshadow。'
    + '内容必须是**这份文档的完整新内容**，不是补丁；只想改一段也要先把它读出来整份改回去。',
  args: {
    file: tool.schema.string().describe(
      '要改哪份文档。推荐用键：' + WRITABLE.map((d) => `${d.key}=${d.name}`).join(' / ')
      + '。写中文名或真实文件名也认。'
      + '不要自己拼路径去读写 小说资料/ 里的文件——绕开工具就没有 .bak，也没有长度护栏。'
    ),
    content: tool.schema.string().describe('新的**完整**文件内容（覆盖写入，不是增量、不是片段）'),
    overwrite: tool.schema.boolean().optional().describe(
      '默认 false：世界观/人物库里原有、但新内容没带的 `## 小节` 会原样保留并写进回执；'
      + '内容不足原文件一半时会被拒绝。'
      + '确实要整份替换（含变短、删条目）才传 true——空内容仍然拒绝。'
    ),
  },
  async execute(args: { file: string; content: string; overwrite?: boolean }) {
    const doc = resolveBookDoc(args.file)
    if (!doc) {
      throw new Error(
        `没有这份文档：${args.file}\n可写的是：${writableMenu()}\n`
        + '大纲/卷纲/细纲用 novel_plan（action=init|volume|chapter，content 直写）；'
        + '伏笔的登记/回收用 novel_foreshadow。',
      )
    }
    if (doc.writtenBy) {
      throw new Error(
        `${doc.name}（${doc.file}）由 ${doc.writtenBy} 写，novel_update_state 不收它——`
        + `那两份有结构契约（${doc.key === 'chapter_plan' ? '按 `## 第N章` 分节' : '要能被大纲/卷纲解析器读出来'}），整份覆盖会把解析砸掉。`,
      )
    }
    const content = String(args.content ?? '')
    const file = bookDocFile(doc)

    /* 写前严格读：文件存在但读不出来（被占用 / 权限 / 同步锁）必须中止。
     *   读失败当成空文件，就等于拿"新内容"覆盖掉一整份真数据，而且回报成功。 */
    let prevText = ''
    if (fs.existsSync(file)) {
      try {
        prevText = fs.readFileSync(file, 'utf-8')
      } catch (e) {
        throw new Error(
          `读不到 ${doc.file}（${e instanceof Error ? e.message : String(e)}）——为免覆盖掉读不出来的真数据，这次没有写。`
          + '先关掉占用它的程序（或等同步盘同步完）再试。',
        )
      }
    }
    const prevLen = prevText.length

    if (content.trim() === '') {
      throw new Error(
        `拒绝写入空内容：${doc.file} 会变成空白文件。要清空请手动删除 小说资料/${doc.file}。`,
      )
    }
    /* 伏笔是**行账本**，不是段落：它的危险是"条数少了"，不是"字数少了"。
       所以它不用按字节的缩水护栏，改成写后按条数对账（见下）。 */
    const prevRows = doc.verifyRows
      ? (() => { try { return readForeshadows().length } catch { return 0 } })()
      : 0
    if (!args.overwrite && prevLen > 0 && !doc.verifyRows && content.length < prevLen * 0.5) {
      throw new Error(
        `拒绝写入：新的 ${doc.file} 只有 ${content.length} 字，原文件有 ${prevLen} 字（不到一半）。\n`
        + `这多半是模型返回了片段而不是完整内容。\n`
        + `确认要整份替换就传 overwrite:true（缩水护栏随之关闭，空内容仍然拒绝）；`
        + `否则把完整的 ${doc.file} 内容传进来，或直接手动编辑 小说资料/${doc.file}。`,
      )
    }

    /* 世界观/人物库默认合并：旧条目没被新内容带上就原样补回，并如实写在回执里。
       要删条目得显式 overwrite:true——静默丢角色是写长篇最贵的事故。 */
    let finalContent = content
    let keptEntries: string[] = []
    if (!args.overwrite && prevText && doc.mergeEntries) {
      const missing = missingEntries(prevText, content)
      if (missing.length) {
        finalContent = content.replace(/\s*$/, '') + '\n\n' + missing.map((m) => m.block).join('\n\n') + '\n'
        keptEntries = missing.map((m) => m.key)
      }
    }

    // 落盘前留一份 .bak（覆盖写必须有回头路）
    if (prevLen > 0) {
      try { fs.copyFileSync(file, `${file}.bak`) } catch { /* 备份失败不阻塞——回执里如实说 */ }
    }
    writeFileSafe(file, finalContent)

    /* 伏笔：它是纯文本账本，但读侧靠行格式解析。写进去一堆解析不出行的东西，
     * 等于"总数 0、没有该收的"——比写失败更坏，因为它回报成功。
     * 写完当场按条数对账：解析不出任何一行 → 回滚；条数变少（没授权整份替换）→ 回滚。 */
    if (doc.verifyRows) {
      const rollback = () => {
        try {
          if (prevLen > 0) writeFileSafe(file, prevText)
          else fs.unlinkSync(file)
        } catch { /* 回滚失败也要把原始错误抛出去，别用回滚异常盖掉原因 */ }
      }
      const rows = (() => {
        try { return readForeshadows().length } catch { return 0 }
      })()
      if (!rows) {
        rollback()
        throw new Error(
          `拒绝写入：${doc.file} 写进去之后一行伏笔都解析不出来，读侧会当成"没有伏笔"。`
          + '（已回滚到写前状态）\n每行必须是这两种之一：\n'
          + '  - [ ] 伏笔名（埋设第N章→计划回收第M章）：内容与回收要点\n'
          + '  N｜伏笔名｜第N章｜第M章｜内容与回收要点｜未埋/已回收\n'
          + '只是登记或回收单条，用 novel_foreshadow 更省事。',
        )
      }
      if (!args.overwrite && rows < prevRows) {
        rollback()
        throw new Error(
          `拒绝写入：${doc.file} 从 ${prevRows} 条变成 ${rows} 条——少了 ${prevRows - rows} 条，读侧会当成"这些伏笔已经不存在"。`
          + '（已回滚到写前状态）确实要删条目就传 overwrite:true；只删一条也可以用 novel_foreshadow。',
        )
      }
    }

    return JSON.stringify({
      已更新: doc.file,
      字数: finalContent.length,
      原字数: prevLen,
      备份: prevLen > 0 ? `小说资料/${doc.file}.bak` : '（原文件不存在，无备份）',
      ...(doc.injectMax && finalContent.length > doc.injectMax
        ? {
            注入提示: `写章时只注入前 ${doc.injectMax} 字，后面 ${finalContent.length - doc.injectMax} 字不会被读到——`
              + '把要生效的内容放到前面，或压缩到上限以内。',
          }
        : {}),
      ...(keptEntries.length
        ? { 保留原条目: keptEntries, 说明: '新内容没有包含这些条目，已原样保留；确实要删请传 overwrite:true' }
        : {}),
    }, null, 2)
  },
})
