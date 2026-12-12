import { useState, useEffect, useRef, useCallback } from 'react'
import { Lock, LogIn } from 'lucide-react'
import { useLockStore } from '../stores/lock-store'
import { Input } from './ui/Input'
import { Button } from './ui/Button'
import { useCompositionGuard } from './panels/agent/input-composition'
import { cn } from '../lib/utils'

/**
 * LockScreen — 全屏锁屏遮罩
 *
 * 显示 WuQiao logo + "已锁定" + 密码输入框
 * 错误时抖动 + 剩余次数提示
 * 冷却时显示倒计时
 */
export default function LockScreen() {
  const tryUnlock = useLockStore((s) => s.tryUnlock)
  const cooldownUntil = useLockStore((s) => s.cooldownUntil)

  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [shaking, setShaking] = useState(false)
  const [loading, setLoading] = useState(false)
  const [cooldownLeft, setCooldownLeft] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  /* 中文输入法组词时按回车是上屏选词，不是提交解锁（见 input-composition.ts） */
  const guard = useCompositionGuard()

  // 自动聚焦输入框
  useEffect(() => {
    const timer = setTimeout(() => {
      inputRef.current?.focus()
    }, 100)
    return () => clearTimeout(timer)
  }, [])

  // 冷却倒计时
  useEffect(() => {
    if (!cooldownUntil) {
      setCooldownLeft(0) // eslint-disable-line react-hooks/set-state-in-effect
      return
    }

    const update = () => {
      const left = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000))
      setCooldownLeft(left)
      if (left <= 0) return
    }
    update()
    const interval = setInterval(update, 500)
    return () => clearInterval(interval)
  }, [cooldownUntil])

  const isInCooldown = cooldownLeft > 0

  // 抖动动画
  const triggerShake = useCallback(() => {
    setShaking(true)
    setTimeout(() => setShaking(false), 500)
  }, [])

  const handleSubmit = useCallback(async () => {
    if (isInCooldown || !password.trim() || loading) return

    setLoading(true)
    setError('')

    const result = await tryUnlock(password)
    if (!result.success) {
      setError(result.message || '密码错误')
      triggerShake()
      setPassword('')
      // 重新聚焦
      setTimeout(() => inputRef.current?.focus(), 50)
    }
    setLoading(false)
  }, [password, isInCooldown, loading, tryUnlock, triggerShake])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        if (guard.isGuarded(e)) return
        handleSubmit()
      }
      /* 焦点陷阱：锁定后 Tab 不能跑到遮罩下面的工作台控件上。
       * 遮罩只是视觉挡住，DOM 仍然在，键盘用户能 Tab 到底层按钮直接操作。 */
      if (e.key === 'Tab') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    },
    [handleSubmit, guard],
  )

  return (
    <div
      data-lock-screen
      role="dialog"
      aria-modal="true"
      aria-label="无巧已锁定"
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      style={{
        backgroundColor: 'var(--color-bg)',
      }}
    >
      {/* 中心卡片 */}
      <div
        className={cn(
          'flex flex-col items-center gap-6 px-10 py-10 rounded-2xl w-[360px]',
          shaking && 'animate-[lock-shake_0.5s_ease-in-out]',
        )}
        style={{
          backgroundColor: 'var(--color-panel)',
          border: '1px solid var(--color-border)',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        {/* Logo */}
        <div
          className="flex items-center gap-2.5 select-none"
        >
          <div
            className="flex items-center justify-center w-12 h-12 rounded-xl"
            style={{
              background: 'var(--color-text-primary)',
              color: 'var(--color-bg)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <Lock size={24} />
          </div>
          <span
            className="text-2xl font-bold tracking-tight"
            style={{ fontSize: '1.75rem', color: 'var(--color-text-primary)' }}
          >
            无巧
          </span>
        </div>

        {/* 标题 */}
        <div className="text-center">
          <h2
            className="ui-body font-semibold mb-1"
            style={{ color: 'var(--color-text)' }}
          >
            无巧已锁定
          </h2>
          <p
            className="ui-label"
            style={{ color: 'var(--color-text-muted)' }}
          >
            请输入密码以继续写作
          </p>
        </div>

        {/* 密码输入 */}
        <div className="w-full space-y-2">
          <Input
            ref={inputRef}
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
              if (error) setError('')
            }}
            placeholder={isInCooldown ? `冷却中... ${cooldownLeft}s` : '输入锁屏密码'}
            disabled={isInCooldown || loading}
            className="h-9 ui-body"
            autoFocus
            {...guard.compositionHandlers}
          />

          {/* 错误提示 */}
          {error && (
            <p
              className="ui-label px-1 animate-fade-in"
              style={{ color: 'var(--color-error)' }}
            >
              {error}
            </p>
          )}
        </div>

        {/* 解锁按钮 */}
        <Button
          variant="outline"
          className="w-full h-9"
          onClick={handleSubmit}
          disabled={isInCooldown || !password.trim() || loading}
        >
          <LogIn size={14} />
          {isInCooldown ? `请等待 ${cooldownLeft}s` : loading ? '验证中...' : '解锁'}
        </Button>
      </div>

      {/* CSS keyframes for shake animation */}
      <style>{`
        @keyframes lock-shake {
          0%, 100% { transform: translateX(0); }
          10% { transform: translateX(-8px); }
          20% { transform: translateX(8px); }
          30% { transform: translateX(-6px); }
          40% { transform: translateX(6px); }
          50% { transform: translateX(-4px); }
          60% { transform: translateX(4px); }
          70% { transform: translateX(-2px); }
          80% { transform: translateX(2px); }
          90% { transform: translateX(-1px); }
        }
      `}</style>
    </div>
  )
}


