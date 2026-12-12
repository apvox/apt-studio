/* 书稿控制器：章节清单 / 新建章节 / 新建卷 / 回收站。
 *
 * 为什么放在主进程，而不是渲染侧拼几个 fs 调用：
 *   ① 字数、卷归属、体检结果三样必须**同一次读盘**算出来。
 *      渲染侧现在靠 `fs:list-dir` + 每章一次 `fs:read-file`（ProjectNav 里那段），
 *      100 章就是 101 次 IPC + 101 次读盘，文件一改还要全部重来一遍。
 *   ② 「卷」的判据必须和助手工具**同一套**。`novel-core.js` 的 `volumeOf()`
 *      认的是 `卷纲.md` 里 `## 第一卷《名字》（第1-30章）` 这种标题 + 章号区间；
 *      界面自己另写一套正则，迟早出现"左侧分卷和 AI 认为的卷不一样"。
 *      这里把判据抄在同一处，并在下方注释里写明出处，改一处两边一起改。
 *   ③ 新建章节/新建卷是**写盘**动作，需要「这确实是一本书」的校验。
 *      渲染进程没有书库根目录的概念，判据只能落在主进程。
 *
 * 不做的事：
 *   · 不改章节正文（正文归编辑器 / 助手工具）。
 *   · 不删章节（`file:delete` 已经在 books-controller 里，带 isInsideDir 校验）。
 *   · 不推导剧情、不替作家补卷纲正文——新建卷只写一行标题，内容作家自己填。
 */
import { ipcMain } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { getBooksRoot, isInsideDir, writeTextFile, readJsonFile, GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG } from '../utils/config-utils'
import { mapLimit } from '../utils/async-pool'
import { statAndCountChapters, forgetChapterWords, readChapterWords } from '../utils/chapter-words'
import { writeFileAtomic } from '../utils/atomic-write'
import { listChapterFileNames, listChapterPicks } from '../utils/chapter-paths'
import { retractChapterLedger, moveChapterToTrashFile, listChapterTrashFiles, restoreChapterTrashFile, removeChapterTrashFile, emptyChapterTrashDir, pruneChapterTrashDir } from '../utils/chapter-ledger'
import { computeTodayWords } from '../utils/daily-words'
import { chineseNum, firstVolumeGap, parseVolumeHeadings, renumberVolumeHeadings, type ParsedVolume } from '../utils/volume-ranges'
import { chapterVariants } from '../../src/shared/chapter-files'
import type { GlobalConfig } from '../../src/shared/ipc-channels'
import { removeChapterDocument } from '../services/knowledge-base'

/** 每章体检摘要（来自 章节内容/.lint-第N章.json，写章工具落的） */
interface LintSummary {
  pass: boolean
  date: string
  warnings: number
}

interface ChapterInfo {
  n: number
  file: string
  /** 磁盘绝对路径（正斜杠）——旧书章节在书根，渲染层不能按 章节内容/ 硬拼 */
  path: string
  /** 章名（作家自己起的）；没起就是空串，界面只显示「第 N 章」 */
  title: string
  words: number
  mtimeMs: number
  /** 卷下标（对应 volumes 数组）；null = 没落在任何卷的章号区间里 */
  volume: number | null
  lint: LintSummary | null
  /** 读文件失败的原因；缺省 = 读成功（或本来就是空章），不要把错误当 0 字 */
  readError?: string
}

interface VolumeInfo {
  index: number
  /** 原样标题：「第一卷」 */
  title: string
  /** 《》里的名字；没写就是空串 */
  name: string
  from: number | null
  to: number | null
  chapters: number
  words: number
  /** 这一卷范围内有章节读失败：合计字数不完整，界面不能把偏小的数当成确定值 */
  wordsIncomplete?: boolean
}

/** 字数口径：去掉所有空白后的字符数——和 `books:stats`、工具那边一致（实现见 utils/chapter-words） */

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/**
 * 「这确实是一本书吗」——新建章节/新建卷之前过这一道。
 *
 * 为什么不用 `isInsideDir(projectPath, getBooksRoot())`：
 *   书可以被 `dialog:select-folder` 打开在书库之外的任意目录（用户的移动硬盘、
 *   同步盘），那种书照样能写。判据只能看目录里有什么：
 *   有 `章节内容/` 或 `小说资料/`，或者根目录直接躺着 `第N章.md`（早期结构）。
 *   这条判据抄自 project-controller 的 `project:open`，别放宽成"是个目录就行"——
 *   那样一个误传的路径就能在用户桌面建文件。
 */
function assertBookDir(projectPath: string): string | null {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return '没有书的路径'
  const dir = path.resolve(projectPath)
  try {
    if (!fs.statSync(dir).isDirectory()) return '路径不是目录'
  } catch {
    return '目录不存在'
  }
  const hasStructure =
    fs.existsSync(path.join(dir, '章节内容')) || fs.existsSync(path.join(dir, '小说资料'))
  if (hasStructure) return null
  try {
    const legacy = fs.readdirSync(dir).some((f) => /^(新书)?第\d+章.*\.md$/.test(f))
    if (legacy) return null
  } catch { /* 读不了就当不是书 */ }
  return '这个目录不像一本书（缺 章节内容/ 或 小说资料/）'
}

/** 章号区间里有没有这一章 */
function volumeIndexOf(volumes: ParsedVolume[], n: number): number | null {
  for (let i = 0; i < volumes.length; i++) {
    const v = volumes[i]
    if (v.from === null || v.to === null) continue
    if (n >= v.from && n <= v.to) return i
  }
  return null
}

/**
 * 章名存在哪：`<书>/.wuqiao/chapter-titles.json`，形如 `{ "第3章.md": "血月" }`。
 *
 * 为什么不写进文件名（`第3章 血月.md`）：助手的 24 个 engine-tools 认的是
 * `^第N章\.md$`（novel-core 的 pickChapterFile、chapters:list、lint 都按这个正则）。
 * 改文件名等于让 AI 从此读不到这一章——为了一个显示用的名字，把写作链路弄断不值。
 * 为什么不写进正文首行：正文会被 trim、被字数统计、被整章重写覆盖，标题会跟着丢。
 * 所以名字是**书的元数据**，和封面（`.wuqiao/cover.jpg`）放在同一个地方，跟着书走。
 */
function chapterTitlesPath(dir: string): string {
  return path.join(dir, '.wuqiao', 'chapter-titles.json')
}

function readChapterTitles(dir: string): Record<string, string> {
  try {
    const raw = JSON.parse(readText(chapterTitlesPath(dir)))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim()
    }
    return out
  } catch {
    return {}
  }
}

function writeChapterTitles(dir: string, titles: Record<string, string>): void {
  writeTextFile(chapterTitlesPath(dir), JSON.stringify(titles, null, 2))
}

/**
 * 章节回收站保留天数（全局设置，跨书一致）。
 * 0 = 永不自动清（默认）。非法值也回到 0：宁可多占一点磁盘，也不替作者删稿。
 */
function chapterTrashRetentionDays(): number {
  const cfg = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  const raw = Number(cfg.chapterTrashRetentionDays ?? 0)
  if (!Number.isFinite(raw) || raw < 0) return 0
  return Math.min(3650, Math.floor(raw))
}

export function registerManuscriptController(): void {
  /**
   * 章节清单：一次读盘，把「树」需要的全部数字带回来。
   *
   * 返回的 words 是**去空白字符数**；empty = 文件里只有空白（树里显示「待写」）。
   * 体检明细不再从界面上读；判据仍只在写章工具内部使用。
   */
  ipcMain.handle('chapters:list', async (_e, projectPath: string) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { ok: false, error: bad, chapters: [], volumes: [], totalWords: 0, todayWords: 0 }
    const dir = path.resolve(projectPath)
    const volumes = parseVolumeHeadings(readText(path.join(dir, '小说资料', '卷纲.md')))

    const titles = readChapterTitles(dir)

    /* 目录与文件判据统一走 shared/chapter-files（主进程包装在 utils/chapter-paths）：
       旧书可能把章节直接放在书根，也可能有 `新书第N章.md` / `第3章_另一版.md`。
       原来这里只读 `章节内容/第N章.md`，旧书打开是空目录——用户以为稿子丢了。 */
    const { baseDir, picks } = listChapterPicks(dir)
    const names = picks.map((p) => p.file)

    /* 一次 stat+按需读（字数走共享缓存），不再「每章 readFileSync」。
     * 这条通道挂在每次保存后的刷新上：600 章同步读会把主进程卡住 100ms 以上，
     * 表现为打字时偶发一顿。缓存命中时这里只剩 600 次 stat。 */
    const stats = await statAndCountChapters(baseDir, names)

    /* 体检结果：一次列出、并发解析。原来每个章节都 readFileSync 一次 JSON，
     * 600 章就是 600 次同步读 + 600 次 JSON.parse。 */
    const lints = new Map<number, LintSummary>()
    try {
      const lintNames = fs.readdirSync(baseDir).filter((f) => /^\.lint-第\d+章\.json$/.test(f))
      await mapLimit(lintNames, 12, async (name) => {
        const n = Number(name.match(/\d+/)?.[0] ?? 0)
        if (!n) return
        try {
          const raw = JSON.parse(await fsp.readFile(path.join(baseDir, name), 'utf8'))
          if (raw && typeof raw === 'object') {
            lints.set(n, {
              pass: raw.pass !== false,
              date: String(raw.date ?? ''),
              warnings: Array.isArray(raw.warnings) ? raw.warnings.length : 0,
            })
          }
        } catch { /* 没体检过 / 文件坏了：都当没体检 */ }
      })
    } catch { /* 目录读不了：没有体检结果 */ }

    const chapters: ChapterInfo[] = []
    let totalWords = 0
    let wordsIncomplete = false
    // 卷纲里没写区间、但章节文件已经存在时，仍然要把章列出来（不然作家看不见自己的稿子）
    for (const st of stats) {
      const n = Number(st.name.match(/\d+/)?.[0] ?? 0)
      if (!n) continue
      totalWords += st.words
      if (st.readError) wordsIncomplete = true
      chapters.push({
        n,
        file: st.name,
        path: path.join(baseDir, st.name).replace(/\\/g, '/'),
        title: titles[st.name] ?? '',
        words: st.words,
        mtimeMs: st.mtimeMs,
        volume: volumeIndexOf(volumes, n),
        lint: lints.get(n) ?? null,
        readError: st.readError,
      })
    }
    chapters.sort((a, b) => a.n - b.n)

    const todayWords = computeTodayWords(dir, totalWords)
    const volumeInfos: VolumeInfo[] = volumes.map((v, index) => {
      const inRange = chapters.filter((c) => c.volume === index)
      return {
        index,
        title: v.title,
        name: v.name,
        from: v.from,
        to: v.to,
        chapters: inRange.length,
        words: inRange.reduce((n, c) => n + c.words, 0),
        wordsIncomplete: inRange.some((c) => c.readError) || undefined,
      }
    })

    return { ok: true, chapters, volumes: volumeInfos, totalWords, todayWords, wordsIncomplete: wordsIncomplete || undefined }
  })

  /**
   * 新建章节：补最前面的空号（1、2、4 存在 → 建第 3 章），不在最大号后追加。
   *
   * 按章数 + 1 会撞已有章（1-4、6-10 时章数是 9，算出第 10 章）；按最大号 + 1
   * 会让删章后的空号永远补不回来。这里按实际存在的文件名找最小空号。
   * 复用空号时清掉该号的残留元数据：`.lint-第N章.json` 与章名条目，
   * 否则新章会继承旧章的章名与体检结果。内容写空串，章标题不算文件内容。
   */
  ipcMain.handle('chapter:create', async (_e, projectPath: string, count = 1) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const dir = path.resolve(projectPath)
    const want = Math.max(1, Math.min(50, Number(count) || 1))
    try {
      const { baseDir, picks } = listChapterPicks(dir)
      fs.mkdirSync(baseDir, { recursive: true })
      // 同一个章号可能有多个变体文件名；占号必须按章号算，否则会再建一个同号新章。
      const taken = new Set<number>(picks.map((p) => p.n))
      const titles = readChapterTitles(dir)
      let titlesChanged = false
      const created: number[] = []
      let next = 1
      while (created.length < want) {
        while (taken.has(next)) next++
        const file = `第${next}章.md`
        /* 新章不许继承旧章的名字/体检：这一号之前被删过就先把残留清掉 */
        const existing = chapterVariants(listChapterFileNames(baseDir), next)
        for (const variant of existing) {
          if (titles[variant]) {
            delete titles[variant]
            titlesChanged = true
          }
          /* 复用章号：旧变体文件的字数缓存一并作废，免得新空章顶着旧字数显示。
             按单章键位清，不整本书清（其它章的缓存这次刷新还用得上）。 */
          forgetChapterWords(baseDir, variant)
        }
        try { fs.rmSync(path.join(baseDir, `.lint-第${next}章.json`), { force: true }) } catch { /* 没有就算了 */ }
        /* 空章走原子写：同目录临时文件 + rename，进程中途被杀目标文件仍是旧的、
           不留半截文件；不再用 writeFileSync 直写（口径见 utils/atomic-write）。 */
        await writeFileAtomic(path.join(baseDir, file), '')
        /* 新文件自身的同名键位也清一次：本进程内可能还留着上一轮同路径的缓存 */
        forgetChapterWords(baseDir, file)
        created.push(next)
        taken.add(next)
        next++
      }
      if (titlesChanged) writeChapterTitles(dir, titles)
      const file = `第${created[0]}章.md`
      return { success: true, chapter: created[0], file, created, path: path.join(baseDir, file).replace(/\\/g, '/') }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 删章节：文件 + 这一号的章名 + 这一号的体检结果，一起删。
   *
   * 以前走的是通用的 `file:delete`（只删文件），于是书的元数据里留着一个孤儿章名：
   * 章号又被下一次"新建章节"复用，新章就顶着旧章的名字出现——作者看到的就是
   * 「删了第一章，标题还叫 11，内容倒是空的」。
   * 章号是身份，删掉一章 = 这个身份的**全部**东西都要走，不能只删正文。
   */
  ipcMain.handle('chapter:delete', async (_e, projectPath: string, n: number) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const dir = path.resolve(projectPath)
    const num = Number(n)
    if (!Number.isInteger(num) || num < 1) return { success: false, error: '章号不对' }
    const { baseDir } = listChapterPicks(dir)
    const variants = chapterVariants(listChapterFileNames(baseDir), num)
    if (variants.length === 0) return { success: false, error: `没有第 ${num} 章` }
    try {
      /* 同一章可能有 `第3章.md` + `第3章_另一版.md`；只删一个，另一个会立刻顶上来，
         用户看到的就是"删不掉"。所以这一号的**全部变体**一起走。
         走回收站而不是 rmSync：助手删章一直是移到 `.wuqiao-trash/chapters/`（可恢复），
         以前界面删章却是直接销毁——同一个动作两种命运，用户点错一次就永久没了。
         移动失败直接返回错误，文件还在原处，不能假装删掉了。 */
      const trashed: string[] = []
      const titles = readChapterTitles(dir)
      for (const file of variants) {
        const target = path.join(baseDir, file)
        if (!isInsideDir(target, baseDir)) return { success: false, error: '路径不合法' }
        /* 章名随文件一起进回收站：删章会清掉 chapter-titles.json 里这一条，
           不在回收站索引里留一份，恢复回来的章就只剩「第 N 章」没有名字。 */
        const moved = moveChapterToTrashFile(dir, file, titles[file] || '')
        if (moved.trashRel) trashed.push(moved.trashRel)
        /* 作废这一章各变体的字数缓存：按单章键位清，不整本书清（其它章的缓存还用得上）。
           不在这里整书 forget：剩下章节的 mtime/size 没变，整书清掉等于下次刷新全量重读。 */
        forgetChapterWords(baseDir, file)
      }
      let titlesChanged = false
      for (const file of variants) {
        if (titles[file]) {
          delete titles[file]
          titlesChanged = true
        }
      }
      if (titlesChanged) writeChapterTitles(dir, titles)
      try { fs.rmSync(path.join(baseDir, `.lint-第${num}章.json`), { force: true }) } catch { /* 没体检过 */ }
      /* 知识库里的块/文档也一起删：否则下一章写前注入还会把已删剧情当"前文"。
       * 库清理失败不回滚正文删除（文件已经没了，留着块只会更错），只记日志。 */
      for (const file of variants) {
        try {
          await removeChapterDocument(file, projectPath)
        } catch (e) {
          console.warn(`[manuscript] 清理第 ${num} 章知识库残留失败：`, e)
        }
      }
      /* 正文删了，账也得销：摘要里这一节、时间线里属于这一章的条目、世界观里这一节。
       * 不销的话下一章写前注入还会把已删剧情当"前文"，作者删了一章反而越删越乱。
       * 判据复用工具层那一份（utils/chapter-ledger → novel-core），这里不另写一套。 */
      const ledger = retractChapterLedger(dir, num)
      return {
        success: true,
        deleted: variants,
        trashed,
        ledger: { entries: ledger.entries, world: ledger.world },
        /* 账没销干净不能当成功静默掉：正文确实没了，但下一章仍会读到这一章的前情。
           既不报失败（文件真的删了），也不装作没事——挂在 warning 上由界面提示。 */
        ...(ledger.error
          ? {
              warning:
                `正文已删除，但账没销干净（${ledger.error}）。` +
                `下一章仍可能把这一章当作前文，建议手动核对「小说资料/章节摘要.md」与「小说资料/时间线.jsonl」。`,
            }
          : {}),
      }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 改章名：只动 `.wuqiao/chapter-titles.json`，不碰文件名、不碰正文。
   *
   * 传空串 = 清掉这个名字，树里回到只显示「第 N 章」。
   * 章号是身份（文件、卷区间、工具、体检都认它），名字只是给人看的标签——
   * 所以改名不需要"重命名章节"这种会牵动书稿结构的动作。
   *
   * 这里**不**作废字数缓存：缓存按文件名做键（见 utils/chapter-words），
   *   改名只改元数据标签、文件名没变，缓存里的字数仍然有效。整书 forget 一遍
   *   既没有失效对象，又会让下次刷新把全书重读一遍——属于"全都接一遍"的过度接线。
   */
  ipcMain.handle('chapter:rename', async (_e, projectPath: string, n: number, title: string) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const dir = path.resolve(projectPath)
    const num = Number(n)
    if (!Number.isInteger(num) || num < 1) return { success: false, error: '章号不对' }
    const clean = String(title ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 40)
    const { picks } = listChapterPicks(dir)
    const pick = picks.find((p) => p.n === num)
    if (!pick) return { success: false, error: `没有第 ${num} 章` }
    try {
      const titles = readChapterTitles(dir)
      /* 章名跟着**实际选中的那个文件**走：旧书可能叫 `新书第3章.md`，
         写死 `第3章.md` 会把名字挂到一个不存在的文件上。 */
      if (clean) titles[pick.file] = clean
      else delete titles[pick.file]
      writeChapterTitles(dir, titles)
      return { success: true, title: clean }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 章节回收站：列出现有项。
   *
   * 顺手按「保留 N 天」清一次，而不是挂后台定时器：
   *   回收站是用户主动点开才看的低频面板，打开时清理既有明确的触发点、又是用户
   *   能立刻看到结果的动作；定时器只会在一本书都没打开时白扫磁盘。
   *   保留天数 0 = 不自动清，这里的清理是空操作。
   */
  ipcMain.handle('chapter:trash-list', async (_e, projectPath: string) => {
    const retentionDays = chapterTrashRetentionDays()
    const bad = assertBookDir(projectPath)
    if (bad) return { ok: false, items: [], retentionDays, error: bad }
    try {
      const dir = path.resolve(projectPath)
      pruneChapterTrashDir(dir, retentionDays)
      return { ok: true, items: listChapterTrashFiles(dir), retentionDays }
    } catch (e: unknown) {
      return { ok: false, items: [], retentionDays, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 恢复一章：文件回 `章节内容/`，章名一起回填。
   *
   * 原章号空闲时原名恢复；原章号已被新内容占用时，旧稿排到末尾新开一章
   * （返回值带 renumbered），不覆盖、也不把旧稿藏成一个看不见的变体。
   */
  ipcMain.handle('chapter:trash-restore', async (_e, projectPath: string, trashName: string) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const dir = path.resolve(projectPath)
    try {
      const restored = restoreChapterTrashFile(dir, trashName)
      if (!restored.ok || !restored.restoredAs) {
        return { success: false, error: restored.error || '恢复失败' }
      }
      /* 章名回填只补空位：恢复出来的文件名若已经有名字（极少见），以现有为准。 */
      if (restored.title) {
        const titles = readChapterTitles(dir)
        if (!titles[restored.restoredAs]) {
          titles[restored.restoredAs] = restored.title
          writeChapterTitles(dir, titles)
        }
      }
      return {
        success: true,
        restoredAs: restored.restoredAs,
        renamed: Boolean(restored.renamed),
        renumbered: Boolean(restored.renumbered),
        title: restored.title || '',
      }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /** 从回收站永久删除一项。不可恢复，界面必须二次确认 */
  ipcMain.handle('chapter:trash-delete', async (_e, projectPath: string, trashName: string) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    try {
      const removed = removeChapterTrashFile(path.resolve(projectPath), trashName)
      return removed.ok ? { success: true } : { success: false, error: removed.error || '删除失败' }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 清空回收站。retentionDays > 0 时只清早于 N 天前的（面板上的「清理旧项」），
   * 不传 / 0 = 全清（用户点「清空」）。返回项数，界面如实显示删了几项、留了几项。
   */
  ipcMain.handle('chapter:trash-empty', async (_e, projectPath: string, retentionDays?: number) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const days = Number(retentionDays)
    const safeDays = Number.isFinite(days) && days > 0 ? Math.min(3650, Math.floor(days)) : 0
    try {
      const result = emptyChapterTrashDir(path.resolve(projectPath), safeDays)
      return { success: true, removed: result.removed, kept: result.kept }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 新建卷：往 `小说资料/卷纲.md` **追加**一行卷标题。
   *
   * 只写标题，不写模板正文。卷纲是作家自己写的规划文档，
   *   塞「- 目标：」「- 卷末高潮：第 N 章」这种骨架等于替他做决定，
   *   而且空壳会被工具当成"已经有卷纲"直接读。
   * 格式必须和 `novel-core.js` 的 `volumeOf()` 对齐：
   *   `## 第二卷《长夜》（第31-60章）`。区间是**闭区间**、必须写全，
   *   因为工具靠它判"第 N 章属于哪一卷"，写「第31章起」它认不出来。
   * 卷号接着文件里已有的最大卷号 + 1 走，不按标题个数——
   *   删过一卷之后按个数会撞号。
   */
  ipcMain.handle('volume:create', async (_e, projectPath: string, input: { name?: string; from?: number; to?: number }) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const dir = path.resolve(projectPath)
    const infoDir = path.join(dir, '小说资料')
    const file = path.join(infoDir, '卷纲.md')
    const name = String(input?.name ?? '').trim().replace(/[《》\n\r]/g, '')
    const existingText = readText(file)
    const volumes = parseVolumeHeadings(existingText)
    /* 默认区间先补**最靠前的缺口**，不是永远接最后一卷后面。
       作者报过：1-10 第一卷、11-20 第二卷，删掉第一卷后 1-10 章挂在「未分卷」，
       新建卷却默认从 21 起；对话框还提示"建议 1-10"——提示得出缺口，
       默认值就更该直接填进去。firstVolumeGap 返回 1-10、11-20、31-60 这类
       接不上的一段；一卷都没规划时从第 1 章起。 */
    const gap = firstVolumeGap(volumes)
    const from = Math.max(1, Math.floor(Number(input?.from) || gap.from))
    const to = Math.max(from, Math.floor(Number(input?.to) || gap.to))
    /* 和 volume:update 同一条规矩：区间不许和已有卷重叠。
       重叠不会报错，只会让后面那卷永远吃不到章（volumeOf 取第一个命中的卷），
       等于悄悄丢了一卷的范围。 */
    for (const o of volumes) {
      if (o.from === null || o.to === null) continue
      if (from <= o.to && to >= o.from) {
        return { success: false, error: `第 ${from}-${to} 章和「${o.title}」的第 ${o.from}-${o.to} 章重叠了，同一章只能属于一卷` }
      }
    }
    /* 插在哪：按章号区间排，不是一律追加到末尾。
       1-10 这一卷区间在最前面，就该插在第一卷标题之前、编号为第一卷；
       后面原本的卷号整体顺延（renumber 只改「第X卷」那一个词）。
       区间比所有卷都靠后 → 照旧追加到末尾。 */
    const insertPos = volumes.findIndex((v) => v.from !== null && v.from > from)
    const pos = insertPos >= 0 ? insertPos : volumes.length
    const heading = `## 第${chineseNum(pos + 1)}卷${name ? `《${name}》` : ''}（第${from}-${to}章）`

    /* 保留原文一字不动：插到中间时只在那一行前让出空行，追加时只在结尾补。
       插完统一按行序重编卷号，标题下的规划正文、空行、注释都不动。 */
    let nextText: string
    if (pos < volumes.length) {
      const at = volumes[pos].start
      const before = existingText.slice(0, at).replace(/\s+$/, '')
      const after = existingText.slice(at)
      nextText = `${before ? `${before}\n\n` : ''}${heading}\n\n${after}`
    } else {
      const body = existingText.replace(/\s+$/, '')
      nextText = body ? `${body}\n\n${heading}\n` : `${heading}\n`
    }
    nextText = renumberVolumeHeadings(nextText)
    try {
      fs.mkdirSync(infoDir, { recursive: true })
      writeTextFile(file, nextText)
      return { success: true, heading, index: pos + 1, from, to, path: file.replace(/\\/g, '/') }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 改一卷：**只重写那一行标题**，一卷下面的正文（作家写的规划）一个字不动。
   *
   * 为什么是"改标题行"而不是"改完再整篇重排"：
   *   卷纲是作者自己的文档，行距、空行、手写的注释都在里面。重排一次就等于
   *   替他改了格式——而且没法撤销。
   *
   * 区间撞车要拦：`volumeOf()` 是按卷纲顺序找"第一个包含这一章的卷"，
   *   两卷区间重叠时，第 N 章会被算进前面那卷，后面那卷永远吃不到这些章。
   *   那种错不会报错、只会"某一卷忽然没有章"，所以在这里直接拒绝并说清撞了谁。
   */
  ipcMain.handle(
    'volume:update',
    async (_e, projectPath: string, index: number, input: { name?: string; from?: number | null; to?: number | null }) => {
      const bad = assertBookDir(projectPath)
      if (bad) return { success: false, error: bad }
      const file = path.join(path.resolve(projectPath), '小说资料', '卷纲.md')
      const text = readText(file)
      if (!text) return { success: false, error: '还没有 小说资料/卷纲.md，先新建一卷' }
      const volumes = parseVolumeHeadings(text)
      const v = volumes[Number(index)]
      if (!v) return { success: false, error: '卷纲里找不到这一卷（可能刚被别处改过，刷新一下）' }

      /* 卷名三态：不传 = 保留当前值；传空串 = 显式去掉《》；传字 = 换成它 */
      const name = input?.name === undefined
        ? v.name
        : String(input.name).trim().replace(/[《》\n\r]/g, '')
      /* 区间三态（调用方只看名字/只看区间都得能活）：
           undefined,undefined → 保持当前区间（只改名）
           null     ,null      → 显式清掉区间（这一卷改成"没有区间"）
           数字     ,数字      → 换成新区间
         注意 undefined 不能当成"清空"：只改个卷名就会把（第31-60章）整段删掉——
         卷下的章会当场落到「未分卷」，这是数据丢失级别的问题。 */
      const rangeGiven = input?.from !== undefined || input?.to !== undefined
      const hasRange = rangeGiven && input?.from !== null && input?.from !== undefined && input?.to !== null && input?.to !== undefined
      let from: number | null = null
      let to: number | null = null
      if (!rangeGiven) {
        from = v.from
        to = v.to
      } else if (hasRange) {
        from = Math.floor(Number(input.from))
        to = Math.floor(Number(input.to))
        if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1) return { success: false, error: '起始章要 ≥ 1' }
        if (to < from) return { success: false, error: '结束章不能小于起始章' }
        for (let i = 0; i < volumes.length; i++) {
          if (i === Number(index)) continue
          const o = volumes[i]
          if (o.from === null || o.to === null) continue
          if (from <= o.to && to >= o.from) {
            return { success: false, error: `第 ${from}-${to} 章和「${o.title}」的第 ${o.from}-${o.to} 章重叠了，同一章只能属于一卷` }
          }
        }
      }

      /* 标题行只"换附件"，不重新造句：
         `## 第一卷 风起（第1-30章）` 里 `第一卷 风起` 是作者起的名字，
         上一版按 `## ${title}` 重建，会把「风起」这种跟在卷号后面的字整段吃掉。
         这里先把《卷名》和（区间）两段括注剥掉，剩下的是什么就原样留着。 */
      const prefix = (text.slice(v.start).match(/^#{2,3}/) ?? ['##'])[0]
      const base = v.head
        .replace(/《[^》]*》/g, '')
        .replace(/[（(]\s*第\s*\d+\s*[-–~至]\s*\d+\s*章\s*[)）]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      const heading = `${prefix} ${base}${name ? `《${name}》` : ''}${from !== null && to !== null ? `（第${from}-${to}章）` : ''}`
      const nextText = text.slice(0, v.start) + heading + text.slice(v.headEnd)
      try {
        writeTextFile(file, nextText)
        return { success: true, heading }
      } catch (e: unknown) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    },
  )

  /**
   * 删一卷：删掉「标题行 + 这一卷下面的正文块」。
   *
   * **不动章节文件**。卷只是卷纲里的一段区间，删卷不等于删稿；
   *   这些章的章号不再落在任何区间里，会落到目录树的「未分卷」下面，
   *   想归回去就再建一卷、把区间写成它们。
   * 范围算到"下一个卷标题之前"，最后一卷算到文件末尾——
   *   不能只删标题行：那样这一卷的规划正文会被"接"到上一卷里，
   *   读者看到的是上一卷里突然多出一段不属于它的计划。
   */
  ipcMain.handle('volume:delete', async (_e, projectPath: string, index: number) => {
    const bad = assertBookDir(projectPath)
    if (bad) return { success: false, error: bad }
    const file = path.join(path.resolve(projectPath), '小说资料', '卷纲.md')
    const text = readText(file)
    const volumes = parseVolumeHeadings(text)
    const v = volumes[Number(index)]
    if (!v) return { success: false, error: '卷纲里找不到这一卷（可能刚被别处改过，刷新一下）' }

    // 把这一块整段切掉，并把切点前后多余的空行收成一个，避免留下三四个空行
    const before = text.slice(0, v.start).replace(/\n{3,}$/, '\n\n')
    const after = text.slice(v.end)
    let nextText = before + after
    if (!before && nextText.startsWith('\n')) nextText = nextText.replace(/^\n+/, '')
    const removedChars = v.end - v.start
    try {
      writeTextFile(file, nextText)
      return { success: true, removed: v.title, removedChars }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /**
   * 回收站清单。
   *
   * 书库里的 `.wuqiao-trash/<时间戳>-<书名>/`（books:delete 移过去的，见那个文件里
   * 那段说明——那天真删过 8 本书）。这里只读，不动盘。
   * 名字格式为 `YYYY-MM-DD HH-mm-ss-书名`：时间戳里没有冒号（Windows 文件名不允许），
   * 日期和书名之间用第一个 `-` 之后的空格切分，书名里带 `-` 也不会切错。
   * 分隔符兼容 `-` 与空格两种：那批历史条目是 `${stamp} ${书名}` 写进去的
   *   （旧版 books:delete 用空格拼），不放宽就会把时间戳当成书名的一部分，
   *   还原出来变成《20-12-29 死亡回档》——名字里带日期的书没人认得出来。
   */
  ipcMain.handle('trash:list', async () => {
    const booksDir = path.resolve(getBooksRoot())
    const trashDir = path.join(booksDir, '.wuqiao-trash')
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(trashDir, { withFileTypes: true })
    } catch {
      return { ok: true, items: [] }
    }
    const items: Array<{
      name: string
      bookName: string
      deletedAt: string
      path: string
      chapters: number
      /** null = 有章节读失败 / 文件已不在；界面显示「—」，不能把失败算成 0 字 */
      words: number | null
    }> = []
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      const full = path.join(trashDir, e.name)
      const m = e.name.match(/^(\d{4}-\d{2}-\d{2}) (\d{2})-(\d{2})-(\d{2})[- ](.+)$/)
      let deletedAt = ''
      let bookName = e.name
      if (m) {
        deletedAt = `${m[1]} ${m[2]}:${m[3]}:${m[4]}`
        bookName = m[5]
      }
      let chapters = 0
      let words = 0
      let incomplete = false
      try {
        const names = fs
          .readdirSync(path.join(full, '章节内容'))
          .filter((f) => /^第\d+章\.md$/.test(f))
          .slice(0, 600)
        chapters = names.length
        for (const f of names) {
          /* 三态读取：ok 累加；missing / error 都标 incomplete，最终 words 给 null。
             为什么不把 missing 当 0：文件在 readdir 之后消失、或被占用损坏，
             和「这一章本来就是空的」在界面上必须能分开。 */
          const r = await readChapterWords(path.join(full, '章节内容', f))
          if (r.status === 'ok') words += r.words
          else incomplete = true
        }
      } catch { /* 不是书 / 没正文 */ }
      items.push({ name: e.name, bookName, deletedAt, path: full.replace(/\\/g, '/'), chapters, words: incomplete ? null : words })
    }
    items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1))
    return { ok: true, items }
  })

  /**
   * 从回收站还原：整目录 rename 回书库根。
   *
   * 书库里已有同名书时**不覆盖**，直接报错让用户先处理——
   *   覆盖就是这本书的第二份稿子当场消失。
   * 名字带空格/顿号都原样保留：还原的是"用户当初删掉的目录名"。
   */
  ipcMain.handle('trash:restore', async (_e, trashName: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const trashDir = path.join(booksDir, '.wuqiao-trash')
    const source = path.resolve(path.join(trashDir, String(trashName ?? '')))
    if (!isInsideDir(source, trashDir)) return { success: false, error: '路径不合法' }
    if (!fs.existsSync(source)) return { success: false, error: '这一项已经不在回收站里了' }
    const m = path.basename(source).match(/^(\d{4}-\d{2}-\d{2}) (\d{2})-(\d{2})-(\d{2})[- ](.+)$/)
    // 目录名不合规则用整名还原（不猜书名，避免还原成一个看不出来源的名字）
    const bookName = m ? m[5] : path.basename(source)
    const target = path.join(booksDir, bookName)
    if (fs.existsSync(target)) {
      return { success: false, error: `书库里已经有一本《${bookName}》，先处理掉重名再还原` }
    }
    try {
      fs.mkdirSync(booksDir, { recursive: true })
      fs.renameSync(source, target)
      return { success: true, path: target.replace(/\\/g, '/') }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /** 彻底删除回收站里的一项（用户明确要求"不再保留"时才走这里） */
  ipcMain.handle('trash:purge', async (_e, trashName: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const trashDir = path.join(booksDir, '.wuqiao-trash')
    const target = path.resolve(path.join(trashDir, String(trashName ?? '')))
    if (!isInsideDir(target, trashDir)) return { success: false, error: '路径不合法' }
    if (!fs.existsSync(target)) return { success: true }
    try {
      removeTreeHard(target)
      return { success: true }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      return { success: false, error: `${msg}（可能是被别的程序占用了，关掉它再试）` }
    }
  })
}

/**
 * 强制删一棵树：自底向上逐项删，只读位先清，锁住的项重试。
 *
 * 为什么不能一行 `fs.rmSync(recursive)`：
 *   · `force: true` 只忽略"不存在"，不忽略权限；默认 `maxRetries: 0`，遇到一次瞬时占用就整棵失败。
 *   · 整棵失败只回一句 "EPERM: operation not permitted, unlink ..."，用户看不懂是哪本书的哪个文件。
 *   自底向上删能把**具体卡住的文件**报出来（杀毒/同步盘/另一个窗口正开着它），
 *   而不是让"回收站里有些书删不掉"变成一句玄学。
 */
export function removeTreeHard(target: string): void {
  const sleep = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

  const kill = (p: string, isDir: boolean): void => {
    let lastErr: unknown = null
    for (let i = 0; i < 4; i++) {
      try {
        if (isDir) fs.rmdirSync(p)
        else fs.unlinkSync(p)
        return
      } catch (e: unknown) {
        lastErr = e
        const code = (e as { code?: string })?.code
        // ENOENT：已经被删掉了，算成功
        if (code === 'ENOENT') return
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
          try { fs.chmodSync(p, isDir ? 0o777 : 0o666) } catch { /* 改不动就继续重试 */ }
          sleep(60 * (i + 1))
          continue
        }
        break
      }
    }
    const code = (lastErr as { code?: string })?.code || ''
    throw new Error(`${code ? code + '：' : ''}${p}`)
  }

  const walk = (p: string): void => {
    let st: fs.Stats
    try { st = fs.lstatSync(p) } catch { return }
    if (st.isDirectory()) {
      let kids: string[] = []
      try { kids = fs.readdirSync(p) } catch { /* 读不了就试 rmdir，会报出原因 */ }
      for (const k of kids) walk(path.join(p, k))
      kill(p, true)
      return
    }
    kill(p, false)
  }

  walk(target)
}


