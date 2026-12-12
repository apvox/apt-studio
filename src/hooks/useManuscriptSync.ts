/**
 * useManuscriptSync — 「当前这本书的书稿快照」由谁负责刷新。
 *
 * 为什么要单拎出来挂在 App 上：
 *   书稿快照（chapters / volumes / totalWords / todayWords）有**两个**不同位置的读者——
 *     ① 左栏「目录」页签里的卷 / 章树
 *     ② 底部状态栏的「全书 N 字 · M 章」
 *   原来刷新逻辑写在 ManuscriptPane 里，而它只在「目录」页签下才挂载。
 *   于是人在「资料」或「知识库」页签时切了书 → 状态栏还挂着上一本书的字数，
 *   助手在后台写完一章也不会更新数字（监听器跟着面板一起没了）。
 *   数字是同一份真源，刷新就该跟生命周期最长的那个组件走 —— 也就是 App。
 *
 * 规则：
 *   · 切书（path 变）→ 立刻拉一次；切到「没有书」→ 清空
 *   · `fs:project-changed` → 防抖 350ms 再拉（助手连写多章只拉最后一次）
 *     只认「当前这本书」的事件：主进程会带 projectPath，别的书（或回收站）变动与本仓无关
 *   · 面板自己不再拉：ManuscriptPane 去掉 mount/监听两段，只读快照
 */
import { useEffect } from 'react'
import { useProjectStore } from '../stores/project-store'
import { useManuscriptStore } from '../stores/manuscript-store'
import { useEditorStore } from '../stores/editor-store'
import { openChapterTab } from '../services/chapter-tabs'
import { host } from '../services/ipc-client'

const DEBOUNCE_MS = 350

/** 打开一本书、而 tab 区还是空的时候：接着最近改过的那一章，而不是让正文区空着。
 *  `chapters:list` 带了每章 mtime，直接取最大——不需要另存"上次读写哪章"的偏好。 */
function resumeLastChapter(projectPath: string): void {
  const snap = useManuscriptStore.getState()
  if (snap.chapters.length === 0) return
  if (useEditorStore.getState().tabs.length > 0) return
  const last = snap.chapters.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a), snap.chapters[0])
  // 用真实路径：旧书章节在书根，按 章节内容/第N章.md 硬拼会打开空文件
  if (last && last.n > 0) openChapterTab(projectPath, last.n, last.path)
}

export function useManuscriptSync(): void {
  const projectPath = useProjectStore(s => s.currentProject?.path ?? '')

  // 切书 / 首次进入
  useEffect(() => {
    if (!projectPath) {
      void useManuscriptStore.getState().refresh(null)
      return
    }
    void useManuscriptStore.getState().refresh(projectPath).then(() => {
      resumeLastChapter(projectPath)
    })
  }, [projectPath])

  // 磁盘变化（助手写章、外部编辑器保存、导入稿子）：防抖合并成一次读盘
  useEffect(() => {
    if (!projectPath) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const want = projectPath.replace(/\\/g, '/').toLowerCase()
    const off = host.on('fs:project-changed', (event) => {
      // 事件没带 projectPath 时按「当前书」处理；带了就必须匹配——
      //   否则在 A 书里写，B 书的快照被白白重拉。
      if (event.projectPath && event.projectPath.replace(/\\/g, '/').toLowerCase() !== want) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void useManuscriptStore.getState().refresh(projectPath) }, DEBOUNCE_MS)
    })
    return () => { if (timer) clearTimeout(timer); off() }
  }, [projectPath])
}
