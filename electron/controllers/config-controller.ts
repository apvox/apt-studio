/**
 * 全局配置读写，以及书库根目录的选择入口。
 *
 * 主题、字号、自动保存间隔各有唯一持有者，这里只收真正属于全局配置的几项，
 * 不在配置里放第二份副本——排查时才不会先查错地方。
 */
import { app, dialog, net } from 'electron'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  readJsonFile,
  writeJsonFile,
  GLOBAL_CONFIG_PATH,
  DEFAULT_GLOBAL_CONFIG,
  WUQIAO_HOME,
  getBooksRoot,
} from '../utils/config-utils'
import type { GlobalConfig } from '../../src/shared/ipc-channels'
import { restartWuQiaoServeIfRunning } from '../wuqiao-manager'
import type { HandlerTable } from '../ipc/route'

/** wuqiao 子进程只在启动时读一次 env 和 cwd，这两项变了必须重启才生效 */
function needsRestart(before: GlobalConfig, after: GlobalConfig): boolean {
  const proxyChanged = JSON.stringify(before.proxy ?? null) !== JSON.stringify(after.proxy ?? null)
  const booksRootChanged = (before.booksRoot || null) !== (after.booksRoot || null)
  return proxyChanged || booksRootChanged
}

export const configRoutes: HandlerTable = {
  'config:get': async () => readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG),

  'config:set': async ([patch]) => {
    try {
      const before = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
      const after = { ...before, ...patch }
      writeJsonFile(GLOBAL_CONFIG_PATH, after)
      if (needsRestart(before, after)) restartWuQiaoServeIfRunning()
      return { success: true }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },

  'config:get-wuqiao-home': async () => WUQIAO_HOME,

  /**
   * 检查更新。清单格式：{ version, url, notes }，地址来自 config.json 的 updateUrl。
   * 主进程拉取（走 Chromium 网络栈，系统代理/证书都生效），渲染层只拿结果。
   */
  'app:check-update': async () => {
    const current = app.getVersion()
    const cfg = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    const raw = (cfg.updateUrl || '').trim()
    if (!raw) return { ok: false, current, error: '还没有配置更新源' }

    let endpoint: URL
    try {
      endpoint = new URL(raw)
    } catch {
      return { ok: false, current, error: 'updateUrl 不是合法网址' }
    }
    if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') {
      return { ok: false, current, error: '更新源只支持 http / https' }
    }

    try {
      const res = await net.fetch(endpoint.toString(), {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return { ok: false, current, error: `HTTP ${res.status}` }
      const data = (await res.json()) as { version?: unknown; url?: unknown; notes?: unknown }
      const latest = typeof data.version === 'string' ? data.version.trim() : ''
      if (!latest) return { ok: false, current, error: '清单里没有 version 字段' }
      return {
        ok: true,
        current,
        latest,
        notes: typeof data.notes === 'string' ? data.notes : undefined,
        url: typeof data.url === 'string' ? data.url : undefined,
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, current, error: /timed? ?out|abort/i.test(msg) ? '更新源 8 秒内没有响应' : msg }
    }
  },

  /**
   * 选书库根目录。默认在 文档/WuQiao/小说，但不少人放在同步盘或移动硬盘上，
   * 所以只返回选中的路径，写不写进配置由渲染层再调 config:set。
   */
  'books:choose-root': async () => {
    let current = ''
    try {
      current = getBooksRoot()
    } catch {
      current = ''
    }

    const picked = await dialog.showOpenDialog({
      title: '选一个文件夹放你的书',
      defaultPath: current ? path.dirname(current) : undefined,
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '用这个文件夹',
    })
    const dir = picked.filePaths[0]
    if (picked.canceled || !dir) return { canceled: true }

    // 目录里已有别的书也照收，这里只保证目录本身在
    await fsp.mkdir(dir, { recursive: true }).catch(() => {})
    return { canceled: false, path: dir }
  },
}
