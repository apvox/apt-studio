/**
 * 项目生命周期：新建、打开、保存、最近列表、目录监听、知识库自动入库。
 *
 * 文件按三块组织，因为它们回答三个不同的问题：
 *   · 通道表 `projectRoutes` —— 渲染层能请求哪些事；
 *   · 打开/新建的步骤函数 —— 一件事要按什么顺序做（顺序本身就是正确性的一部分）；
 *   · 运行时 `startProjectSubsystems` —— 监听器与知识库同步什么时候建立、书籍与章节
 *     两批通道由谁连带注册。
 *
 * 打开一本书要四步且顺序不能换：
 *   ① 判断「这真的是一本书」（否则任何文件夹都会变成新书，还往里写数据库）
 *   ② 迁移旧版内部目录（必须早于初始化数据库，否则会并排建一个空库）
 *   ③ 初始化数据库并设定项目根
 *   ④ 后台清理孤儿数据、必要时重建知识库
 */
import { app, BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  NovelConfig,
  ProjectCreateConfig,
  ProjectData,
  RecentProjectEntry,
} from '../../src/shared/ipc-channels'
import { DIR_PROMPTS, DIR_WUQIAO_INTERNAL } from '../../src/shared/project-paths'
import { closeProjectDatabase, getCurrentProjectPath, initProjectDatabase } from '../database'
import { ProjectCoreRepository, type ProjectCoreData } from '../repositories/project-core-repository'
import { TEXT_FIELDS, type TextField } from '../../src/shared/project-core'
import { cleanOrphanData } from '../services/knowledge-base'
import { createKbAutoSync } from '../services/kb-auto-sync'
import { ensureProjectDataDir } from '../utils/project-dir'
import { RECENT_PROJECTS_PATH, readJsonFile, writeJsonFile } from '../utils/config-utils'
import { writeFileAtomic } from '../utils/atomic-write'
import { sweepStaleImportBatches } from './import-controller'
import { registerBooksController } from './books-controller'
import { setProjectRoot } from './fs-controller'
import { registerManuscriptController } from './manuscript-controller'
import { chapterNumberOf } from '../../src/shared/chapter-files'
import type { HandlerTable } from '../ipc/route'

const RECENT_LIMIT = 20
const INFO_DIR = '小说资料'
const CHAPTER_DIR = '章节内容'
const WATCH_DIRS = [INFO_DIR, CHAPTER_DIR] as const
const CURRENT_BOOK_FILE = 'current-book.json'

/** 统一正斜杠：历史脏数据里同一个项目存在 C:/ 和 C:\ 两条记录 */
const toSlashes = (target: string): string => target.replace(/\\/g, '/')

// ── 最近项目 ────────────────────────────────────────────────

function readRecent(): RecentProjectEntry[] {
  const stored = readJsonFile<RecentProjectEntry[]>(RECENT_PROJECTS_PATH, [])
  const seen = new Set<string>()
  const list: RecentProjectEntry[] = []
  for (const entry of stored) {
    const normalized = toSlashes(entry.path ?? '')
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    list.push({ ...entry, path: normalized })
  }
  return list
}

function rememberRecent(project: RecentProjectEntry): void {
  const normalized = toSlashes(project.path)
  /* 同一本书在最近列表里可能出现大小写不同的两种写法（Windows 路径不敏感），
     只按原样比较会留下重复条目，删也删不掉。 */
  const key = normalized.toLowerCase()
  const rest = readRecent().filter((entry) => entry.path.toLowerCase() !== key)
  writeJsonFile(RECENT_PROJECTS_PATH, [{ ...project, path: normalized }, ...rest].slice(0, RECENT_LIMIT))
}

/** 从保存回传的数据拼一条最近作品记录；书名缺省兜底 Unknown，时间取落盘这一刻 */
function recentEntryFromData(data: Partial<ProjectData>): RecentProjectEntry {
  return {
    name: data.name ?? 'Unknown',
    path: data.path ?? '',
    updatedAt: new Date().toISOString(),
  }
}

/** 保存失败的统一返回信封：异常转成字符串，原始错误对象不漏到渲染层 */
function saveFailure(error: unknown): { success: false; error: string } {
  return { success: false, error: String(error) }
}

// ── 配置映射 ────────────────────────────────────────────────

/**
 * novelConfig 与 project_core 之间要来回搬的文本列。
 *
 * 直接从列名表里取，而不是再手抄一份：加一列设定只要改 `project-core.ts` 的矩阵，
 * 这条桥接自动跟上。身份列（书名、角色状态）不参与设定搬运——
 * 它们在 ProjectData 上有自己的位置，搬进来就变成同一件事存两份。
 */
const SHARED_TEXT_FIELDS = TEXT_FIELDS
  .map(([camel]) => camel)
  .filter((field): field is keyof NovelConfig & TextField => field !== 'projectName' && field !== 'characterStates')

function novelConfigToCore(config: NovelConfig | undefined): Partial<ProjectCoreData> {
  if (!config) return {}
  const patch: Record<string, string | number> = { writeMode: config.writeMode ?? 'batch' }
  for (const field of SHARED_TEXT_FIELDS) patch[field] = config[field] ?? ''
  if (config.totalChapters !== undefined) patch.totalChapters = config.totalChapters
  if (config.wordsPerChapter !== undefined) patch.wordsPerChapter = config.wordsPerChapter
  return patch as Partial<ProjectCoreData>
}

function coreToNovelConfig(core: ProjectCoreData): NovelConfig {
  const config: Record<string, unknown> = {}
  for (const field of SHARED_TEXT_FIELDS) config[field] = core[field]
  config.totalChapters = core.totalChapters
  config.wordsPerChapter = core.wordsPerChapter
  return config as unknown as NovelConfig
}

// ── 书的判定与骨架 ──────────────────────────────────────────

/** 与章节扫描用同一套判据，避免两处标准打架 */
function looksLikeBook(projectPath: string): boolean {
  let entries: string[]
  try {
    entries = fs.readdirSync(projectPath).filter((name) => !name.startsWith('.'))
  } catch {
    return false
  }
  // 空目录放行：那是「新建项目」的入口
  if (entries.length === 0) return true
  /* 章节判据走 shared/chapter-files：`第十二章.md`、`第3章 开端.md`、`新书第3章.md`
     都算章节。原来这里是 `/^(?:新书)?第\d+章.*\.md$/`，中文数字的老书会被判成
     "这不像一本书"——打开自己写了几百章的书，先被拒绝一次。 */
  return entries.includes(INFO_DIR) || entries.includes(CHAPTER_DIR) || entries.some((name) => chapterNumberOf(name) !== null)
}

/** 报错时告诉用户"这文件夹里到底有什么"，比只说"不像一本书"有用得多 */
function describeContents(projectPath: string): string {
  try {
    const entries = fs.readdirSync(projectPath).filter((name) => !name.startsWith('.'))
    return `${entries.slice(0, 6).join('、')}${entries.length > 6 ? '…' : ''}`
  } catch {
    return ''
  }
}

async function scaffoldBook(projectDir: string): Promise<void> {
  const infoDir = path.join(projectDir, INFO_DIR)
  /* 只能拼相对名：再 join(projectDir, 绝对路径) 会得到带冒号的非法路径，
     mkdir 直接失败，而前面几个目录已经建好——书架里就多出一本没有正文目录的空书。 */
  for (const dir of [DIR_WUQIAO_INTERNAL, DIR_PROMPTS, INFO_DIR, CHAPTER_DIR]) {
    fs.mkdirSync(path.join(projectDir, dir), { recursive: true })
  }
  for (const file of ['世界观.md', '人物库.md', '章节摘要.md']) {
    const target = path.join(infoDir, file)
    if (!fs.existsSync(target)) await writeFileAtomic(target, '')
  }
}

/** 孤儿块清理不阻塞打开：那是上一个会话异常退出留下的账，删掉就好 */
function cleanOrphansInBackground(projectPath: string): Promise<void> {
  return cleanOrphanData(projectPath)
    .then((result) => {
      if (result.removed > 0) {
        console.log(`[WuQiao] 已清理 ${result.removed} 条知识库孤儿块（上个会话可能异常退出）`)
      }
    })
    .catch(() => {
      // 清理失败不影响本次使用
    })
}

function appendDiagnosticLog(file: string, line: string): { ok: boolean } {
  // 渲染层没有 fs，诊断日志只能走这条窄通道；文件名限死，防止写到 logs 之外
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(file)) return { ok: false }
  try {
    const dir = path.join(os.homedir(), '.wuqiao', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, file), `${String(line).slice(0, 2000)}\n`, 'utf-8')
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

// ── 运行时：监听器与知识库同步 ──────────────────────────────

/**
 * 监听句柄与知识库同步实例放在模块级而不在注册闭包里，是因为通道表是对象字面量，
 * 它拿不到"注册那一刻建立的局部状态"。改成模块级单例后，谁先谁后都不再依赖闭包顺序。
 */
let kbSync: ReturnType<typeof createKbAutoSync> | null = null
const watchers = new Map<string, fs.FSWatcher[]>()

function kbSyncOf(): ReturnType<typeof createKbAutoSync> {
  kbSync ??= createKbAutoSync()
  return kbSync
}

function stopWatching(projectPath: string): void {
  const key = toSlashes(projectPath).toLowerCase()
  // 还没到点的知识库入库先取消：换书之后不该再往旧书写库
  kbSync?.detach(projectPath)
  for (const [watchedPath, handles] of watchers) {
    if (toSlashes(watchedPath).toLowerCase() !== key) continue
    // 句柄不关掉会占住目录，删书时就是 EPERM
    for (const handle of handles) handle.close()
    watchers.delete(watchedPath)
  }
}

/**
 * 关掉全部在监听的目录（删书时用）。
 *
 * 为什么要全量停，不只停目标书：fs.watcher 句柄和 KB 入库定时器是按「开过的书」
 * 各自挂着的；删一本当前没打开的旧书时，别的书残留的 watcher 照样可能占住目录，
 * 只停目标路径挡不住。遍历 watchers 全 close 一遍，再按目标路径兜一次 detach，
 * 保证没进监听表的那本也不会有定时器在搬运中途触发入库。
 */
function stopAllWatching(projectPath?: string): void {
  for (const watchedPath of [...watchers.keys()]) stopWatching(watchedPath)
  if (projectPath) kbSync?.detach(projectPath)
}

function startWatching(projectPath: string): boolean {
  try {
    stopWatching(projectPath)
    // 先把持久化的同步记录读回来，否则重启后每碰到一章都会重新入库
    kbSyncOf().attach(projectPath)

    const handles: fs.FSWatcher[] = []
    for (const sub of WATCH_DIRS) {
      const dir = path.join(projectPath, sub)
      if (!fs.existsSync(dir)) continue

      const watcher = fs.watch(dir, (_event, changed) => {
        if (!changed) return
        const abs = path.join(dir, String(changed))
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.isDestroyed() || win.webContents.isDestroyed()) continue
          win.webContents.send('fs:project-changed', {
            path: toSlashes(abs),
            projectPath: toSlashes(projectPath),
          })
        }
        if (sub === CHAPTER_DIR) kbSyncOf().schedule(projectPath, abs)
      })
      handles.push(watcher)
    }

    watchers.set(projectPath, handles)
    return true
  } catch {
    return false
  }
}

// ── 打开 / 新建 / 保存 ──────────────────────────────────────

function openProject(projectPath: string): {
  success: boolean
  project: ProjectData | null
  error?: string
} {
  /* 打开新书会先关掉旧库。新书在建库/读配置阶段失败时，旧库已经关了、新库又没起来，
     而界面上仍是旧书——之后所有保存都会静默失败。失败时把旧库重新打开，回到调用前的状态。 */
  const previousPath = getCurrentProjectPath()
  try {
    if (!fs.existsSync(projectPath)) {
      return { success: false, project: null, error: '目录不存在' }
    }
    if (!looksLikeBook(projectPath)) {
      return {
        success: false,
        project: null,
        error:
          `这个文件夹不像一本书：里面没有「${INFO_DIR}/」「${CHAPTER_DIR}/」，也没有「第N章.md」。\n` +
          `当前内容：${describeContents(projectPath)}\n` +
          `要在这里新建一本书，请用「新建项目」；只是看文件，别用「打开项目」。`,
      }
    }

    // 数据目录必须先于数据库初始化创建，避免并发时各自建一套
    ensureProjectDataDir(projectPath)
    // 上次崩溃留下的半成品导入批次，打开本书时顺手按清单收掉（不阻塞打开）
    void sweepStaleImportBatches(projectPath).catch(() => undefined)
    initProjectDatabase(projectPath)
    setProjectRoot(projectPath)

    void cleanOrphansInBackground(projectPath)
      .then(() => kbSyncOf().rebuildIfEmpty(projectPath))
      .then(() => {
        /* 索引建完再压碎片（先压后建等于白压）。延迟 30 秒：开机那几秒别跟章节列表、
           首屏抢 IO。unref 掉，不让这个定时器拖住退出。 */
        const timer = setTimeout(() => {
          void kbSyncOf().compactIfStale(projectPath)
        }, 30_000)
        timer.unref?.()
      })

    if (!ProjectCoreRepository.get()) ProjectCoreRepository.init(path.basename(projectPath))
    const core = ProjectCoreRepository.get()
    if (!core) throw new Error('项目初始化失败：无法读取项目配置')

    const now = new Date().toISOString()
    const project: ProjectData = {
      id: 'main',
      name: core.projectName,
      path: projectPath,
      novelConfig: coreToNovelConfig(core),
      characterStates: core.characterStates,
      // 库里有时间列，但前端目前只要一个可用的字符串，避免 undefined 崩渲染
      createdAt: now,
      updatedAt: now,
    }

    rememberRecent({ name: project.name, path: projectPath, updatedAt: now })
    return { success: true, project }
  } catch (error) {
    if (previousPath && path.resolve(previousPath) !== path.resolve(projectPath)) {
      try {
        initProjectDatabase(previousPath)
        setProjectRoot(previousPath)
        console.warn('[project:open] 新书打开失败，已恢复上一本书的数据库连接:', previousPath)
      } catch (restoreError) {
        console.error('[project:open] 恢复上一本书的数据库也失败:', restoreError)
      }
    }
    return { success: false, project: null, error: String(error) }
  }
}

async function createProject(config: ProjectCreateConfig): Promise<{
  success: boolean
  projectId: string
  projectPath?: string
  error?: string
}> {
  /* 分步记录：只回一句 String(error) 时，「建目录失败」和「数据库没起来」长得一模一样，
     用户报「创建失败」只能猜。stage 让错误自己说出停在哪一步。 */
  let stage = '准备路径'
  let projectDir = ''
  let createdOwn = false
  /* 新建也会先关掉当前打开的库。中途失败时如果不还原，旧书还在界面上，
     但它的库已经关了——保存会静默失败。 */
  const previousPath = getCurrentProjectPath()
  const name = String(config?.name ?? '').trim()
  const baseDir = String(config?.path ?? '').trim()
  try {
    if (!name) throw new Error('作品名为空')
    // Windows 非法字符 + 结尾的点/空格（后者会被资源管理器悄悄截掉，导致路径对不上）
    if (/[\\/:*?"<>|]/.test(name) || /[. ]$/.test(name)) {
      throw new Error('作品名里有不能做文件夹名的字符（\\ / : * ? " < > |），或结尾是点/空格')
    }
    if (!baseDir) throw new Error('书库位置为空——设置里重新选一次书库，或点「打开书库目录」确认它存在')

    /* 不能建在安装目录下：文件监听会和自身打架。安装根只有主进程知道，
       因此这个判断必须留在主进程——沙箱化的渲染层拿不到 cwd。 */
    projectDir = path.join(baseDir, name)
    const installRoot = path.resolve(process.env.APP_ROOT || app.getAppPath())
    if (toSlashes(path.resolve(projectDir)).toLowerCase().startsWith(toSlashes(installRoot).toLowerCase() + '/')) {
      throw new Error(
        '不能把项目放在 WuQiao 安装目录下（文件监听冲突会导致项目无法打开）——换个位置，比如桌面或文档文件夹',
      )
    }

    stage = '建目录'
    if (fs.existsSync(projectDir)) {
      const entries = fs.readdirSync(projectDir).filter((entry) => !entry.startsWith('.'))
      if (entries.length > 0) throw new Error(`同名目录已存在且不是空的：${projectDir}`)
    } else {
      createdOwn = true
    }
    await scaffoldBook(projectDir)

    stage = '初始化数据库'
    initProjectDatabase(projectDir)
    setProjectRoot(projectDir)
    void cleanOrphansInBackground(projectDir)

    stage = '写入项目配置'
    ProjectCoreRepository.init(name)
    ProjectCoreRepository.update({ genre: config.genre, targetAudience: config.targetAudience })

    stage = '记入最近作品'
    const now = new Date().toISOString()
    rememberRecent({ name, path: projectDir, updatedAt: now })
    return { success: true, projectId: randomUUID(), projectPath: projectDir }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`[project:create] 失败于「${stage}」：`, error)
    /* 建到一半失败不能留半成品：书架会把任何目录当成一本书，点开却是空的。
       只删本次新建的目录，用户原有的同名目录一律不碰。删之前先关库，
       否则 Windows 上被占用删不掉。 */
    if (createdOwn && projectDir) {
      try {
        closeProjectDatabase()
        fs.rmSync(projectDir, { recursive: true, force: true })
      } catch (cleanupError) {
        console.warn('[project:create] 清理半成品失败（不影响报错）：', cleanupError)
      }
    }
    if (previousPath) {
      try {
        initProjectDatabase(previousPath)
        setProjectRoot(previousPath)
      } catch (restoreError) {
        console.error('[project:create] 恢复上一本书的数据库失败:', restoreError)
      }
    }
    return { success: false, projectId: '', error: `${stage}失败：${detail}` }
  }
}

function saveProject(data: Partial<ProjectData>): { success: boolean; error?: string } {
  try {
    if (!data.path) return { success: false, error: '缺少项目路径' }

    const patch = novelConfigToCore(data.novelConfig)
    if (data.name) patch.projectName = data.name
    if (data.characterStates !== undefined) patch.characterStates = data.characterStates
    /* 写不进去必须如实回错（库没打开 / 行不存在）：忽略返回值回 success 的话，
       前端以为存上了，重开只剩旧配置。 */
    if (!ProjectCoreRepository.update(patch)) {
      return { success: false, error: '项目数据库没有打开或配置行缺失，这次没有保存到磁盘' }
    }

    rememberRecent(recentEntryFromData(data))
    return { success: true }
  } catch (error) {
    return saveFailure(error)
  }
}

/**
 * 写「当前书」指针。引擎的工作目录固定在书库根，书的身份靠这个指针传，
 * 不必为换书重启引擎（那要几秒，还会断流丢会话）。
 * 判据从严：不像书的目录不写成指针，否则工具会把它当无效指针忽略。
 */
async function writeCurrentBookPointer(projectPath: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (!projectPath || typeof projectPath !== 'string') return { ok: false, error: '路径为空' }

    const hasInfo = fs.existsSync(path.join(projectPath, INFO_DIR))
    const hasChapters = fs.existsSync(path.join(projectPath, CHAPTER_DIR))
    if (!hasInfo && !hasChapters) {
      return { ok: false, error: `目标不是书目录（缺 ${INFO_DIR}/ 或 ${CHAPTER_DIR}/）` }
    }

    const dir = path.join(os.homedir(), '.wuqiao')
    fs.mkdirSync(dir, { recursive: true })
    const payload = { path: path.resolve(projectPath), at: new Date().toISOString() }
    // 临时文件 + rename：指针写到一半被杀，下次读到的仍是上一份完整指针
    await writeFileAtomic(path.join(dir, CURRENT_BOOK_FILE), JSON.stringify(payload, null, 2))
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// ── 通道表 ──────────────────────────────────────────────────

export const projectRoutes: HandlerTable = {
  'diag:log': ([file, line]) => appendDiagnosticLog(file, line),

  'project:set-current-book': ([projectPath]) => writeCurrentBookPointer(projectPath),

  'project:create': ([config]) => createProject(config),

  'project:open': ([projectPath]) => openProject(projectPath),

  'project:save': ([, data]) => saveProject(data),

  'project:recent-list': () => readRecent(),

  'project:recent-remove': ([projectPath]) => {
    const target = toSlashes(projectPath).toLowerCase()
    const remaining = readRecent().filter((entry) => entry.path.toLowerCase() !== target)
    writeJsonFile(RECENT_PROJECTS_PATH, remaining)
    return remaining
  },

  'project:watch-start': ([projectPath]) => startWatching(projectPath),

  'project:watch-stop': ([projectPath]) => {
    stopWatching(projectPath)
    return true
  },
}

/**
 * 项目集群的运行时装配：一次调用把两类东西建立起来——
 *   · 书籍与章节两批通道（它们由各自的控制器注册，生命周期与项目一致）；
 *   · 监听器与知识库同步实例（第一次被用到时惰性建立，这里只是保证它们在通道可用之后存在）。
 */
export function startProjectSubsystems(): void {
  kbSyncOf()
  registerBooksController({
    stopProjectWatch: stopWatching,
    stopAllProjectWatch: stopAllWatching,
    loadRecentProjects: readRecent,
  })
  registerManuscriptController()
}
