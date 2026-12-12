import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * 助手显示名。
 *
 * 这里只保存「界面上怎么称呼它」，不参与模型系统提示词：
 * 名字是作者自己的偏好，换一个名字不该改变写作能力或会话数据。
 * 默认「助手」，留空也回落到「助手」；最多 12 个字符，避免把把手/状态栏撑破。
 */
export const DEFAULT_ASSISTANT_NAME = '助手'
export const ASSISTANT_NAME_MAX = 12

/** 清洗用户输入：去首尾空白、折叠连续空白、截断到上限；空值回落到默认名。 */
export function normalizeAssistantName(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_ASSISTANT_NAME
  const name = raw.trim().replace(/\s+/g, ' ').slice(0, ASSISTANT_NAME_MAX)
  return name || DEFAULT_ASSISTANT_NAME
}

interface AssistantState {
  name: string
  setName: (name: string) => void
  resetName: () => void
}

export const useAssistantStore = create<AssistantState>()(
  persist(
    set => ({
      name: DEFAULT_ASSISTANT_NAME,
      // 输入过程中保留原文（含空串），只在显示/使用时清洗：
      // 否则用户清空输入框会被立刻填回「助手」，没法重新输入。
      setName: name => set({ name: String(name).slice(0, ASSISTANT_NAME_MAX) }),
      resetName: () => set({ name: DEFAULT_ASSISTANT_NAME }),
    }),
    {
      name: 'wuqiao-assistant',
      partialize: state => ({ name: state.name }),
    }
  )
)

/** React 组件里读当前显示名；名字变化会触发重渲染。 */
export function useAssistantName(): string {
  return normalizeAssistantName(useAssistantStore(state => state.name))
}

/** 非 React 场景（错误文案、服务层）读当前显示名。 */
export function getAssistantName(): string {
  return normalizeAssistantName(useAssistantStore.getState().name)
}
