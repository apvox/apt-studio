import { create } from 'zustand'
import { host } from '../services/ipc-client'
import type { ProjectData, NovelConfig, RecentProjectEntry } from '../shared/ipc-channels'
import { alertError } from '../components/ui/feedback'
import { traceMark } from '../services/startup-trace'

/* ── 纯函数：派生量在调用处现算，不往 state 里存副本 ── */

/** 只挑可 structured clone 的字段：带上函数或类实例会让 IPC 卡住不返回 */
function toPlainProject(project: ProjectData): ProjectData {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    novelConfig: project.novelConfig ? { ...project.novelConfig } : project.novelConfig,
    characterStates: project.characterStates,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  }
}

/** 路径归一化：一律正斜杠，跨平台比对才一致 */
function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

/** 主进程不响应时别把 Promise 永远挂着 */
function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`[${label}] 超时 (${ms}ms)`)), ms)
    task.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      error => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/* ── 待写入的当前书指针：建书那一轮延后落盘 ── */

/**
 * 建书这一轮只切状态、不写 current-book.json；真正写指针推迟到下一轮对话开始前。
 * 原因：书刚建好目录还在生成，立刻指过去会指向一个不完整的目录。
 */
let pendingBookPath: string | null = null

/** 登记一个待落盘的当前书路径，由 agent 发下一轮消息时取出 */
export function deferCurrentBookWrite(projectPath: string): void {
  pendingBookPath = projectPath
}

/** 取出并清空待落盘路径；没有待写的就返回 null */
export function consumePendingBookPath(): string | null {
  const path = pendingBookPath
  pendingBookPath = null
  return path
}

/**
 * 把当前书写进 ~/.wuqiao/current-book.json。走主进程而不是渲染层直接写：
 * 权限与路径保证都在主进程那边。
 */
export async function persistCurrentBookPointer(projectPath: string): Promise<boolean> {
  try {
    const result = await host.invoke('project:set-current-book', projectPath)
    if (result?.ok) return true
    console.error('[Project] 当前书指针更新失败：' + projectPath)
    return false
  } catch (error) {
    console.error('[Project] 当前书指针更新异常:', error)
    return false
  }
}

/* ── 生命周期联动钩子：延迟取，避免 store 与 project-service 成环 ── */

let openedHook: (() => void) | null = null
let closedHook: (() => void) | null = null

async function runOpenedHook(): Promise<void> {
  openedHook ??= (await import('../services/project-service')).onProjectOpened
  openedHook()
}

async function runClosedHook(): Promise<void> {
  closedHook ??= (await import('../services/project-service')).onProjectClosed
  closedHook()
}

/** 打开流水线每一步的失败结果：原因必须能直接念给用户，不许静默吞掉 */
type OpenFailure = { ok: false; reason: string; title: string }
type OpenResult = { ok: true; project: ProjectData } | OpenFailure

/** 建书必填的身份与落点：书名落在哪个书库目录下 */
interface DraftIdentity {
  name: string
  path: string
}

/** 题材信息：建书时允许留空，作者之后在配置页补 */
interface DraftMeta {
  genre: string
  targetAudience: string
}

interface NewProjectDraft extends DraftIdentity, DraftMeta {}

/** 建书失败时的反馈出口：默认弹全局错误框，弹窗内建书时改走内联提示 */
export type BuildProjectReport = (message: string, title: string) => void

interface BuildProjectOptions {
  report?: BuildProjectReport
}

interface ProjectStoreState {
  currentProject: ProjectData | null
  recentProjects: RecentProjectEntry[]
  loading: boolean

  buildProject: (draft: NewProjectDraft, opts?: BuildProjectOptions) => Promise<boolean>
  enterProject: (projectPath: string, opts?: { skipServeRestart?: boolean }) => Promise<boolean>
  persistProject: () => Promise<boolean>
  patchNovelConfig: (config: Partial<NovelConfig>) => void
  refreshRecentList: () => Promise<void>
  dropRecentEntry: (projectPath: string) => Promise<void>
  exitProject: () => Promise<void>
}

/** 改配置后的自动保存延时；闭包锁住改配置时那本书的 id */
let configSaveTimer: ReturnType<typeof setTimeout> | undefined

/** 开书请求序号：连点两本时后发的赢（与 manuscript-store 的 seq 同一口径） */
let enterProjectSeq = 0

export const useProjectStore = create<ProjectStoreState>()((set, get) => {
  /** 当前项目在本文件内只有这一个写入入口，旁路 setState 不经过这里 */
  const assignCurrent = (project: ProjectData | null): void => set({ currentProject: project })

  /* 第一步：校验入参。路径为空在这一步拦下，不进 IPC */
  function validateRequest(projectPath: string): OpenFailure | { ok: true; path: string } {
    const path = projectPath.trim()
    if (!path) {
      return { ok: false, reason: '项目路径为空', title: '打开项目失败' }
    }
    return { ok: true, path }
  }

  /* 第二步：向主进程读取项目数据。读不到就带上主进程给的失败原因 */
  async function readProject(path: string): Promise<OpenResult> {
    const result = await host.invoke('project:open', path)
    if (!result.success || !result.project) {
      return { ok: false, reason: result.error ?? '未知错误', title: '打开项目失败' }
    }
    return { ok: true, project: result.project }
  }

  /* 第三步：装载进状态。旧书的清理必须放在新书真的打开成功之后——
     先停旧 watcher、清旧页签再去 open，open 失败时旧书监听已断、页签已空，
     会半残留在界面上。 */
  function attachOpened(previous: ProjectData | null, project: ProjectData): void {
    if (previous && normalizePath(previous.path) !== normalizePath(project.path)) {
      void host.invoke('project:watch-stop', previous.path).catch(() => {})
      void import('./editor-store').then(({ useEditorStore }) => {
        useEditorStore.getState().closeAllTabs()
      })
    }

    assignCurrent(project)

    /* 侧边栏自动刷新全靠这个 watcher，起不来必须说出来；它不挡打开流程，只记日志 */
    host.invoke('project:watch-start', project.path)
      .then(watching => {
        if (!watching) {
          console.error('[WuQiao] 项目文件监听启动失败——侧边栏不会自动刷新。路径：' + project.path)
        }
      })
      .catch(error => {
        console.error('[WuQiao] 项目文件监听启动抛错——侧边栏不会自动刷新。', error)
      })
  }

  /* 第四步：广播换书，并落当前书指针。页签视图不在这里重置：
     作家挑过的「目录/资料/统计」保留，冷启动默认值由 layout-store 初始值决定。 */
  async function announceOpened(project: ProjectData, opts?: { skipServeRestart?: boolean }): Promise<void> {
    await runOpenedHook()

    /* 切书后重装项目级技能审计 P1-3）：bootstrapTools 的单次守卫
       只在首次开书跑一遍，不重装的话 `/` 命令与工具表会一直是上一本书的。
       失败不挡开书——技能读不到只是少几个命令。 */
    try {
      const { reloadProjectSkills } = await import('./agent/effects')
      await reloadProjectSkills()
    } catch (error) {
      console.warn('[Project] 技能重装失败（不影响开书）：', error)
    }

    if (opts?.skipServeRestart) {
      deferCurrentBookWrite(project.path)
    } else {
      const written = await persistCurrentBookPointer(project.path)
      if (!written) {
        console.error('[Project] 当前书指针写入失败——写章工具可能仍指向上一本书。路径：' + project.path)
      }
    }
  }

  return {
    currentProject: null,
    recentProjects: [],
    loading: false,

    buildProject: async (draft, opts) => {
      const report: BuildProjectReport =
        opts?.report ??
        ((message, title) => {
          void alertError(message, { title })
        })
      set({ loading: true })
      try {
        /* 书库位置拿不到时不能硬建：path 为空会让项目落在进程 cwd（安装目录）里，
           报错却只会说"路径冲突"，更难查。 */
        if (!draft.path.trim()) {
          report('书库位置还没就绪（读不到书库目录）。\n\n请在设置里重新选择书库位置，或点「打开书库目录」确认它存在后再建。', '书库位置为空')
          return false
        }
        // 不能建在安装目录下：这条判断在主进程做（安装根只有主进程知道，
        // 沙箱化 preload 里没有 process.cwd）
        const result = await host.invoke('project:create', {
          ...draft,
          // 题材和受众由作者自己填，不预设
          genre: draft.genre || '',
          targetAudience: draft.targetAudience || '',
        })
        if (!result.success) {
          report(result.error ?? '未知错误', '创建项目失败')
          return false
        }

        // 用主进程返回的路径，跨平台分隔符才不会错
        const projectDir = result.projectPath ?? `${draft.path}/${draft.name}`
        await get().refreshRecentList()

        const opened = await get().enterProject(projectDir, { skipServeRestart: true })
        if (!opened) {
          report('小说已创建（文档/WuQiao/小说/），但自动打开失败——可稍后从书架打开。', '创建成功，打开失败')
        }
        return opened
      } catch (error) {
        report(String(error), '创建项目异常')
        return false
      } finally {
        set({ loading: false })
      }
    },

    enterProject: async (projectPath, opts) => {
      /* 连点两本书时后发的赢：第一次打开慢、第二次快，旧结果晚到会把新书
         的数据回填进 currentProject（页签和监听全挂错书）。 */
      const my = ++enterProjectSeq
      set({ loading: true })
      try {
        const validation = validateRequest(projectPath)
        if (!validation.ok) {
          alertError(validation.reason, { title: validation.title })
          return false
        }

        const read = await readProject(validation.path)
        if (my !== enterProjectSeq) return false
        if (!read.ok) {
          alertError(read.reason, { title: read.title })
          return false
        }

        attachOpened(get().currentProject, read.project)
        await announceOpened(read.project, opts)
        traceMark('renderer:book-opened')
        return true
      } catch (error) {
        alertError(String(error), { title: '打开项目异常' })
        return false
      } finally {
        set({ loading: false })
      }
    },

    persistProject: async () => {
      const project = get().currentProject
      if (!project) return false
      try {
        const plain = toPlainProject(project)
        const result = await withTimeout(host.invoke('project:save', plain.id, plain), 15_000, 'project:save')
        return result.success
      } catch (error) {
        console.error('[project-store] 保存失败:', error)
        return false
      }
    },

    patchNovelConfig: config => {
      const project = get().currentProject
      if (!project) return

      set({ currentProject: { ...project, novelConfig: { ...project.novelConfig, ...config } } })

      // 500ms 内可能换书：锁住 id，换过就放弃这次保存，不能把 A 的配置写进 B
      const targetId = project.id
      clearTimeout(configSaveTimer)
      configSaveTimer = setTimeout(() => {
        const current = get().currentProject
        if (!current || current.id !== targetId) return
        void get().persistProject()
      }, 500)
    },

    refreshRecentList: async () => {
      set({ recentProjects: await host.invoke('project:recent-list') })
    },

    dropRecentEntry: async projectPath => {
      set({ recentProjects: await host.invoke('project:recent-remove', projectPath) })
    },

    exitProject: async () => {
      const previous = get().currentProject
      if (previous) await host.invoke('project:watch-stop', previous.path).catch(() => false)
      /* 先停引擎再关库：反过来的话，正在跑的工具还可能拿着库句柄，
         close 之后它再写就是"语句已结束"错误。 */
      await host.invoke('wuqiao:stop').catch(() => {})
      /* 必须等主进程真正关完再继续。
         fire-and-forget 的话，紧接着从书架打开另一本书 → 两条 IPC 在途，
         db:close 可能晚于 project:open 到达，把新开的库关掉。 */
      await host.invoke('db:close').catch(() => false)
      await runClosedHook()
      assignCurrent(null)
    },
  }
})
