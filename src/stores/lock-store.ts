import { create } from 'zustand'
import { host } from '../services/ipc-client'

// ─── 常量 ──────────────────────────────────────────────────────────────────

const MAX_FAILED_ATTEMPTS = 5
const COOLDOWN_DURATION_MS = 30_000

// ─── 类型 ──────────────────────────────────────────────────────────────────

export interface LockState {
  /** 当前是否已锁定 */
  isLocked: boolean
  /** 是否已设置密码 */
  hasPassword: boolean
  /** 自动锁屏时间（分钟），0 表示关闭 */
  autoLockMinutes: number
  /** 连续输错次数 */
  failedAttempts: number
  /** 冷却结束时间戳（毫秒），null 表示不在冷却中 */
  cooldownUntil: number | null

  // ─── 操作 ───────────────────────────────────────────────────────────────

  /** 设置新密码 */
  setPassword: (password: string) => Promise<{ success: boolean; error?: string }>
  /** 修改密码 */
  changePassword: (oldPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
  /** 清除密码 */
  clearPassword: (password: string) => Promise<{ success: boolean; error?: string }>
  /** 锁定屏幕 */
  lock: () => void
  /** 解锁 */
  unlock: () => void
  /** 检查是否已设置密码 */
  checkHasPassword: () => Promise<boolean>
  /** 尝试解锁 */
  tryUnlock: (password: string) => Promise<{ success: boolean; message?: string }>
  /** 加载自动锁屏配置 */
  loadAutoLockMinutes: () => Promise<void>
  /** 设置自动锁屏时间 */
  setAutoLockMinutes: (minutes: number) => Promise<void>
}

// ─── Store ─────────────────────────────────────────────────────────────────

export const useLockStore = create<LockState>()((set, get) => ({
  isLocked: false,
  hasPassword: false,
  autoLockMinutes: 5,
  failedAttempts: 0,
  cooldownUntil: null,

  setPassword: async (password: string) => {
    const result = await host.invoke('lock:set-password', password)
    if (result.success) {
      set({ hasPassword: true })
    }
    return result
  },

  changePassword: async (oldPassword: string, newPassword: string) => {
    const result = await host.invoke('lock:change-password', oldPassword, newPassword)
    return result
  },

  clearPassword: async (password: string) => {
    const result = await host.invoke('lock:clear-password', password)
    if (result.success) {
      set({ hasPassword: false, isLocked: false })
    }
    return result
  },

  lock: () => {
    const { hasPassword } = get()
    if (hasPassword) {
      set({ isLocked: true })
    }
  },

  unlock: () => {
    set({
      isLocked: false,
      failedAttempts: 0,
      cooldownUntil: null,
    })
  },

  checkHasPassword: async () => {
    const hasPassword = await host.invoke('lock:has-password')
    set({ hasPassword })
    return hasPassword
  },

  tryUnlock: async (password: string) => {
    const state = get()

    // 检查是否在冷却期
    const now = Date.now()
    if (state.cooldownUntil && now < state.cooldownUntil) {
      const remaining = Math.ceil((state.cooldownUntil - now) / 1000)
      return { success: false, message: `冷却中，请 ${remaining} 秒后重试` }
    }

    // 清除过期的冷却
    if (state.cooldownUntil && now >= state.cooldownUntil) {
      set({ cooldownUntil: null, failedAttempts: 0 })
    }

    const result = await host.invoke('lock:verify-password', password)

    // 用 get 而不是 await 之前捕获的 state 快照。
    //   原：`state` 是 verifyPassword 进来时取的快照，中间隔了一次 await ipc.invoke。
    //   两次密码输入并发（比如用户狂按回车 / 双击确认）时，两次读到的 failedAttempts
    //   是同一个旧值 → 都算成 1 → 冷却永远等不到触发，次数限制形同虚设。
    const currentAttempts = get().failedAttempts
    if (!result.success) {
      const newAttempts = currentAttempts + 1
      if (newAttempts >= MAX_FAILED_ATTEMPTS) {
        const cooldownUntil = Date.now() + COOLDOWN_DURATION_MS
        set({
          failedAttempts: 0,
          cooldownUntil,
        })
        return {
          success: false,
          message: `连续输错 ${MAX_FAILED_ATTEMPTS} 次，请 ${COOLDOWN_DURATION_MS / 1000} 秒后重试`,
        }
      }
      const remaining = MAX_FAILED_ATTEMPTS - newAttempts
      set({ failedAttempts: newAttempts })
      return {
        success: false,
        message: `密码错误，还剩 ${remaining} 次机会`,
      }
    }

    // 成功
    set({
      isLocked: false,
      failedAttempts: 0,
      cooldownUntil: null,
    })
    return { success: true }
  },

  loadAutoLockMinutes: async () => {
    const minutes = await host.invoke('lock:get-auto-lock-minutes')
    set({ autoLockMinutes: minutes })
  },

  setAutoLockMinutes: async (minutes: number) => {
    await host.invoke('lock:set-auto-lock-minutes', minutes)
    set({ autoLockMinutes: minutes })
  },
}))
