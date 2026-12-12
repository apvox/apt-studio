/**
 * manuscript-store — 当前这本书的「书稿快照」：章节、卷、字数。
 *
 * 为什么要有这个 store（而不是每个组件各打一次 IPC）：
 *   同一份数字现在有三个读者 —— 侧边栏「目录」、底部状态栏、主页的「继续创作」。
 *   各自 `chapters:list` 一次，就是三次全量读盘；而且三次落在三个不同时刻，
 *   字数会出现"侧栏 4.2 万 / 状态栏 4.1 万"这种不一致。
 *   → **一份快照，三个读者**，刷新只有一个入口（`refresh`）。
 *
 * 刷新时机（全部收敛在这里，调用方只管调 refresh）：
 *   · 切书（path 变了）
 *   · `fs:project-changed`（助手写章 / 外部改文件 —— 由 Sidebar 监听后转发）
 *   · 新建章节 / 新建卷之后
 *
 * 失败不清空旧快照：读盘偶发失败时，树和状态栏保持上一份数据，
 *   只把 error 挂上去。清空会让整棵树瞬间消失，比数字旧一点更吓人。
 */
import { create } from 'zustand'
import type { InvokeMap } from '../shared/ipc-channels'
import { host } from '../services/ipc-client'

type Snapshot = InvokeMap['chapters:list']['return']
export type ChapterRow = Snapshot['chapters'][number]
export type VolumeRow = Snapshot['volumes'][number]

interface ManuscriptState {
  /** 这份快照属于哪本书（路径规范化后）；null = 还没有项目 */
  path: string | null
  chapters: ChapterRow[]
  volumes: VolumeRow[]
  totalWords: number
  todayWords: number
  /** 全书有章节读失败：totalWords 是部分和，界面不能当确定字数显示 */
  wordsIncomplete: boolean
  loading: boolean
  error: string
  /** 删除成功但没做全（例如账本没销干净）的提示；空串 = 没有 */
  warning: string
  refresh: (projectPath: string | null | undefined) => Promise<void>
  clear: () => void
  /** 新建章节：成功返回章号；失败返回 null（错误已进 error） */
  createChapter: (projectPath: string, count?: number) => Promise<number | null>
  /** 改章名（只改书的元数据，不改文件名/正文）；传空串 = 清除。成功返回 true */
  renameChapter: (projectPath: string, n: number, title: string) => Promise<boolean>
  /** 删章节（文件 + 章名 + 体检一起删）。成功返回 true */
  deleteChapter: (projectPath: string, n: number) => Promise<boolean>
  /** 批量删章节：返回没删掉的章号（空数组 = 全成功）；只刷新一次 */
  deleteChapters: (projectPath: string, ns: number[]) => Promise<number[]>
}

const norm = (p: string) => p.replace(/\\/g, '/')

/** 请求序号：后发的请求赢。连点两下刷新 / 切书时的旧结果都在这里被丢掉 */
let seq = 0

export const useManuscriptStore = create<ManuscriptState>()((set, get) => ({
  path: null,
  chapters: [],
  volumes: [],
  totalWords: 0,
  todayWords: 0,
  wordsIncomplete: false,
  loading: false,
  error: '',
  warning: '',

  refresh: async (projectPath) => {
    if (!projectPath) {
      seq++ // 作废所有在飞的请求
      set({ path: null, chapters: [], volumes: [], totalWords: 0, todayWords: 0, wordsIncomplete: false, error: '', loading: false })
      return
    }
    const path = norm(projectPath)
    const my = ++seq
    set({ loading: true })
    try {
      const res = await host.invoke('chapters:list', projectPath)
      if (my !== seq) return // 期间又刷新/切书了：这份结果已经过期
      if (!res) {
        // 通道没返回也要结束 loading，否则界面永远转圈
        set({ loading: false, error: '主进程没有返回书稿数据' })
        return
      }
      if (!res.ok) {
        /* 同一本书读失败：保留旧数据，只挂错误（见文件头）。
         * 但**换了书**还保留旧章节就危险了：界面左边写着新书名、右边却是上一本的行。
         * 跨书失败时把快照清空并记下新 path。 */
        const switched = get().path !== path
        set({
          path,
          loading: false,
          error: res.error || '读不出书稿',
          ...(switched ? { chapters: [], volumes: [], totalWords: 0, todayWords: 0, wordsIncomplete: false } : {}),
        })
        return
      }
      set({
        path,
        chapters: res.chapters,
        volumes: res.volumes,
        totalWords: res.totalWords,
        todayWords: res.todayWords,
        wordsIncomplete: res.wordsIncomplete === true,
        loading: false,
        error: '',
      })
    } catch (e) {
      if (my !== seq) return
      set({ loading: false, error: e instanceof Error ? e.message : String(e) })
    }
  },

  clear: () => set({ path: null, chapters: [], volumes: [], totalWords: 0, todayWords: 0, wordsIncomplete: false, error: '', loading: false }),

  createChapter: async (projectPath, count = 1) => {
    /* 同上：通道缺失/主进程旧版时 invoke 会 reject，不能让它静默 */
    try {
      const res = await host.invoke('chapter:create', projectPath, count)
      if (!res?.success) {
        set({ error: res?.error || '新建章节失败' })
        return null
      }
      await useManuscriptStore.getState().refresh(projectPath)
      return res.chapter ?? null
    } catch (e: unknown) {
      set({ error: `新建章节失败：${e instanceof Error ? e.message : String(e)}（主进程可能是旧版本，重启应用）` })
      return null
    }
  },

  renameChapter: async (projectPath, n, title) => {
    /* 必须 try/catch：通道不在白名单里（主进程还是旧的、没重启）时 invoke 是 **reject**。
       上一版没接，reject 被吞掉 → 界面上就是"改了章名没反应"，连个错都没有。
       改主进程的通道**只有重启应用才生效**，热更渲染层不算——这类失败必须自己说出来。 */
    try {
      const res = await host.invoke('chapter:rename', projectPath, n, title)
      if (!res?.success) {
        set({ error: res?.error || '改章名失败' })
        return false
      }
      await useManuscriptStore.getState().refresh(projectPath)
      return true
    } catch (e: unknown) {
      set({ error: `改章名失败：${e instanceof Error ? e.message : String(e)}（主进程可能是旧版本，重启应用）` })
      return false
    }
  },
  deleteChapter: async (projectPath, n) => {
    /* 走专门通道而不是通用 file:delete：删章要连章名、体检结果一起收走，
       否则章号被下次新建复用，新章会顶着旧章的名字出现 */
    try {
      const res = await host.invoke('chapter:delete', projectPath, n)
      if (!res?.success) {
        set({ error: res?.error || '删除章节失败' })
        return false
      }
      /* 正文删掉了、账没销干净：不能当成功静默掉（下一章还会读到这一章的前情），
         但也不该当成失败——正文确实已经没了。挂到 warning 上由界面提示。 */
      set({ warning: res.warning ?? '' })
      await useManuscriptStore.getState().refresh(projectPath)
      return true
    } catch (e: unknown) {
      set({ error: `删除章节失败：${e instanceof Error ? e.message : String(e)}（主进程版本不匹配，重启应用）` })
      return false
    }
  },
  deleteChapters: async (projectPath, ns) => {
    /* 逐章走同一通道（一章的正文/章名/体检一起收），但**只刷新一次**——
       每章刷新一次会让侧栏在批量删时闪 N 次。 */
    const failed: number[] = []
    for (const n of ns) {
      try {
        const res = await host.invoke('chapter:delete', projectPath, n)
        if (!res?.success) failed.push(n)
      } catch {
        failed.push(n)
      }
    }
    await useManuscriptStore.getState().refresh(projectPath)
    return failed
  },
}))
