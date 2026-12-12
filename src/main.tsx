import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { flushBeforeClose } from './services/close-guard'
import { host } from './services/ipc-client'
import { traceMark } from './services/startup-trace'

// 模块体第一句可执行处：测量期记一条，关闭时为空操作
traceMark('renderer:module-start')

/**
 * 关窗前的最后一次落盘握手。
 * 主进程在真正关窗前会先发 `app:before-close`：把 800ms 防抖里还没落盘的正文写出去，
 * 主进程收到确认后才真正关闭。
 */
function registerBeforeCloseFlush(): void {
  host.on('app:before-close', () => { void flushBeforeClose() })
}

registerBeforeCloseFlush()

traceMark('renderer:render-called')
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
