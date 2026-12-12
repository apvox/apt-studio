/**
 * ThemeMenu — 标题栏右侧的主题按钮 + 弹层菜单。
 *
 * 结构：外层 relative 定位；点按钮开合菜单；菜单打开时铺一层全屏透明遮罩，
 * 接住目标之外的点击把菜单关掉。主题元数据（顺序 / 名 / 色 / 图标）全部来自 theme-store，
 * 这里不再本地维护第二份颜色表。
 */
import { useState } from 'react'
import { Sun } from 'lucide-react'

import {
  useThemeStore,
  THEME_ORDER,
  THEME_NAMES,
  THEME_COLORS,
  THEME_ICONS,
} from '../../stores/theme-store'
import { TOOL_BUTTON_SIZE, TOOL_ICON_SIZE, TOOL_ICON_STROKE } from './titlebar-constants'

export default function ThemeMenu() {
  const theme = useThemeStore(s => s.theme)
  const applyTheme = useThemeStore(s => s.applyTheme)
  const [showMenu, setShowMenu] = useState(false)

  const ThemeIcon = THEME_ICONS[theme] || Sun

  return (
    <div className="relative">
      <button
        onClick={() => setShowMenu(v => !v)}
        title={`主题切换 - ${THEME_NAMES[theme]}`}
        className="icon-btn"
        style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE }}
      >
        <ThemeIcon size={TOOL_ICON_SIZE} strokeWidth={TOOL_ICON_STROKE} />
      </button>

      {showMenu && (
        <>
          <div className="fixed inset-0 z-[9989]" onClick={() => setShowMenu(false)} />
          <div
            className="absolute right-0 top-full mt-2 w-32 rounded-xl shadow-lg overflow-hidden z-[9990]"
            style={{
              backgroundColor: 'var(--color-panel)',
              border: '1px solid var(--color-border)',
            }}
          >
            {THEME_ORDER.map((t) => (
              <button
                key={t}
                onClick={() => {
                  applyTheme(t)
                  setShowMenu(false)
                }}
                className="w-full px-3 py-1.5 text-left ui-label transition-colors flex items-center gap-2"
                style={{
                  color: theme === t ? 'var(--color-accent)' : 'var(--color-text)',
                  backgroundColor: theme === t ? 'var(--color-hover)' : 'transparent',
                }}
              >
                {/* 色点：颜色表唯一来源 THEME_COLORS，不再用嵌套三元兜底 */}
                <div
                  className="w-3 h-3 rounded-full"
                  style={{ backgroundColor: THEME_COLORS[t] }}
                />
                {THEME_NAMES[t]}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
