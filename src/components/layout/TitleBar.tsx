import { useEffect } from 'react'
import { Settings, Lock, Maximize2 } from 'lucide-react'

import { useThemeStore } from '../../stores/theme-store'
import { useEditorStore } from '../../stores/editor-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useLockStore } from '../../stores/lock-store'
import ThemeMenu from './ThemeMenu'
import WindowControls from './WindowControls'
import { TOOL_BUTTON_SIZE, TOOL_ICON_SIZE, TOOL_ICON_STROKE, MAC_LEFT_PADDING } from './titlebar-constants'
import { useShortcutStore } from '../../stores/shortcut-store'
import { formatKeys } from '../../shared/shortcut-map'

/** 检测是否为 macOS */
const isMac = navigator.userAgent.includes('Mac')

/** 未保存小圆点：尺寸、光晕与脉冲动画集中在这一处，页签脏标记复用同一组值 */
const DIRTY_DOT_STYLE: React.CSSProperties = {
  display: 'inline-block',
  width: 6,
  height: 6,
  borderRadius: '50%',
  backgroundColor: 'var(--color-warning, #f59e0b)',
  flexShrink: 0,
  boxShadow: '0 0 4px var(--color-warning, #f59e0b)',
  animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
}

/**
 * 标题栏组件 — JetBrains 风格：36px 高，含缩放控制。
 *
 * 左侧：书印「无巧」（兼做回主页按钮）+ 未保存小圆点；右侧：锁屏 / 专注 / 主题 / 设置 / 窗口控制。
 * 背景分段铺色、落地页底色等细节由下方注释与 CSS 变量配合完成，本层只负责挂节点和事件。
 */
export default function TitleBar() {
  /* 整店订阅 → selector。只有 theme 是值，其余是 action。 */
  const stepZoomIn = useThemeStore(s => s.stepZoomIn)
  const stepZoomOut = useThemeStore(s => s.stepZoomOut)
  const resetZoom = useThemeStore(s => s.resetZoom)
  const hasDirty = useEditorStore((s) => s.tabs.some((t) => t.dirty))
  const hasPassword = useLockStore((s) => s.hasPassword)
  const lock = useLockStore((s) => s.lock)
  const lockKeys = useShortcutStore((s) => s.bindings.lockScreen)
  const focusKeys = useShortcutStore((s) => s.bindings.focusMode)
  const hasEntered = useLayoutStore((s) => s.hasEntered)
  const openDialog = useLayoutStore(s => s.openDialog)
  const focusMode = useLayoutStore(s => s.focusMode)
  const switchFocusMode = useLayoutStore(s => s.switchFocusMode)

  /** 回主页：只切显示，不关项目——主页的「继续创作」依赖当前项目。 */
  const home = () => useLayoutStore.getState().setEntered(false)

  // 缩放三档快捷键挂在 window 上：加减号步进、0 回默认；修饰键 Cmd 与 Ctrl 都认
  useEffect(() => {
    const routes: Record<string, () => void> = {
      '=': stepZoomIn,
      '+': stepZoomIn,
      '-': stepZoomOut,
      '0': resetZoom,
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return
      const route = routes[event.key]
      if (!route) return
      event.preventDefault()
      route()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [stepZoomIn, stepZoomOut, resetZoom])

  return (
    <div
      className={`no-select relative flex items-center justify-between${hasEntered ? '' : ' wk-titlebar--home'}`}
      style={{
        height: 'var(--height-titlebar)',
        // 落地页阶段窗口是 frameless + 全透明（BrowserWindow backgroundColor '#00000000'），
        // 标题栏如果也透明，透出来的就是桌面/黑底 —— 深色主题看不出来，
        // 浅色纸主题会在顶部留一条黑带。所以落地页直接铺 --color-bg。
        // 主页再分一次左右（见 landing.css 的 .wk-titlebar--home）：
        //   左 268px 接侧栏、右边接正文，不然顶部就是横贯一条"帽子"。
        // 工作台同理，但栏宽是拖出来的：底色交给 .wq-titlebar-bg 分段铺
        //   （App 里实测三栏宽度写进 --wq-* 变量），这一层保持透明。
        backgroundColor: hasEntered ? 'transparent' : 'var(--color-bg)',
        // 这条底线不能写成 `none`：从封面进主界面会让标题栏高度变 1px，
        // 整页内容往下弹一下——用户看到的就是"进去时那里闪一下白线"。
        // 始终保留 1px，只换颜色，高度恒定；颜色变化走全局过渡，是淡入不是跳。
        borderBottom: hasEntered ? '1px solid var(--color-border)' : '1px solid transparent',
        WebkitAppRegion: 'drag',
      } as React.CSSProperties}
    >
      {hasEntered && (
        /* 背景层：活动栏 / 侧栏 / 正文 / 助手，四段各接自己下面那一列 */
        <div className="wq-titlebar-bg" aria-hidden>
          <i className="wq-tb-rail" />
          <i className="wq-tb-side" />
          <i className="wq-tb-main" />
          <i className="wq-tb-agent" />
        </div>
      )}
      {/* 左侧书印「无巧」，兼做回主页按钮；进入工作台后才出现。 */}
      {/* paddingLeft 在 Windows 上为 0，让书印格（46px）压在活动栏上：
          印章在 46px 内居中，名字从 56px 起，两段底色由此分开。 */}
      <div className="flex items-center gap-2 flex-shrink-0 min-w-0" style={{ paddingLeft: isMac ? MAC_LEFT_PADDING : 0 }}>
        {/* 书印「无巧」只在工作台出现。主页左栏已有品牌，标题栏再摆一次
            会让同一个名字在左上角出现两遍。 */}
        {hasEntered && (
          <button
            className="wq-brand"
            title="回主页"
            onClick={home}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            <span className="wq-brand-slot" aria-hidden>
              <span className="wq-brand-seal">无</span>
            </span>
            <span className="wq-brand-name">无巧</span>
          </button>
        )}
        {/* 未保存的小圆点放在名字右边：放最左边会把书印往右顶 14px，
            印章就压到活动栏与侧栏的分界上。 */}
        {hasDirty && <span title="有未保存的修改" style={DIRTY_DOT_STYLE} />}
        {/* 书名不在这里：编辑区侧栏顶部已有书名，标题栏只留书印做回主页。 */}
      </div>

      {/* 右侧控件区 */}
      <div
        className="flex items-center gap-0.5 flex-shrink-0 pr-0"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {/* 锁屏 */}
        {hasPassword && (
          <button onClick={lock} title={`锁定屏幕 (${formatKeys(lockKeys)})`} className="icon-btn" style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE }}>
            <Lock size={TOOL_ICON_SIZE} strokeWidth={TOOL_ICON_STROKE} />
          </button>
        )}
        {/* 专注模式只作用于编辑区；主页上点它会把左右栏藏起来、正文空白。 */}
        {hasEntered && (
          <button onClick={switchFocusMode} title={`专注模式 ${focusMode ? '(已开启)' : ''} (${formatKeys(focusKeys)})`} className="icon-btn" style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE, color: focusMode ? 'var(--color-accent)' : undefined }}>
            <Maximize2 size={TOOL_ICON_SIZE} strokeWidth={TOOL_ICON_STROKE} />
          </button>
        )}
        <ThemeMenu />
        {/* 设置只在工作台出现。书架是挑书的地方，字体/模型/代理不在这里改；
            两个入口相隔整个窗口，只会让人猜哪个才是真设置。 */}
        {hasEntered && (
          <button onClick={() => openDialog('settings')} title="设置" className="icon-btn" style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE }}>
            <Settings size={TOOL_ICON_SIZE} strokeWidth={TOOL_ICON_STROKE} />
          </button>
        )}
        {/* 窗口控制：macOS 由系统接管，整组不渲染 */}
        {!isMac && <WindowControls />}
      </div>
    </div>
  )
}
