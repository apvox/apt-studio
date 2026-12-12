/**
 * 快捷键的持久化状态（localStorage，键 `wuqiao-shortcuts`）。
 *
 * 只存 bindings；capturingId 是「设置页正在录键」的临时状态，不落盘。
 * 读盘时走 `sanitizeBindings`：形状不对、占了保留组合、与另一条自定义重复的，
 * 一律退回默认，不让一条坏数据把整个键盘锁死。
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  defaultBindings,
  sanitizeBindings,
  SHORTCUT_BY_ID,
  type KeyBinding,
  type ShortcutId,
} from '../shared/shortcut-map'

interface ShortcutState {
  bindings: Record<ShortcutId, KeyBinding>
  /** 正在录键的动作；全局监听看到它就不响应，免得录 Ctrl+J 时把面板开关了 */
  capturingId: ShortcutId | null
  setBinding: (id: ShortcutId, binding: KeyBinding) => void
  resetBinding: (id: ShortcutId) => void
  resetAll: () => void
  setCapturing: (id: ShortcutId | null) => void
}

export const useShortcutStore = create<ShortcutState>()(
  persist(
    (set) => ({
      bindings: defaultBindings(),
      capturingId: null,

      setBinding: (id, binding) =>
        set((s) => ({ bindings: { ...s.bindings, [id]: { ...binding } } })),

      resetBinding: (id) =>
        set((s) => ({ bindings: { ...s.bindings, [id]: { ...SHORTCUT_BY_ID[id].default } } })),

      resetAll: () => set({ bindings: defaultBindings() }),

      setCapturing: (id) => set({ capturingId: id }),
    }),
    {
      name: 'wuqiao-shortcuts',
      partialize: (s) => ({ bindings: s.bindings }),
      merge: (persisted, current) => ({
        ...current,
        bindings: sanitizeBindings((persisted as { bindings?: unknown } | undefined)?.bindings),
        capturingId: null,
      }),
    }
  )
)
