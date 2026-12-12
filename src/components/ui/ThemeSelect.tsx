import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Check } from 'lucide-react'

/**
 * 主题化的下拉选择。
 *
 * 为什么不用原生 <select>：它在 Windows 上弹出的候选列表是**系统菜单**，
 * 页面里写 color-scheme: dark 也管不到它——实测候选是白底白字截图）。
 * 与其跟浏览器较劲，不如自己画：按钮 + 绝对定位的列表，颜色全走 --color-*。
 *
 * 键盘：回车/空格开，上下移动，回车选中，Esc 关；点外面也关。
 */
export type ThemeSelectOption = { value: string; label: string }

export default function ThemeSelect({
  value,
  options,
  onChange,
  width = 240,
  height = 44,
  placeholder = '请选择',
  disabled = false,
}: {
  value: string
  options: ThemeSelectOption[]
  onChange: (v: string) => void
  width?: number | string
  height?: number
  placeholder?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  useEffect(() => {
    if (open) setActive(Math.max(0, options.findIndex((o) => o.value === value)))
  }, [open, options, value])

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  return (
    <div ref={rootRef} className="relative flex-none" style={{ width }}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setOpen((v) => !v)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className="w-full flex items-center justify-between gap-2 px-3 text-left"
        style={{
          height,
          borderRadius: 'var(--dsw-radius-md, 12px)',
          backgroundColor: 'var(--color-bg)',
          color: 'var(--color-text)',
          border: '1px solid var(--color-border)',
          opacity: disabled ? 0.5 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer',
          fontSize: 13,
        }}
      >
        <span className="truncate">{current ? current.label : placeholder}</span>
        <ChevronDown size={14} style={{ color: 'var(--color-text-muted)', flex: 'none' }} />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute z-50 mt-1 w-full overflow-auto py-1"
          style={{
            maxHeight: 260,
            borderRadius: 'var(--dsw-radius-md, 12px)',
            backgroundColor: 'var(--color-panel)',
            border: '1px solid var(--color-border)',
            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((i) => Math.min(options.length - 1, i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              const opt = options[active]
              if (opt) pick(opt.value)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setOpen(false)
            }
          }}
          tabIndex={-1}
          ref={listRef}
        >
          {options.map((o, i) => {
            const selected = o.value === value
            return (
              <div
                key={o.value || '__empty'}
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o.value)}
                className="flex items-center gap-2 px-3 py-2 cursor-pointer"
                style={{
                  fontSize: 13,
                  color: 'var(--color-text)',
                  backgroundColor: i === active ? 'var(--color-hover)' : 'transparent',
                }}
              >
                <span style={{ width: 14, flex: 'none' }}>
                  {selected ? <Check size={13} style={{ color: 'var(--color-accent)' }} /> : null}
                </span>
                <span className="truncate">{o.label}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
