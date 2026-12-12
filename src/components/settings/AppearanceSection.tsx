import { Check } from 'lucide-react'
import { useThemeStore, THEME_ORDER, THEME_NAMES, THEME_COLORS, THEME_IS_DARK } from '../../stores/theme-store'
import { Label } from '../ui/Label'
import { Switch } from '../ui/Switch'

/* 主题元数据只有 theme-store.ts 一处来源：顺序、名称、配色与明暗判定都从那里读。
 *   新增主题只需在那一张表上补齐，四张 Record 少一项 tsc 就会报错。 */
export function AppearanceSection() {
  const theme = useThemeStore(s => s.theme)
  const applyTheme = useThemeStore(s => s.applyTheme)
  const motion = useThemeStore(s => s.motion)
  const applyMotion = useThemeStore(s => s.applyMotion)

  return (
    <div className="wq-sf-form" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      {/* 主题卡画成迷你界面预览（窗点 + 侧栏 + 主区 + 名字行）：
          色块只能看出主色，预览卡能看出这套主题的明暗与层次是否符合预期。 */}
      <div>
        <Label className="ui-label mb-2 block">主题</Label>
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          {THEME_ORDER.map((t) => {
            const active = theme === t
            // 查表，不写 t === 'dark' || t === 'night-ink' 这种条件链——
            //   一张平行于 theme-store 的硬编码表：加主题时那四张 Record<Theme,…> 会 tsc 报错，
            //   这一句不会，会静默把新主题当浅色。查表则必然报错。
            const isDark = THEME_IS_DARK[t]
            const base = THEME_COLORS[t]
            const bar = isDark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.12)'
            const text = isDark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.75)'
            return (
              <button
                key={t}
                onClick={() => applyTheme(t)}
                className="relative overflow-hidden rounded-lg text-left transition-all duration-150 hover:-translate-y-0.5"
                style={{
                  backgroundColor: 'var(--color-panel)',
                  border: active ? '1.5px solid var(--color-accent)' : '0.5px solid var(--color-border)',
                  boxShadow: active ? '0 2px 8px rgba(0,0,0,0.18)' : 'none',
                }}
              >
                <div className="p-1.5 pb-1" style={{ backgroundColor: base }}>
                  <div className="flex items-center gap-0.5 mb-1">
                    <span className="w-1 h-1 rounded-full" style={{ backgroundColor: '#ef4444' }} />
                    <span className="w-1 h-1 rounded-full" style={{ backgroundColor: '#eab308' }} />
                    <span className="w-1 h-1 rounded-full" style={{ backgroundColor: '#22c55e' }} />
                    <div className="flex-1 h-1 rounded-sm ml-1" style={{ backgroundColor: bar }} />
                  </div>
                  <div className="flex gap-1">
                    <div className="w-1/5 h-4 rounded-sm flex-shrink-0" style={{ backgroundColor: bar }} />
                    <div className="flex-1 space-y-0.5 pt-0.5">
                      <div className="h-1 w-full rounded-sm" style={{ backgroundColor: text, opacity: 0.9 }} />
                      <div className="h-1 w-3/4 rounded-sm" style={{ backgroundColor: text, opacity: 0.6 }} />
                      <div className="h-1 w-5/6 rounded-sm" style={{ backgroundColor: text, opacity: 0.45 }} />
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between px-1.5 py-1">
                  <span className="ui-caption truncate" title={THEME_NAMES[t]} style={{ color: 'var(--color-text)' }}>{THEME_NAMES[t]}</span>
                  {active && <Check size={11} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {/* 界面动效：应用自己的开关，默认开。
          不读系统 reduced-motion —— 那套在本机上恒为 true，会让动效永远看不见。 */}
      <div style={{ marginTop: 22, maxWidth: 420 }}>
        <div className="flex items-center justify-between gap-3">
          <Label className="ui-label">界面动效</Label>
          <Switch on={motion} onFlip={applyMotion} aria-label="界面动效" />
        </div>
        <p className="ui-caption" style={{ marginTop: 5 }}>
          关闭后主题切换、页面进场、面板和弹窗都直接切换，不做过渡。
        </p>
      </div>
    </div>
  )
}
