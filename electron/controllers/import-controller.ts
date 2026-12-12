import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { dialog } from 'electron'
import { getCurrentProjectPath } from '../database'
import { writeFileAtomic } from '../utils/atomic-write'
import type { HandlerTable } from '../ipc/route'

/**
 * 导入：选文件 → 解码 → 拆章。
 *
 * 拆章只认三种标题行：中文「第X章」、英文「Chapter X」、以及它们带 1~3 级 Markdown 井号的形式。
 * 一个标题都没命中时，整份文件算一章，用文件名当标题。
 */

/** 解析出的一章：序号 / 标题 / 正文 / 字符数 */
export interface ParsedChapter {
  ordinal: number
  title: string
  body: string
  chars: number
}

const CN_NUMERALS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  十: 10, 百: 100, 千: 1000,
}

const HEADING_PATTERNS = [
  /^第([一二三四五六七八九十百千零\d]+)章[\s：:·—-]*(.*)$/,
  /^Chapter\s+(\d+)[\s：:·—-]*(.*)$/i,
  /^#{1,3}\s+(?:第([一二三四五六七八九十百千零\d]+)章|Chapter\s+(\d+))[\s：:·—-]*(.*)$/i,
]

/** 「一百零三」→ 103；纯数字原样返回；认不出来给 0 */
export function parseChapterNumber(raw: string): number {
  const digits = Number.parseInt(raw, 10)
  if (!Number.isNaN(digits)) return digits

  let total = 0
  let pending = 0
  for (const ch of raw) {
    const value = CN_NUMERALS[ch]
    if (value === undefined) continue
    if (value >= 10) {
      total += (pending || 1) * value
      pending = 0
    } else {
      pending = value
    }
  }
  return total + pending
}

interface HeadingMatch {
  ordinal: number
  title: string
}

/** 命中标题行时返回章号与标题，否则 null */
function matchHeading(line: string): HeadingMatch | null {
  const text = line.trim()
  for (const pattern of HEADING_PATTERNS) {
    const m = text.match(pattern)
    if (!m) continue
    // 中文式捕获组是 1，Markdown 式是 1/2 二选一，标题永远在最后一组
    const numberText = m[1] ?? m[2] ?? ''
    const title = (m[m.length - 1] ?? '').trim()
    return { ordinal: parseChapterNumber(numberText), title: title || text }
  }
  return null
}

/** 标题前的文字短于这个长度就当作书名/作者，不单独成章 */
const PREAMBLE_MIN_CHARS = 30

/** 拼一章：正文去空白后为空就丢弃，字符数按去空白后的正文计 */
function composeChapter(ordinal: number, title: string, body: string): ParsedChapter | null {
  const text = body.trim()
  if (!text) return null
  return { ordinal, title, body: text, chars: text.length }
}

/**
 * 按标题行切块。返回 found=false 表示全文没有任何章节标题。
 * 标题前的正文（书名页、简介、序）保留为「序章」，不再丢弃。
 */
export function scanChapters(content: string): { found: boolean; chapters: ParsedChapter[] } {
  const lines = content.split('\n')
  const marks: { line: number; match: HeadingMatch }[] = []
  lines.forEach((line, index) => {
    const match = matchHeading(line)
    if (match) marks.push({ line: index, match })
  })
  if (marks.length === 0) return { found: false, chapters: [] }

  const chapters: ParsedChapter[] = []
  const push = (ordinal: number, title: string, body: string) => {
    const chapter = composeChapter(ordinal, title, body)
    if (chapter) chapters.push(chapter)
  }

  const preamble = lines.slice(0, marks[0].line).join('\n')
  if (preamble.trim().length >= PREAMBLE_MIN_CHARS) push(0, '序章', preamble)

  marks.forEach((mark, index) => {
    const end = marks[index + 1]?.line ?? lines.length
    push(mark.match.ordinal, mark.match.title, lines.slice(mark.line + 1, end).join('\n'))
  })

  return { found: true, chapters }
}

/**
 * 文本解码：先认 BOM，再按 UTF-8 严格解；解不开说明多半是 GBK/GB18030 的老 txt。
 * 严格模式很重要——宽松 UTF-8 会把 GBK 汉字解成一堆 U+FFFD，用户看到的是满地方块。
 */
export function decodeText(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3))
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2))
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer)
    } catch {
      return buffer.toString('utf8')
    }
  }
}

const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

/** 章号重复不丢章：先按章号、再按出现顺序排，然后统一从 1 连续编号 */
function normalize(chapters: ParsedChapter[]): ParsedChapter[] {
  return chapters
    .map((chapter, index) => ({ chapter, index }))
    .sort((a, b) => a.chapter.ordinal - b.chapter.ordinal || a.index - b.index)
    .map(({ chapter }, index) => ({ ...chapter, ordinal: index + 1 }))
}

/** 拆章失败的统一返回：章节与字数都归零，错误原因带回去 */
function splitFailure(error: string) {
  return { success: false, chapters: [] as ParsedChapter[], totalWords: 0, error }
}

/** 选文件对话框收哪些类型：导入只收纯文本与 Markdown */
const NOVEL_FILE_FILTERS = [
  { name: '小说文本', extensions: ['txt', 'md', 'text'] },
  { name: '所有文件', extensions: ['*'] },
]

/** 弹一次系统选文件框；取消或没选就回 null */
async function pickNovelFiles(): Promise<string[] | null> {
  const result = await dialog.showOpenDialog({
    title: '挑选要入库的小说文稿',
    filters: NOVEL_FILE_FILTERS,
    properties: ['openFile', 'multiSelections'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths
}

/** 章节标题进文件名前的净化：Windows 非法字符替换、控制字符剔除、去掉结尾空格/点。
 *  标题来自文稿（用户的书稿或别人给的 txt），不是什么都需要"做文件名"——
 *  但一旦含 `/` 就会把目标拼成嵌套目录，含 `:` `*` `?` 等则直接被 Windows 拒绝，
 *  整批导入回滚。净化后名字也用于判重，避免"净化后同名"的章节互相覆盖。 */
export function sanitizeChapterTitle(title: string): string {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    // eslint-disable-next-line no-control-regex -- 文件名需要过滤控制字符
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
  return cleaned.slice(0, 60).trim()
}

/** 一章 → 落盘文件名与目标路径；正文单独带出去，写临时文件时用 */
function buildChapterTarget(root: string, ch: { ordinal: number; title?: string; body: string }, fileName?: string) {
  const name = fileName ?? (ch.title ? `第${ch.ordinal}章 ${sanitizeChapterTitle(ch.title)}.md` : `第${ch.ordinal}章.md`)
  return { fileName: name, target: path.join(root, '章节内容', name), content: ch.body }
}

// ── 批次事务：暂存目录 + 清单记账 + 崩溃可收拾 ──────────────────

const INTERNAL_DIR = '.wuqiao'
const STAGING_PREFIX = 'import-staging-'
const MANIFEST_PREFIX = 'import-pending-'

/** 一批导入要落盘的一章（暂存副本路径与最终路径成对带出） */
export interface BatchChapterTarget {
  fileName: string
  staging: string
  target: string
  content: string
}

/** 一批导入的完整落盘计划：纯路径拼接，不碰磁盘，便于单测 */
export interface ImportBatchPlan {
  batchId: string
  root: string
  stagingDir: string
  manifestPath: string
  chapters: BatchChapterTarget[]
  skeleton: Array<{ file: string; target: string; content: string }>
  summaryPath: string
}

const SKELETON_FILES: Array<[string, string]> = [
  ['世界观.md', '# 世界观\n\n（导入后待补充——和助手对话逐步完善）\n'],
  ['人物库.md', '# 人物库\n\n（导入后待补充）\n'],
]

/** 拼一批导入的落盘计划：全部章节先进暂存目录，清单记最终路径 */
export function buildImportBatchPlan(root: string, chapters: Array<{ ordinal: number; title?: string; body: string }>): ImportBatchPlan {
  const batchId = `${Date.now()}-${randomUUID()}`
  const stagingDir = path.join(root, INTERNAL_DIR, STAGING_PREFIX + batchId)
  const manifestPath = path.join(root, INTERNAL_DIR, `${MANIFEST_PREFIX}${batchId}.json`)
  const infoDir = path.join(root, '小说资料')
  /* 同一批里两章标题净化后同名（或多文件导入两个同名文件）时，后写会把先写
     覆盖掉，而且 promote 顺序一换就丢另一章。批内先占名、重名补序号。 */
  const used = new Set<string>()
  const targets = chapters.map((ch) => {
    const base = buildChapterTarget(root, ch).fileName
    let fileName = base
    let n = 2
    while (used.has(fileName.toLowerCase())) {
      fileName = base.replace(/\.md$/, ` (${n}).md`)
      n += 1
    }
    used.add(fileName.toLowerCase())
    const built = buildChapterTarget(root, ch, fileName)
    return {
      fileName: built.fileName,
      staging: path.join(stagingDir, built.fileName),
      target: built.target,
      content: built.content,
    }
  })
  const skeleton = SKELETON_FILES.map(([file, content]) => ({
    file,
    target: path.join(infoDir, file),
    content,
  }))
  return {
    batchId,
    root,
    stagingDir,
    manifestPath,
    chapters: targets,
    skeleton,
    summaryPath: path.join(infoDir, '章节摘要.md'),
  }
}

/**
 * 回滚清单：本批可能安全删除的最终路径。
 * 章节一定是本批新建；骨架 / 摘要只有「原本不存在、本次才写」时才进清单（extras），
 * 避免崩溃恢复时把用户原有资料一起删掉。
 */
export function rollbackTargets(plan: ImportBatchPlan, extras: string[] = []): string[] {
  return [...plan.chapters.map((c) => c.target), ...extras]
}

/**
 * 导入时先占位的摘要（真正的摘要由助手后补）。
 *
 * 单独成函数的原因很实际：这份文本既写进 `章节摘要.md`，又用来算清单里的内容指纹。
 * 两处各拼一遍，只要换行差一个字符，崩溃恢复就会以为"文件被用户改过"而保留烂账。
 */
export function summaryContent(chapters: Array<{ ordinal: number; title?: string }>): string {
  const lines = chapters.map((ch) => `### 第${ch.ordinal}章\n${ch.title ? `${ch.title}\n` : ''}（导入，待助手补摘要）`)
  return lines.join('\n\n') + '\n'
}

/** 内容指纹：崩溃恢复拿它判断"这还是我写的那一份吗"（见 ImportBatchManifest.digests） */
function digestOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 清单文件内容（记账：崩在 promote 之前，下次启动按这份清单收烂账） */
export interface ImportBatchManifest {
  batchId: string
  createdAt: string
  stagingDir: string
  ownedTargets: string[]
  /**
   * 每个目标落盘后的**内容指纹**（sha256）。
   *
   * 崩溃恢复只按清单删文件，但清单是"本批打算写哪些"，不等于"本批到底写成了什么"：
   * 用户完全可能在两次启动之间打开过那章、改了两句。删一个"内容对不上"的文件，
   * 删掉的是用户的稿子，不是烂账。
   *
   * 为什么是指纹不是字节数：字节数只差长度，改同样长度的字（把「他」改成「她」）认不出来——
   * 那正好是最容易发生、也最不能误删的一类改动。一次 sha256 换"绝不删用户的字"。
   */
  digests?: Record<string, string>
  /**
   * 整批写完的旗标。
   *
   * 崩在"最后一章写完"与"清单删掉"之间时，清单还在、活其实已经干完了。
   * 没有这个旗标，下次启动会把一批**完整正确**的章节当烂账删干净——
   * 这比不清理更糟：不清理只是留垃圾，误清理是丢稿。
   */
  completed?: boolean
}

/** 解析清单文件内容；格式坏了返回 null（不当成有效批次收） */
export function parseImportManifest(raw: string): ImportBatchManifest | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ImportBatchManifest>
    if (!parsed || !Array.isArray(parsed.ownedTargets)) return null
    const digests: Record<string, string> = {}
    if (parsed.digests && typeof parsed.digests === 'object') {
      for (const [file, digest] of Object.entries(parsed.digests)) {
        if (typeof digest === 'string' && digest.length > 0) digests[file] = digest
      }
    }
    return {
      batchId: String(parsed.batchId ?? ''),
      createdAt: String(parsed.createdAt ?? ''),
      stagingDir: typeof parsed.stagingDir === 'string' ? parsed.stagingDir : '',
      ownedTargets: parsed.ownedTargets.filter((t): t is string => typeof t === 'string'),
      ...(Object.keys(digests).length > 0 ? { digests } : {}),
      ...(parsed.completed === true ? { completed: true } : {}),
    }
  } catch {
    return null
  }
}

/**
 * 收拾上次崩溃留下的半成品批次。
 *
 * 读 `<书>/.wuqiao/import-pending-*.json`：
 *  · `completed: true` → 活已经干完，只清暂存目录与清单，**目标一个都不动**；
 *  · 否则逐个比内容指纹：和清单记的一致才删（那确实是本批写的半成品或成品），
 *    对不上（用户改过 / 旧清单没记指纹）就保留并在日志里点名。
 *
 * 崩溃恢复只认清单——没有清单的残片不主动猜着删，避免把用户原有内容误删。
 *
 * @returns 本次清理掉的清单份数（日志 / 测试用）
 */
export async function sweepStaleImportBatches(root: string): Promise<number> {
  const internalDir = path.join(root, INTERNAL_DIR)
  let entries: string[]
  try {
    entries = await fsp.readdir(internalDir)
  } catch {
    return 0
  }
  let cleaned = 0
  for (const name of entries) {
    if (!name.startsWith(MANIFEST_PREFIX) || !name.endsWith('.json')) continue
    const manifestPath = path.join(internalDir, name)
    let raw: string
    try {
      raw = await fsp.readFile(manifestPath, 'utf8')
    } catch {
      continue
    }
    const manifest = parseImportManifest(raw)
    if (!manifest) continue

    if (!manifest.completed) {
      const kept: string[] = []
      for (const target of manifest.ownedTargets) {
        const expected = manifest.digests?.[target]
        if (typeof expected !== 'string') {
          // 旧版清单没有指纹：分不清"我写的"和"用户改过的"，一律不删
          kept.push(target)
          continue
        }
        let current: string
        try {
          current = digestOf(await fsp.readFile(target, 'utf8'))
        } catch {
          continue // 本来就不在（崩在 promote 之前）：没什么可删
        }
        if (current !== expected) {
          kept.push(target)
          continue
        }
        await fsp.rm(target, { force: true }).catch(() => undefined)
      }
      if (kept.length > 0) {
        console.warn(
          `[import] 上次导入留下的 ${kept.length} 个文件内容与清单不符（可能被编辑过），已保留：${kept.slice(0, 5).join('、')}` +
            (kept.length > 5 ? ` 等 ${kept.length} 个` : ''),
        )
      }
    }

    if (manifest.stagingDir) {
      await fsp.rm(manifest.stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
    await fsp.rm(manifestPath, { force: true }).catch(() => undefined)
    cleaned++
  }
  return cleaned
}

/**
 * 只有用户刚刚在系统对话框里选过的文件才允许被读。
 * import:split-chapters 本来接受任意路径 → 任何能调 IPC 的页面代码都能
 * 以主进程权限读 `C:\Users\<user>\.ssh\id_rsa` 这类文件并把内容带回来。
 * 对话框结果天然就是用户授权，用它做一次性白名单即可，
 * 不需要额外的路径猜谜或目录闸门。
 */
let grantedPaths: string[] = []

export const importRoutes: HandlerTable = {
  'dialog:select-novel-files': async () => {
    const picked = await pickNovelFiles()
    if (!picked) {
      grantedPaths = []
      return null
    }
    grantedPaths = picked.map((p) => path.resolve(p))
    return picked
  },

  /**
   * 导入落盘（整批事务，可回滚 / 可恢复）。
   *
   * 流程：先收上次崩溃的烂账 → 拼落盘计划 → 查重 → 写清单记账 → 全部章节先进
   * 暂存目录 → 逐个 promote 到最终位置 → 补骨架 / 摘要 → 成功收尾删清单与暂存目录。
   * 任一步进程内失败：删掉本批已 promote 的文件、暂存目录与清单，不碰原有内容；
   * 进程被强杀 / 断电：清单留在 `.wuqiao/`，下次导入同书或打开本书时按清单收拾。
   */
  'import:write-novel': async ([projectPath, chapters]) => {
    const root = getCurrentProjectPath()
    if (!root) return { success: false, written: 0, error: '未打开项目' }
    if (!projectPath || path.resolve(projectPath) !== path.resolve(root)) {
      return { success: false, written: 0, error: '导入目标不是当前打开的书，已取消' }
    }
    if (!Array.isArray(chapters) || chapters.length === 0) {
      return { success: false, written: 0, error: '没有章节可写' }
    }

    // 先收上次崩溃留下的半成品批次，再开新一批
    await sweepStaleImportBatches(root)

    const plan = buildImportBatchPlan(root, chapters)
    const chaptersDir = path.join(root, '章节内容')
    const infoDir = path.join(root, '小说资料')
    const exists = async (p: string) => fsp.access(p).then(() => true).catch(() => false)

    const collisions: string[] = []
    for (const c of plan.chapters) {
      if (await exists(c.target)) collisions.push(c.fileName)
    }
    if (collisions.length > 0) {
      const detail = collisions.slice(0, 5).join('、')
      const more = collisions.length > 5 ? ` 等 ${collisions.length} 个` : ''
      return {
        success: false,
        written: 0,
        error: `目标目录里已经有同名章节（${detail}${more}），为避免覆盖已写内容，本次没有写入任何文件。`,
      }
    }

    // 骨架 / 摘要只在不存在时写；先记下本批真正会新建哪些，回滚清单才不误删原有资料
    const writeSkeleton: typeof plan.skeleton = []
    for (const s of plan.skeleton) {
      if (!(await exists(s.target))) writeSkeleton.push(s)
    }
    const writeSummary = !(await exists(plan.summaryPath))
    const ownedExtras = [
      ...writeSkeleton.map((s) => s.target),
      ...(writeSummary ? [plan.summaryPath] : []),
    ]

    const created: string[] = []
    /* 摘要占位文本只生成一次：写盘和"记指纹"必须是同一份字符串，
       否则清单里的指纹和实际文件对不上，崩溃恢复就会以为文件被改过。 */
    const summaryText = summaryContent(chapters)
    const createdAt = new Date().toISOString()
    /* 清单里每个目标写完之后的内容指纹：崩溃恢复靠它区分"本批写的"和"用户改过的" */
    const digests: Record<string, string> = {}
    for (const c of plan.chapters) digests[c.target] = digestOf(c.content)
    for (const s of writeSkeleton) digests[s.target] = digestOf(s.content)
    if (writeSummary) digests[plan.summaryPath] = digestOf(summaryText)
    const ownedTargets = rollbackTargets(plan, ownedExtras)
    try {
      await fsp.mkdir(chaptersDir, { recursive: true })
      await fsp.mkdir(infoDir, { recursive: true })
      await fsp.mkdir(plan.stagingDir, { recursive: true })

      // 记账先落盘：崩在 promote 之前，下次启动按这份清单收
      await writeFileAtomic(
        plan.manifestPath,
        JSON.stringify(
          { batchId: plan.batchId, createdAt, stagingDir: plan.stagingDir, ownedTargets, digests },
          null,
          2,
        ),
      )

      // ① 全部章节先写进暂存目录，最终目录这一刻还没有本批的新章
      for (const c of plan.chapters) {
        await writeFileAtomic(c.staging, c.content)
      }
      // ② 逐个 promote：暂存 → 最终位置
      for (const c of plan.chapters) {
        await fsp.rename(c.staging, c.target)
        created.push(c.target)
      }
      // ③ 骨架 / 摘要（仅原本不存在）
      for (const s of writeSkeleton) {
        await writeFileAtomic(s.target, s.content)
        created.push(s.target)
      }
      if (writeSummary) {
        await writeFileAtomic(plan.summaryPath, summaryText)
        created.push(plan.summaryPath)
      }

      /* 到这里本批已完整落盘。先把清单标成 completed，再删清单与暂存目录：
         中间被打断（进程被杀 / 断电）时，下次启动看到 completed 就只清暂存与清单，
         不会把一批完整正确的章节当烂账删掉。
         这一步写不进去就照常走 catch 全量回滚——宁可这一批没导，也不要"稿子在、账说没导完"。 */
      await writeFileAtomic(
        plan.manifestPath,
        JSON.stringify(
      { batchId: plan.batchId, createdAt, stagingDir: plan.stagingDir, ownedTargets, digests, completed: true },
          null,
          2,
        ),
      )

      // 成功收尾：清单与暂存目录都不留
      await fsp.rm(plan.manifestPath, { force: true }).catch(() => undefined)
      await fsp.rm(plan.stagingDir, { recursive: true, force: true }).catch(() => undefined)
      return { success: true, written: plan.chapters.length }
    } catch (e) {
      // 进程内失败：删掉本次已 promote 的文件、暂存目录、清单；只删本批自己建的
      await Promise.all(created.map((p) => fsp.rm(p, { force: true }).catch(() => undefined)))
      await fsp.rm(plan.stagingDir, { recursive: true, force: true }).catch(() => undefined)
      await fsp.rm(plan.manifestPath, { force: true }).catch(() => undefined)
      return { success: false, written: 0, error: `导入失败，已回滚本次写入：${e instanceof Error ? e.message : String(e)}` }
    }
  },

  'import:split-chapters': async ([filePaths]) => {
    try {
      if (!Array.isArray(filePaths) || filePaths.length === 0) {
        return splitFailure('没有选择文件')
      }
      const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase()
      const allowed = new Set(grantedPaths.map(norm))
      const denied = filePaths.filter((p) => typeof p !== 'string' || !allowed.has(norm(p)))
      if (denied.length > 0) {
        return splitFailure('只能读取刚刚在文件对话框里选中的文件')
      }
      // 白名单是一次性的：读完即失效，之后的调用必须重新选文件
      grantedPaths = []

      const collected: ParsedChapter[] = []

      if (filePaths.length === 1) {
        const filePath = filePaths[0]
        const content = decodeText(await fsp.readFile(filePath))
        const { found, chapters } = scanChapters(content)
        if (found) {
          collected.push(...chapters)
        } else {
          // 不 trim：单文件导入一直按原文落盘，改口径会让已导入章节的字数一起漂
          collected.push({
            ordinal: 1,
            title: path.basename(filePath, path.extname(filePath)),
            body: content,
            chars: content.length,
          })
        }
      } else {
        const sorted = [...filePaths].sort((a, b) => byName.compare(path.basename(a), path.basename(b)))
        for (const filePath of sorted) {
          const content = decodeText(await fsp.readFile(filePath)).trim()
          if (!content) continue

          const { found, chapters } = scanChapters(content)
          if (found) {
            collected.push(...chapters)
            continue
          }
          const name = path.basename(filePath, path.extname(filePath))
          const declared = parseChapterNumber(name.match(/\d+/)?.[0] ?? '')
          collected.push({
            ordinal: declared || collected.length + 1,
            title: name,
            body: content,
            chars: content.length,
          })
        }
      }

      const chapters = normalize(collected)
      return {
        success: true,
        chapters,
        totalWords: chapters.reduce((sum, chapter) => sum + chapter.chars, 0),
      }
    } catch (error) {
      return splitFailure(error instanceof Error ? error.message : String(error))
    }
  },
}
