/**
 * editor-status-store — 底部状态栏要看的三样：字数、光标、保存态。
 *
 * 为什么单独一个 store：
 *   状态栏在窗口最底下（跨整个宽度，见 App 的 st-status），而字数和光标只有
 *   编辑器自己知道。要么让 App 一路把 props 传下去（穿过 PanelGroup 三层），
 *   要么开一个只有三个数字的小 store。选后者——**状态归属编辑器，状态栏只是读者**。
 *
 * 谁写：CodeMirrorEditor（字数/光标，`reportStatus` 打开时）+ 各文档编辑器（保存态）。
 * 谁读：App 的 st-status（章字数 / 全书字数 / 行:列 / AI 状态）。
 *
 * 切 tab 时必须 reset：不然切到「世界观」还会显示上一章的光标位置，
 *   那是**假数字**——比不显示更糟。
 */
import { create } from 'zustand'

export type SaveState = 'idle' | 'editing' | 'saving' | 'saved' | 'error'

interface EditorStatusState {
  /** 当前打开文档的字数（去空白字符数，与 books:stats 同口径） */
  words: number
  /** 光标：从 1 开始的行号 / 列号；0 = 没有光标（只读页、空 tab） */
  line: number
  col: number
  saved: SaveState
  setWords: (n: number) => void
  setCaret: (line: number, col: number) => void
  setSaved: (s: SaveState) => void
  reset: () => void
}

export const useEditorStatusStore = create<EditorStatusState>()((set) => ({
  words: 0,
  line: 0,
  col: 0,
  saved: 'idle',
  setWords: (n) => set({ words: Math.max(0, Math.floor(n)) }),
  setCaret: (line, col) => set({ line, col }),
  setSaved: (s) => set({ saved: s }),
  reset: () => set({ words: 0, line: 0, col: 0, saved: 'idle' }),
}))
