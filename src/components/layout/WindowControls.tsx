/**
 * WindowControls — Windows 平台的分隔条 + 最小化 / 最大化 / 关闭三个窗口按钮。
 *
 * macOS 的窗口控制由系统接管，整组不渲染（父级按 isMac 决定是否挂载）。
 * 关闭键悬停变红（#e81123 / 白字），离开后清空内联样式还原。
 */
import { host } from '../../services/ipc-client'
import { TOOL_BUTTON_SIZE } from './titlebar-constants'

export default function WindowControls() {
  return (
    <>
      {/* 分隔 */}
      <div style={{ width: 1, height: 16, background: 'var(--color-border)', margin: '0 4px' }} />
      <button onClick={() => host.send('window:minimize')} title="最小化" className="icon-btn" style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE }}>
        <span style={{ fontSize: 14, lineHeight: 1, marginTop: -1 }}>—</span>
      </button>
      <button onClick={() => host.send('window:maximize')} title="最大化" className="icon-btn" style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE }}>
        <span style={{ fontSize: 9, lineHeight: 1 }}>□</span>
      </button>
      <button
        onClick={() => host.send('window:close')}
        title="关闭"
        className="icon-btn"
        style={{ width: TOOL_BUTTON_SIZE, height: TOOL_BUTTON_SIZE, color: 'var(--color-titlebar-text)' }}
        onMouseEnter={e => { e.currentTarget.style.background = '#e81123'; e.currentTarget.style.color = '#fff' }}
        onMouseLeave={e => { e.currentTarget.style.background = ''; e.currentTarget.style.color = '' }}
      >
        <span style={{ fontSize: 11, lineHeight: 1 }}>✕</span>
      </button>
    </>
  )
}
