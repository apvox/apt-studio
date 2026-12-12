/**
 * quick-punct.tsx — 快捷标点插入面板
 *
 * 底部浮动工具栏，一键插入网文常用中文标点。
 */

import { useState } from 'react'

const QUICK_PUNCTS = [
  { label: '……', char: '……' },
  { label: '——', char: '——' },
  { label: '「」', char: '「」', cursorOffset: -1 },
  { label: '『』', char: '『』', cursorOffset: -1 },
  { label: '【】', char: '【】', cursorOffset: -1 },
  { label: '（' , char: '（' },
  { label: '）' , char: '）' },
  { label: '～' , char: '～' },
  { label: '·' , char: '·' },
  { label: '《》', char: '《》', cursorOffset: -1 },
  { label: '…' , char: '…' },
  { label: '：' , char: '：' },
]

export interface QuickPunctBarProps {
  onInsert: (text: string, cursorOffset?: number) => void
  visible?: boolean
}

export default function QuickPunctBar({ onInsert, visible = true }: QuickPunctBarProps) {
  const [collapsed, setCollapsed] = useState(false)

  if (!visible) return null

  return (
    <div
      className="flex items-center gap-0.5 px-2 py-1 select-none"
      style={{
        backgroundColor: 'var(--color-statusbar)',
        borderTop: '1px solid var(--color-border)',
      }}
    >
      <button
        className="ui-caption px-1 py-0.5 rounded opacity-40 hover:opacity-100"
        style={{ color: 'var(--color-text-muted)' }}
        onClick={() => setCollapsed(!collapsed)}
        title="快捷标点"
      >
        {collapsed ? '…' : '✕'}
      </button>

      {!collapsed && (
        <div className="flex items-center gap-0.5">
          {QUICK_PUNCTS.map(p => (
            <button
              key={p.label}
              className="px-1.5 py-0.5 rounded ui-label transition-colors hover:bg-[var(--color-hover)]"
              style={{ color: 'var(--color-text-secondary)', fontFamily: 'monospace' }}
              onClick={() => onInsert(p.char, p.cursorOffset)}
              title={`插入 ${p.label}`}
            >
              {p.char}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}


