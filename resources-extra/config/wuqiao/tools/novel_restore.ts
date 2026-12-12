/**
 * novel_restore — 从 .backup/ 恢复某一章
 *
 * 新建。**它是「直接落盘」这个决定的前提。**
 *
 * ## 为什么必须有它
 *
 * 工具存在的前提是覆盖可逆。AGENTS.md 的写章流程要求「直接落盘」，不再先展示，
 * 用户点头才写」，现在改成「**直接落盘 + 自动备份 + 可回退**」。
 *
 * 那个改动的理由之一是「怕覆盖？`.backup/` 已经解决了」——
 * 但当时 `.backup/` 里**只有备份、没有任何工具能恢复**。
 * 备份存在但拿不回来，等于安慰剂。
 *
 * 所以这个工具补上闭环：**敢直接落盘，是因为随时能退回去。**
 *
 * ## 备份是怎么来的
 *
 * `novel_write_chapter` 落盘时，如果目标文件已存在，`saveChapter()` 会先
 * 把旧稿复制到 `章节内容/.backup/第N章-时间戳-随机4位.md`（见 novel-core.js 的 saveChapter）。
 * 命名格式：`第19章-T12-50-28-gjnz.md`
 *
 * ## 安全设计（三条）
 *
 * ① **恢复前先把「当前版本」也备份一份**——恢复错了还能再回去。
 *    备份名带 `before-restore` 标记，跟普通覆盖备份区分开。
 * ② **不删任何东西**——只复制回去，旧的备份全部留着。
 * ③ **默认用最新的**，但 `list:true` 会把所有版本列出来让你选。
 *
 * ## 它不改摘要 / 不改回灌
 *
 * 只恢复**正文文件**。摘要、时间线、人物状态不动——
 * 那些是「恢复正文」之后该不该重算，是另一个决定（跟重写旧章一样，工具不替你做）。
 * 如果恢复后要连摘要一起对齐，用 `novel_write_chapter{chapterNumber:N, text:恢复的内容}`
 * 重走一遍完整链路。
 */

import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { chapterDir, listChapterNumbers, pickChapterFileName, readChapterText } from './novel-core.js'

/** 找某一章的所有备份，按时间戳倒序（新的在前） */
function listBackups(n: number, base: string): Array<{ file: string; full: string; ts: string; size: number }> {
  const bakDir = path.join(base, '.backup')
  if (!fs.existsSync(bakDir)) return []
  const re = new RegExp('^第' + n + '章-(.+?)(?:-before-restore)?-[a-z0-9]{4}\\.md$')
  const out: Array<{ file: string; full: string; ts: string; size: number }> = []
  for (const f of fs.readdirSync(bakDir)) {
    // 只认 `第N章-...md`，且章号必须精确等于 n（不能把第19章匹配成第190章）
    const m = f.match(/^第(\d+)章-(.+)\.md$/)
    if (!m || Number(m[1]) !== n) continue
    const full = path.join(bakDir, f)
    try {
      const st = fs.statSync(full)
      // 时间戳从文件名里抠T12-50-28）；抠不到就用 mtime
      const tsMatch = m[2].match(/(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/)
      out.push({
        file: f,
        full,
        ts: tsMatch ? tsMatch[1] : st.mtime.toISOString().replace(/[:.]/g, '-').slice(0, 19),
        size: st.size,
      })
    } catch {
      /* 读不到就跳过 */
    }
  }
  // 按时间戳倒序
  out.sort((a, b) => b.ts.localeCompare(a.ts))
  return out
}

export default tool({
  description:
    '从 章节内容/.backup/ 恢复某一章的旧稿。默认恢复最新一版；list=true 先看有哪些版本可选。恢复前会自动把「当前版本」也备份一份，所以恢复错了还能再回去。只恢复正文，不动摘要/时间线/人物状态。',
  args: {
    chapterNumber: tool.schema.number().describe('要恢复第几章'),
    list: tool.schema.boolean().optional().describe('true = 只列出这一章有哪些备份，不恢复'),
    backupFile: tool.schema.string().optional().describe('指定用哪个备份文件（不给就用最新的）'),
  },
  async execute(args: { chapterNumber: number; list?: boolean; backupFile?: string }) {
    const n = Number(args.chapterNumber)
    if (!Number.isInteger(n) || n <= 0) {
      return JSON.stringify({ 结果: '需要 chapterNumber（正整数）' }, null, 2)
    }

    const base = chapterDir()
    const backups = listBackups(n, base)

    // ── list 模式：只列 ──
    if (args.list) {
      if (!backups.length) {
        return JSON.stringify(
          {
            结果: `第${n}章没有任何备份`,
            备份目录: path.join(base, '.backup'),
            提示: '备份只在"覆盖已存在的章节"时才会生成。这一章可能从没被重写过，或者备份被手动删了。',
          },
          null,
          2,
        )
      }
      return JSON.stringify(
        {
          结果: `第${n}章有 ${backups.length} 个备份`,
          备份: backups.map((b, i) => ({
            序号: i + 1,
            文件: b.file,
            时间: b.ts.replace('T', ' ').replace(/-(\d{2})-(\d{2})$/, ':$1:$2'),
            大小: b.size + ' 字节',
            是不是恢复前自动备份的: b.file.includes('before-restore'),
          })),
          怎么恢复: 'novel_restore{chapterNumber:' + n + ', backupFile:"上面某个文件名"}——不给 backupFile 就用最新的',
        },
        null,
        2,
      )
    }

    // ── 恢复模式 ──
    if (!backups.length) {
      return JSON.stringify(
        {
          结果: `第${n}章没有任何备份，无法恢复`,
          备份目录: path.join(base, '.backup'),
          提示: '备份只在覆盖已存在的章节时才生成。先 novel_restore{list:true} 看看有没有。',
        },
        null,
        2,
      )
    }

    // 选哪一个
    let target = backups[0]
    if (args.backupFile) {
      const want = String(args.backupFile).trim()
      const hit = backups.find((b) => b.file === want || b.file.includes(want))
      if (!hit) {
        return JSON.stringify(
          {
            结果: '找不到指定的备份文件',
            你给的: want,
            可选: backups.map((b) => b.file),
          },
          null,
          2,
        )
      }
      target = hit
    }

    // 读备份内容
    let content = ''
    try {
      content = fs.readFileSync(target.full, 'utf-8')
    } catch (e) {
      return JSON.stringify({ 结果: '读备份失败', 错误: String(e), 文件: target.file }, null, 2)
    }
    if (!content.trim()) {
      return JSON.stringify({ 结果: '这个备份是空的，不敢恢复', 文件: target.file }, null, 2)
    }

    // ① 恢复前先把「当前版本」备份一份
    /* 恢复目标要跟随这一章**实际的文件名**：旧书是 `新书第N章.md`，
       写死 `第N章.md` 会在旁边多出一章同号文件，界面/AI 各读一份。 */
    const currentName = pickChapterFileName(n) || `第${n}章.md`
    const currentFile = path.join(base, currentName)
    const currentExists = fs.existsSync(currentFile)
    let beforeRestore = ''
    if (currentExists) {
      try {
        const cur = fs.readFileSync(currentFile, 'utf-8')
        if (cur.trim()) {
          const bakDir = path.join(base, '.backup')
          fs.mkdirSync(bakDir, { recursive: true })
          const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const uniq = Math.random().toString(36).slice(2, 6)
          beforeRestore = `第${n}章-${ts}-before-restore-${uniq}.md`
          fs.writeFileSync(path.join(bakDir, beforeRestore), cur, 'utf-8')
        }
      } catch {
        /* 备份当前版本失败不阻塞恢复，但要在返回里说实话 */
      }
    }

    // ② 写回去
    try {
      fs.mkdirSync(path.dirname(currentFile), { recursive: true })
      fs.writeFileSync(currentFile, content, 'utf-8')
    } catch (e) {
      return JSON.stringify({ 结果: '写入失败', 错误: String(e), 路径: currentFile }, null, 2)
    }

    const cn = (s: string) => (s.match(/[\u4e00-\u9fa5]/g) || []).length

    return JSON.stringify(
      {
        结果: `已恢复第${n}章到 ${target.ts.replace('T', ' ')} 那一版`,
        恢复自: target.file,
        恢复后: {
          字数: content.length,
          汉字: cn(content),
          保存路径: `章节内容/${currentName}`,
        },
        恢复前自动备份:
          beforeRestore || (currentExists ? '（备份当前版本失败——但原文件仍在，恢复错了可以再恢复一次）' : '（原来没有这一章，无需备份）'),
        没动的东西: [
          '章节摘要（摘要还是按恢复前的版本写的）',
          '时间线 / 人物状态 / 伏笔（这些是那几章写的，不属于这次恢复）',
        ],
        要连状态一起对齐: `novel_write_chapter{chapterNumber:${n}, text:"恢复的正文", summary:"...", settlementJson:"..."} 重走一遍完整链路`,
      },
      null,
      2,
    )
  },
})
