/**
 * useDocAutosave — 「文件即状态」编辑器的公共内核
 *
 * 为什么抽出来：章节正文 / 人物库 / 世界观 / 章节摘要这四个编辑器是同一段代码的复制，
 * 而同一段复制代码里藏着一个会静默吞掉用户手稿的 bug：
 *
 *   ① 800ms 防抖保存的 cleanup 是 `clearTimeout(t)` —— 卸载即取消，永不补写。
 *      而 EditorArea 用 `key={activeTab.id}` 挂载，切 Tab = 卸载。
 *      打字后 800ms 内切走 → 最后一批改动直接没了，没有任何提示。
 *   ② 这个 effect 依赖 `loaded`，而读文件的流程是 `setLoaded(false); setText(c); setLoaded(true)`
 *      —— 于是每打开一个文件，800ms 后都会把刚读出来的内容原样写回磁盘，
 *      还会把 `saved` 翻成 false（标题栏闪一下「编辑中…」）。
 *   ③ 全文没有一处 editTabContent/clearDirty，Tab 永远不置 dirty，
 *      关闭确认弹窗永远不触发，用户连"有未保存改动"这件事都看不到。
 *
 * 四处各修一遍，下次还会有人复制错。抽成唯一实现，让这三条不可能再分叉。
 */
import { useState, useEffect, useRef, useCallback } from 'react'
import { host } from '../../services/ipc-client'
import type { EditorSurface } from './editor-surface'

/** 模块级文档缓存（切 tab 重挂不重读） */
export interface DocCacheEntry { path: string; content: string; ts: number }
export interface DocCache {
  get(): DocCacheEntry | null
  set(v: DocCacheEntry): void
}

/** 造一个独立的缓存槽（三个 3md 文件各一个，避免互相覆盖） */
export function makeDocCache(): DocCache {
  let entry: DocCacheEntry | null = null
  return {
    get: () => entry,
    set: (v) => { entry = v },
  }
}

export interface DocAutosave {
  text: string
  setText: (v: string) => void
  /** 是否已加载完（false 期间不排保存） */
  loaded: boolean
  /** true = 磁盘内容与屏幕一致；false = 有未保存改动 */
  saved: boolean
  /** 写盘失败的原始原因；成功后清空 */
  error: string | null
  /** 立即写盘（不等 800ms 防抖）——保存按钮 / Ctrl+S / 关窗前的最后一步 */
  flush: () => void
}

export function useDocAutosave(
  filePath: string,
  cache: DocCache,
  tabId?: string,
  hooks?: Pick<EditorSurface, 'onEdit' | 'onWritten'>,
): DocAutosave {
  const { onEdit, onWritten } = hooks ?? {}
  const initOk = !!(cache.get() && cache.get()!.path === filePath)
  const [text, setText] = useState(initOk ? cache.get()!.content : '')
  const [loaded, setLoaded] = useState(initOk)
  const [saved, setSaved] = useState(initOk)
  const [error, setError] = useState<string | null>(null)

  const textRef = useRef(text)
  const diskRef = useRef<string | null>(initOk ? cache.get()!.content : null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dirtyRef = useRef(false)
  const filePathRef = useRef(filePath)
  // 渲染期间写 ref 会被 react-hooks/refs 判错（也确实不该在 render 里改可变状态）
  useEffect(() => { filePathRef.current = filePath }, [filePath])

  useEffect(() => { textRef.current = text }, [text])

  // 读文件（缓存命中时也读一次：助手可能刚写过）
  useEffect(() => {
    if (!filePath) return
    let alive = true
    host.invoke('fs:read-file', filePath)
      .then((r: { content?: string }) => {
        if (!alive) return
        const c = (r as { content?: string })?.content || ''
        cache.set({ path: filePath, content: c, ts: Date.now() })
        diskRef.current = c
        /* 读回之前用户已经开始打字的：屏幕上是更新的东西，别用磁盘旧稿覆盖。
           基线（diskRef）照记，后续保存仍按新基线比对。 */
        if (dirtyRef.current) {
          setLoaded(true)
          setSaved(false)
          return
        }
        dirtyRef.current = false
        textRef.current = c
        setText(c)
        setLoaded(true)
        setSaved(true)
      })
      .catch(() => { if (alive) { setLoaded(true) } })
    return () => { alive = false }
  }, [filePath, cache])

  // 助手写盘 → 实时刷新（用户手上没改才覆盖）
  useEffect(() => {
    if (!filePath) return
    const off = host.on('fs:project-changed', (event) => {
      const p = event.path
      /* 路径比较必须先归一化再比。
       *   主进程发的是 Windows 反斜杠路径（`...\章节内容\第3章.md`），
       *   而 tab.filePath 是渲染侧用 `replace(/\\/g,'/')` 拼出来的正斜杠形式。
       *   直接 `p !== filePath` 在 Windows 上永远不相等 →
       *   助手写盘后编辑器不刷新（用户感知为"写完了还是旧稿"）。
       *   大小写也一并忽略（Windows 不敏感）。 */
      const norm = (s: string) => s.replace(/\\/g, '/').toLowerCase()
      if (!p || norm(p) !== norm(filePath)) return
      void host.invoke('fs:read-file', filePath).then((r: { content?: string }) => {
        const fresh = r?.content ?? ''
        // 用户有未保存改动时不覆盖屏幕（他们的输入比磁盘新）
        if (dirtyRef.current || !fresh || fresh === textRef.current) return
        cache.set({ path: filePath, content: fresh, ts: Date.now() })
        diskRef.current = fresh
        setText(fresh)
        setSaved(true)
      }).catch(() => {})
    })
    return () => off()
  }, [filePath, cache])

  const flush = useCallback(() => {
    const t = textRef.current
    const fp = filePathRef.current
    if (!fp || diskRef.current === null || t === diskRef.current) return
    host.invoke('fs:write-file', fp, t)
      .then((r) => {
        /* `fs:write-file` 失败时**不抛错**，回的是 `{ success:false, error }`
         * （路径不在白名单 / 磁盘满 / 文件被占用）。
         * 必须检查返回值；不看返回值就会一律当作存好了：diskRef 被改成新内容、dirty 清掉，
         * 这一批字**再也不会被重写**——只有下次真的动手改才会再试。
         * 写失败保持"未保存"：底栏仍是「编辑中…」，关 Tab 会弹确认，
         * 卸载补写/下次编辑都会重试。 */
        const failed = (r as { success?: boolean; error?: string } | undefined)
        if (failed?.success === false) {
          setSaved(false)
          /* 错误要如实上报：只 setSaved(false)，底栏会继续显示「编辑中…」，
             用户看到的是"好像还在存"，实际磁盘是空的。 */
          setError(failed.error || '写盘失败')
          console.error('[autosave] 写盘失败，保留未保存状态:', fp, failed.error)
          return
        }
        cache.set({ path: fp, content: t, ts: Date.now() })
        diskRef.current = t
        dirtyRef.current = false
        setError(null)
        if (tabId) onWritten?.(tabId)
        /* 必须把 saved 翻回 true。
         *   上一版只在"内容变了"时 setSaved(false)，写盘成功后没翻回来 ——
         *   saved 一旦 false 就永远是 false：底部状态栏和工具条会一直停在「编辑中…」，
         *   哪怕文件早就落盘了（用户以为没保存，反复 Ctrl+S / 关软件）。
         *   写入期间又打了字的情况由下面那个防抖 effect 兜住：
         *   text 一变就会重新 setSaved(false) 并再排一次写。 */
        setSaved(true)
      })
      .catch(() => { /* 静默：磁盘写失败下次编辑还会再试 */ })
  }, [cache, tabId, onWritten])

  // 防抖保存：内容真的变了才排，没变一个字都不写
  useEffect(() => {
    if (!loaded) return
    if (diskRef.current !== null && text === diskRef.current) return
    dirtyRef.current = true
    setSaved(false)
    if (tabId) onEdit?.(tabId, text)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { timerRef.current = null; flush() }, 800)
  }, [text, loaded, flush, tabId, onEdit])

  // 卸载补写：切 Tab / 关 Tab / 关窗口时把没落盘的直接写出去。
  //   不能只是 clearTimeout（那等于丢弃）。要"取消定时器 + 立刻同步补写"。
  useEffect(() => {
    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null }
      flush()
    }
  }, [flush])

  return { text, setText, loaded, saved, error, flush }
}