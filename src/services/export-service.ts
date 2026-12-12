/**
 * 导出服务：把一本书导成合并稿、分章稿、纯文本或 EPUB。
 *
 * 内容来源只有磁盘上的三份 md 结构：章节在 `章节内容/`、角色在 `人物库.md`、
 * 设定在 `世界观.md` / `大纲.md` / `细纲.md`。数据库里没有第二份正文，
 * 因此导出永远是"读文件、拼文本、写文件"，不存在与库内状态同步的问题。
 *
 * 两条硬规则：
 *   ① **读失败必须报出来**。把读不到的章节静默跳过，用户会拿到一份少了几章
 *      却显示"导出完成"的稿子——比直接失败坏得多。
 *   ② **写失败必须报出来**。导出目标目录可能不在允许范围内（主进程的白名单只放行
 *      项目目录、应用主目录、临时目录与用户亲手选过的目录），
 *      于是"界面显示已导出、磁盘上什么都没有"。所以写盘统一收成一个函数，
 *      把所有失败收集起来，末尾一次性报出。
 *
 * 流程按四个阶段拆函数：校验当前项目 → 读源稿（章节/设定/可选板块）→ 建目标目录
 * → 逐格式产出并收集写盘失败。阶段之间只传数据，不把上一阶段的异常压扁成一句"导出失败"。
 */
import { pickChapterFiles } from '../shared/chapter-files'
import { sanitizeFileStem } from '../shared/file-name'
import { useProjectStore } from '../stores/project-store'
import { host } from './ipc-client'

export type ExportFormat = 'merged-md' | 'split-md' | 'txt' | 'epub'

/** 导出纳入哪些板块；章节正文永远在列，大纲与角色一览按勾选收进集合 */
export type ExportSection = 'outline' | 'characters' | 'chapters'

interface ExportOptions {
  /** 目标格式，对应导出按钮选中的那一项 */
  target: ExportFormat
  /** 写盘目录，由弹窗先选好再传进来 */
  dest: string
  /** 要带上的板块集合；章节正文固定在内，其余两项来自勾选 */
  sections: ExportSection[]
  /** 作者 / 笔名：只用在 EPUB 的 dc:creator 与封面署名；空则跳过 */
  author?: string
}

interface ExportedChapter {
  number: number
  /** 文件名（含 `.md`），与 `chapter-titles.json` 的 key 对应 */
  file: string
  /** 导出用章标签：`第N章 章名`；章名缺失时退回章号 + 正文首行 */
  title: string
  content: string
}

/** 项目里的可选设定文件；读不到与不存在要区分对待 */
interface ProjectMaterials {
  worldbuilding: string
  outline: string
  plan: string
  characterList: string
}

const FORMAT_LABELS: Record<ExportFormat, string> = {
  'merged-md': '合并 Markdown',
  'split-md': '分章 Markdown',
  txt: '纯文本 TXT',
  epub: 'EPUB 电子书',
}

/** 主进程返回的 fs 结果形状（失败时只有 error） */
type FsResult = { success?: boolean; content?: string; error?: string } | null

const slash = (target: string): string => target.replace(/\\/g, '/')

/** 板块集合里是否带了某一项；集合为空时按不带处理 */
function wantsSection(sections: readonly ExportSection[], section: ExportSection): boolean {
  return sections.includes(section)
}

// ── 纯函数：章名解析（不碰 fs / IPC，可直接单测） ──
//
// 章名口径（四格式一致）：
//   ① 权威来源是 `<书>/.wuqiao/chapter-titles.json`，按选中的文件名取作者在
//      界面起的章名（与主进程 `chapters:list` 的 `titles[file]` 同一口径）；
//   ② json 里缺这一条（坏文件、非对象、值为空、没有对应文件名）时，退回正文首行
//      标题——剥掉 `#` 标记与粗体包裹后的那一行；
//   ③ 正文也没有标题行时，只保留章号 `第N章`。
//
// 章号是身份（文件名、卷区间、工具都认它），章名只是给人看的标签，两者不互相覆盖。

/** 解析 chapter-titles.json：容忍坏 JSON / 非对象 / 数组，只收非空字符串值 */
export function parseChapterTitles(raw: string | undefined | null): Record<string, string> {
  if (typeof raw !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim()
    }
    return out
  } catch {
    return {}
  }
}

/** 取正文首行标题：跳过空行，剥掉 Markdown 标题标记与整行粗体；空串 = 正文无标题行 */
export function bodyHeadingOf(content: string): string {
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    return trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^\*\*(.+?)\*\*$/, '$1')
      .trim()
  }
  return ''
}

/** 标题行是否已经自带「第N章 …」章号前缀（`## 第3章 血月`、`第3章 血月` 都算） */
export function headingHasChapterNumber(text: string, n: number): boolean {
  const m = /^第\s*(\d+)\s*章/.exec(text.trim())
  if (!m) return false
  // 章号与本章号一致才算自带；对不上号的前缀不可信，仍由下方补章号
  return Number(m[1]) === n
}

/**
 * 拼导出用章标签。
 *   · json 章名在 → `第N章 名`（json 值本身不含章号前缀）；
 *   · 无 json 章名 → 正文首行已带章号就原样用，否则 `第N章 首行`；
 *   · 两者都没有 → `第N章`。
 */
export function resolveChapterLabel(n: number, jsonName: string, bodyHeading: string): string {
  const numberPrefix = `第${n}章`
  const name = jsonName.trim()
  if (name) return `${numberPrefix} ${name}`
  const head = bodyHeading.trim()
  if (!head) return numberPrefix
  if (headingHasChapterNumber(head, n)) return head
  return `${numberPrefix} ${head}`
}

/**
 * 读全部章节。
 *
 * 目录口径与章节列表、写章工具一致：有 `章节内容/` 就用它，没有但章节直接躺在书根
 * （早期结构）就用书根。文件名口径走 shared/chapter-files —— 同一章的多个变体
 * 只导出正式版，否则 `第3章.md` 与 `第3章_改造示范.md` 会在合并稿里出现两遍。
 */
async function readChapters(projectPath: string): Promise<ExportedChapter[]> {
  const base = slash(projectPath)
  const stdDir = `${base}/章节内容`
  const hasStd = await host.invoke('fs:check-exists', stdDir).catch(() => false)
  const dir = hasStd ? stdDir : base

  const listing = await host.invoke('fs:list-dir', dir)
  if (!Array.isArray(listing)) {
    // 读目录失败不能当空目录：那会导出一本空书并报成功
    throw new Error(`读取章节目录失败：${(listing as { error?: string } | null)?.error || dir}`)
  }
  const files = (listing as Array<{ name: string; isDir: boolean }>).filter((node) => !node.isDir)
  const picks = pickChapterFiles(files.map((node) => node.name))

  // 章名元数据：不存在 / 读失败都按空表处理，与主进程 readChapterTitles 容错口径一致
  const titles = await readChapterTitleMap(projectPath)

  const chapters: ExportedChapter[] = []
  for (const pick of picks) {
    const result = (await host.invoke('fs:read-file', `${dir}/${pick.file}`)) as FsResult
    if (!result || result.success === false || typeof result.content !== 'string') {
      throw new Error(`读取章节失败：${pick.file}（${result?.error || '未知原因'}）`)
    }
    const content = result.content.trim()
    const jsonName = titles[pick.file] ?? ''
    const bodyHeading = bodyHeadingOf(content)
    chapters.push({
      number: pick.n,
      file: pick.file,
      title: resolveChapterLabel(pick.n, jsonName, bodyHeading),
      // 空章节也保留：它是作者真实存在的文件，导出时凭空消失比空一节更可疑
      content,
    })
  }
  return chapters
}

/** 读 `.wuqiao/chapter-titles.json`；文件不存在或损坏都退回空表（章名是可选元数据） */
async function readChapterTitleMap(projectPath: string): Promise<Record<string, string>> {
  const base = slash(projectPath)
  const result = (await host
    .invoke('fs:read-file', `${base}/.wuqiao/chapter-titles.json`)
    .catch(() => null)) as FsResult
  if (!result || result.success === false || typeof result.content !== 'string') return {}
  return parseChapterTitles(result.content)
}

/**
 * 读项目设定。不存在算空——这些文件本来就是可选的；
 * 但**存在却读不出来**（权限、被占用）必须报错，否则导出会缺掉世界观与大纲，
 * 而用户以为书里没写。
 */
async function readMaterials(projectPath: string): Promise<ProjectMaterials> {
  const base = slash(projectPath)

  const read = async (file: string): Promise<string> => {
    const result = (await host.invoke('fs:read-file', `${base}/小说资料/${file}`)) as FsResult
    if (result && result.success !== false && typeof result.content === 'string') {
      return result.content.trim()
    }
    const reason = result?.error || ''
    if (/不存在|ENOENT|no such file/i.test(reason)) return ''
    throw new Error(`读取《${file}》失败：${reason || '未知原因'}`)
  }

  return {
    worldbuilding: await read('世界观.md'),
    outline: await read('大纲.md'),
    plan: await read('细纲.md'),
    characterList: await read('人物库.md'),
  }
}

/** 书名 + 世界观 + 故事大纲组成稿子的开头；两者都没有时不写这一段 */
function projectHeaderOf(name: string, materials: ProjectMaterials): string {
  const lines: string[] = []
  lines.push(`# ${name}`)
  if (materials.worldbuilding) lines.push('\n## 世界观\n\n' + materials.worldbuilding)
  if (materials.outline) lines.push('\n## 故事大纲\n\n' + materials.outline)
  return lines.join('\n')
}

/** 角色一览块（Markdown 包裹）；EPUB 另传原始人物库内容，由构建器自己去重标题 */
function chapterListOf(materials: ProjectMaterials): string {
  return materials.characterList ? `\n\n## 角色一览\n\n${materials.characterList}\n` : ''
}

/** 去掉常见 Markdown 标记，得到纯文本稿 */
function stripMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/\[(.+?)\]\(.+?\)/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/---+/g, '\n')
    .replace(/^\s*[-*+]\s/gm, '· ')
}

/** 章名/书名 → 可落盘文件名。非法字符与 Windows 保留设备名的判据在 shared/file-name。 */
function sanitizeFileName(name: string): string {
  return sanitizeFileStem(name, 'export')
}

type WriteText = (filePath: string, content: string) => Promise<void>

/** 拼装阶段拿到的全部输入：源稿已定，格式函数只负责决定怎么排、写到哪 */
interface ComposeContext {
  projectName: string
  genre: string
  subGenre: string
  dest: string
  safeName: string
  chapters: ExportedChapter[]
  materials: ProjectMaterials
  header: string
  /** 角色一览 Markdown 包裹块（MD / TXT 用） */
  chapterList: string
  /** 人物库原文（EPUB 用，不带包裹标题） */
  rawCharacterList: string
  /** 书封面 JPEG base64（`.wuqiao/cover.jpg`）；没有就是空串 */
  coverBase64: string
  sections: ExportSection[]
  author: string
  write: WriteText
  recordFailure: (detail: string) => void
}

/** 源稿包：读完章节与设定后，后续阶段不再碰磁盘上的原始文件 */
interface ExportSource {
  chapters: ExportedChapter[]
  materials: ProjectMaterials
  header: string
  chapterList: string
  rawCharacterList: string
  coverBase64: string
  safeName: string
}

// ── 各格式的拼装 ──
// 每种格式一个函数：格式之间的差异是"怎么拼"，写盘与失败收集统一在外面做。

async function composeMerged(ctx: ComposeContext): Promise<string> {
  let content = ctx.header + ctx.chapterList + '\n\n---\n\n'
  for (const chapter of ctx.chapters) {
    content += `## ${chapter.title}\n\n${chapter.content}\n\n---\n\n`
  }
  const outputPath = `${ctx.dest}/${ctx.safeName}.md`
  await ctx.write(outputPath, content)
  return outputPath
}

async function composeSplit(ctx: ComposeContext): Promise<string> {
  const splitDir = `${ctx.dest}/${ctx.safeName}`
  const mkdir = await host.invoke('fs:mkdir', splitDir)
  if (!mkdir?.success) ctx.recordFailure(`${splitDir}（${mkdir?.error || '目录创建失败'}）`)

  if (ctx.header || ctx.chapterList) {
    await ctx.write(`${splitDir}/_项目设定.md`, ctx.header + ctx.chapterList)
  }
  if (wantsSection(ctx.sections, 'outline') && ctx.materials.plan) {
    await ctx.write(`${splitDir}/_章节细纲.md`, `# 章节细纲\n\n${ctx.materials.plan}`)
  }
  const used = new Set<string>()
  for (const chapter of ctx.chapters) {
    /* 两章标题净化后可能同名（「小明?」「小明*」都变「小明」），逐章裸写会让
       后一章覆盖前一章，导出目录里直接少一章。重名补序号。 */
    const base = sanitizeFileName(chapter.title) || `chapter_${chapter.number}`
    let name = base
    let n = 2
    while (used.has(name.toLowerCase())) name = `${base} (${n++})`
    used.add(name.toLowerCase())
    await ctx.write(`${splitDir}/${name}.md`, chapter.content)
  }
  return splitDir
}

async function composeTxt(ctx: ComposeContext): Promise<string> {
  let content = `${ctx.projectName}\n${'='.repeat(Math.min(ctx.projectName.length * 2, 60))}\n\n`
  content += `总章数：${ctx.chapters.length}\n\n`
  if (wantsSection(ctx.sections, 'outline') && ctx.materials.outline) {
    content += `【故事大纲】\n${stripMarkdown(ctx.materials.outline)}\n\n`
  }
  if (ctx.chapterList) content += stripMarkdown(ctx.chapterList) + '\n\n'
  content += `${'─'.repeat(40)}\n\n`
  for (const chapter of ctx.chapters) {
    // 章标签已在解析阶段决定是否带章号：正文首行自带「第N章」时不会二次拼前缀
    content += `${chapter.title}\n${'─'.repeat(30)}\n\n${stripMarkdown(chapter.content)}\n\n`
  }
  const outputPath = `${ctx.dest}/${ctx.safeName}.txt`
  await ctx.write(outputPath, content)
  return outputPath
}

/** EPUB 交给主进程构建：它自己 zip 与写盘，失败时返回原因而不是抛 */
async function composeEpub(ctx: ComposeContext): Promise<{ path: string; error?: string }> {
  const outputPath = `${ctx.dest}/${ctx.safeName}.epub`
  const result = await host.invoke('export:epub-save', {
    outputPath,
    title: ctx.projectName,
    genre: ctx.genre,
    subGenre: ctx.subGenre,
    author: ctx.author,
    chapters: ctx.chapters.map((chapter) => ({
      number: chapter.number,
      title: chapter.title,
      content: chapter.content,
    })),
    characterList: ctx.rawCharacterList,
    ...(ctx.coverBase64 ? { coverBase64: ctx.coverBase64 } : {}),
  })
  if (!result.success) return { path: outputPath, error: result.error || 'EPUB 构建失败' }
  return { path: outputPath }
}

/** 读书封面（`.wuqiao/cover.jpg`）→ base64；没有 / 读失败都返回空串（封面是可选件） */
async function readCoverBase64(projectPath: string): Promise<string> {
  const file = `${slash(projectPath)}/.wuqiao/cover.jpg`
  const result = (await host.invoke('fs:read-file-base64', file).catch(() => null)) as FsResult
  if (!result || result.success === false || typeof result.content !== 'string') return ''
  return result.content.trim()
}

/**
 * 阶段一：读源稿。章节为空是早退错误；设定文件读不出来在这里就抛，
 * 不把缺材料的稿子拼到写盘阶段才发现。
 *
 * 板块勾选口径（四格式同一来源）：
 *   · `outline` 控制世界观 / 故事大纲 / 细纲；
 *   · `characters` 控制人物库（角色一览）；
 *   · 章节正文永远在列，四种格式都按同一份章序（pickChapterFiles 章号升序）。
 */
async function loadSource(
  projectPath: string,
  projectName: string,
  sections: readonly ExportSection[],
): Promise<ExportSource> {
  const chapters = await readChapters(projectPath)
  if (chapters.length === 0) {
    throw new Error('无可导出的章节（章节内容/ 为空）')
  }
  console.info(`[export] 共 ${chapters.length} 个章节（从 章节内容/ 读取）`)

  const materials = await readMaterials(projectPath)
  const withOutline = wantsSection(sections, 'outline')
  const withCharacters = wantsSection(sections, 'characters')

  const chapterList = withCharacters && materials.characterList ? chapterListOf(materials) : ''
  const rawCharacterList = withCharacters ? materials.characterList : ''
  const header = withOutline && (materials.worldbuilding || materials.outline)
    ? projectHeaderOf(projectName, materials)
    : ''

  return {
    chapters,
    materials,
    header,
    chapterList,
    rawCharacterList,
    coverBase64: await readCoverBase64(projectPath),
    safeName: sanitizeFileName(projectName),
  }
}

/** 阶段二：确保写盘目录存在；目录创建失败由后续写盘阶段统一记进失败清单 */
async function ensureDestination(dest: string): Promise<void> {
  await host.invoke('fs:mkdir', dest)
}

/** 阶段三：按目标格式产出，返回主产物路径；写盘失败只记账不中断其余文件 */
async function renderByFormat(ctx: ComposeContext, target: ExportFormat): Promise<string> {
  switch (target) {
    case 'merged-md':
      return composeMerged(ctx)
    case 'split-md':
      return composeSplit(ctx)
    case 'txt':
      return composeTxt(ctx)
    case 'epub': {
      const epub = await composeEpub(ctx)
      if (epub.error) throw new Error(epub.error)
      return epub.path
    }
  }
}

function failureReport(failures: string[]): string {
  const detail = failures.slice(0, 5).join('\n')
  const more = failures.length > 5 ? `\n…另有 ${failures.length - 5} 个` : ''
  return (
    `导出未完成：${failures.length} 个文件没写成。` +
    `\n（常见原因：目标目录不在允许范围内 —— 只能存进项目目录、无巧主目录或临时目录）` +
    `\n${detail}${more}`
  )
}

/** 导出全书 */
export async function exportNovel(
  options: ExportOptions,
): Promise<{ success: boolean; path?: string; error?: string }> {
  const project = useProjectStore.getState().currentProject
  if (!project) return { success: false, error: '未打开项目' }

  const label = FORMAT_LABELS[options.target]
  console.info(`[export] 开始导出（${label}）...`)

  try {
    const source = await loadSource(project.path, project.name, options.sections)
    await ensureDestination(options.dest)

    // 写盘失败只记录不抛：一次导出里可能有几十个文件，用户需要看到的是"哪些没写成"
    const failures: string[] = []
    const write: WriteText = async (filePath, content) => {
      const result = await host.invoke('fs:write-file', filePath, content)
      if (!result?.success) failures.push(`${filePath}（${result?.error || '未知原因'}）`)
    }

    const novelConfig = project.novelConfig ?? {}
    const ctx: ComposeContext = {
      projectName: project.name,
      genre: novelConfig.genre || '小说',
      subGenre: novelConfig.subGenre || '',
      dest: options.dest,
      safeName: source.safeName,
      chapters: source.chapters,
      materials: source.materials,
      header: source.header,
      chapterList: source.chapterList,
      rawCharacterList: source.rawCharacterList,
      coverBase64: source.coverBase64,
      sections: options.sections,
      author: (options.author || '').trim(),
      write,
      recordFailure: (detail) => failures.push(detail),
    }

    const outputPath = await renderByFormat(ctx, options.target)

    // 有失败就不报成功：给一句实话，而不是一个磁盘上不存在的路径
    if (failures.length > 0) {
      const message = failureReport(failures)
      console.error('[export]', message)
      return { success: false, error: message }
    }

    console.info(`[export] 导出完成: ${outputPath}`)
    return { success: true, path: outputPath }
  } catch (error) {
    console.error('[export] 导出失败:', error)
    return { success: false, error: String(error) }
  }
}
