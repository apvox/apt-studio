/**
 * PermissionControl — 输入框工具栏里的权限档位控件
 *
 * 触发条结构：盾牌图标 + 箭头；图标位不缩，箭头带 0.12s 旋转过渡，展开时旋转 180°。
 * 档位名只留在 title 和下拉菜单里。
 * 三档用三个盾牌区分（无盾 / 盾 / 警告盾），颜色沿用 modeColor。
 * 文字会让底部那一行挤（`+` / 权限 / 模型名 / 发送 四件并排），
 *    同一行里只有模型名必须读全文。
 */
import { useState, useRef } from 'react'
import { ChevronDown, Check } from 'lucide-react'
import { useAgentStore } from '../../../stores/agent-store'
import { PERMISSION_ORDER, getPreset, type PermissionMode } from './permission-presets'
import { PermissionGlyph } from './PermissionGlyph'
import { useOutsideClick } from '../../../hooks/useOutsideClick'

/** 三档的语义色——只读是中性、工作区是正常、完全权限给警告色（它确实危险）
 *  图标（PermissionGlyph）+ 颜色一起承担"危险程度"，
 *  两个信号冗余但值得（16px 的盾在深色底上，形状差异不够快）。 */
function modeColor(mode: PermissionMode): string {
  switch (mode) {
    case 'read-only': return 'var(--color-text-muted)'
    case 'workspace-write': return 'var(--color-text-secondary)'
    case 'danger-full-access': return '#dd8629'
  }
}

export default function PermissionControl() {
  const getActiveConversation = useAgentStore(s => s.getActiveConversation)
  const globalMode = useAgentStore(s => s.globalPermissionMode)
  const applyPermissionMode = useAgentStore(s => s.applyPermissionMode)
  const conv = getActiveConversation()

  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState({ left: 0, top: 0 })
  // 待确认的档位（选「完全权限」要先确认——确认文案见 preset.confirm）
  const [pendingConfirm, setPendingConfirm] = useState<PermissionMode | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useOutsideClick(ref, () => { setOpen(false); setPendingConfirm(null) }, open)

  const mode: PermissionMode = conv?.permissionMode ?? globalMode
  const preset = getPreset(mode)
  const err = conv?.permissionError

  const choose = async (m: PermissionMode) => {
    const p = getPreset(m)
    // 选「完全权限」需要确认风险；直接命令行切换档位才不经过确认。
    // 这里走的是可见选项，所以要有确认。
    if (p.confirm) { setPendingConfirm(m); return }
    setOpen(false)
    await applyPermissionMode(getActiveConversation()?.id ?? '', m)
  }

  return (
    <div ref={ref} className="relative" style={{ flex: '0 1 auto', minWidth: 0 }}>
      <button
        onClick={() => {
          const r = ref.current?.getBoundingClientRect()
          setMenuPos(r ? { left: r.left, top: r.top } : { left: 0, top: 0 })
          setOpen(v => !v)
          setPendingConfirm(null)
        }}
        title={err ? `权限档位下发失败：${err}` : `${preset.label}——${preset.description}`}
        className="flex items-center gap-1 py-1 px-1.5 rounded-xl ui-body min-w-0 transition-colors"
        style={{
          color: err ? 'var(--color-error, #ef4444)' : modeColor(mode),
          backgroundColor: 'transparent',
        }}
        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
      >
        {/* 触发条只放盾牌与箭头；档位名放在 title 和下拉菜单里，
            底部一行已有权限、模型、发送三件，再写字会挤。 */}
        <PermissionGlyph mode={mode} size={16} className="flex-none" />
        {/* 箭头：收起朝下，展开旋转 180° */}
        <ChevronDown
          size={12}
          strokeWidth={1.6}
          className="flex-none"
          style={{ color: 'var(--color-text-muted)', transition: 'transform .12s', transform: open ? 'rotate(180deg)' : 'none' }}
        />
      </button>

      {open && (
        <div
          className="fixed z-[9999] py-1.5 rounded-xl"
          style={{
            /* 240 → 300：三档的说明都是整句中文，240px 里每行只剩五六个字，
               既挤又断得难看（作者：「字都挤在一起…解释超过气泡都被截断了」）。
               300px + 放宽行高之后，一句说明两行内读完。 */
            width: 300,
            /* 菜单不越界：定位在触发按钮左缘，钳到视口内 */
            maxWidth: 'calc(100vw - 16px)',
            boxSizing: 'border-box',
            left: Math.min(Math.max(8, menuPos.left), Math.max(8, window.innerWidth - 300 - 12)),
            bottom: window.innerHeight - menuPos.top + 8,
            backgroundColor: 'var(--color-sidebar)',
            border: '1px solid var(--color-border)',
            boxShadow: '0 16px 40px -12px rgba(0,0,0,0.45), 0 1px 0 rgba(255,255,255,0.03) inset',
            overflow: 'hidden',
          }}
        >
          {pendingConfirm ? (
            /* 风险确认（文案见 preset.confirm） */
            <div className="px-3.5 py-3">
              <div className="ui-body font-medium mb-1.5" style={{ color: '#dd8629' }}>
                {getPreset(pendingConfirm).confirm}
              </div>
              <div className="ui-caption mb-3" style={{ color: 'var(--color-text-secondary)', lineHeight: 1.7 }}>
                之后改文件、跑命令、访问工作区外的目录都不再询问，直接执行。
              </div>
              <div className="flex items-center gap-2 justify-end">
                <button
                  onClick={() => setPendingConfirm(null)}
                  className="px-3 rounded-lg ui-caption"
                  style={{ height: 28, border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}
                >取消</button>
                <button
                  onClick={async () => { const m = pendingConfirm; setPendingConfirm(null); setOpen(false); if (m) await applyPermissionMode(getActiveConversation()?.id ?? '', m) }}
                  className="px-3 rounded-lg ui-caption font-medium"
                  style={{ height: 28, backgroundColor: '#dd8629', color: '#fff' }}
                >确认启用</button>
              </div>
            </div>
          ) : (
            <>
              <div className="px-3.5 pt-1 pb-1.5 ui-caption" style={{ color: 'var(--color-text-muted)', fontSize: 10.5, letterSpacing: '0.06em' }}>
                权限档位
              </div>
              <div className="px-1.5">
                {PERMISSION_ORDER.map(m => {
                  const p = getPreset(m)
                  const active = m === mode
                  return (
                    <button
                      key={m}
                      onClick={() => void choose(m)}
                      className="w-full text-left rounded-lg transition-colors"
                      style={{
                        display: 'block',
                        padding: '9px 10px',
                        marginBottom: 2,
                        backgroundColor: active ? 'var(--color-hover)' : 'transparent',
                      }}
                      onMouseEnter={e => { if (!active) e.currentTarget.style.backgroundColor = 'var(--color-hover)' }}
                      onMouseLeave={e => { if (!active) e.currentTarget.style.backgroundColor = 'transparent' }}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="ui-body" style={{ color: modeColor(m), fontWeight: active ? 600 : 400 }}>{p.label}</span>
                        {active && <Check size={12} strokeWidth={2.5} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />}
                      </span>
                      <span
                        className="block ui-caption mt-1"
                        style={{ color: 'var(--color-text-muted)', lineHeight: 1.65, overflowWrap: 'break-word' }}
                      >
                        {p.description}
                      </span>
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
