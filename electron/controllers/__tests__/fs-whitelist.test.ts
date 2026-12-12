import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 不真起 Electron：fs-controller 只在通道调用时读 app.isPackaged，模块加载期不碰主进程 API。
// 这里只验「对话框登记目录」与白名单判定口径，不连数据库、不起窗口。
vi.mock('electron', () => ({ app: { isPackaged: false } }))

import {
  rememberUserApprovedDir,
  isUserApprovedPath,
  validateWritablePath,
} from '../../controllers/fs-controller'

describe('用户授权目录登记（isUserApprovedPath）', () => {
  it('登记目录及其子路径放行，未登记的兄弟路径不放行', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-approved-'))
    try {
      rememberUserApprovedDir(root)
      expect(isUserApprovedPath(path.join(root, 'book.epub'))).toBe(true)
      expect(isUserApprovedPath(path.join(os.tmpdir(), 'wuqiao-other-dir', 'x.md'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('validateWritablePath —— 渲染侧唯一可写白名单', () => {
  it('临时目录内的已存在路径放行；未授权的家目录路径拒绝', () => {
    const inside = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-wl-'))
    try {
      expect(validateWritablePath(path.join(inside, 'draft.md'))).toBeNull()
    } finally {
      rmSync(inside, { recursive: true, force: true })
    }
    const outside = path.join(os.homedir(), `wuqiao-no-approv-${Date.now()}`, 'x.md')
    expect(validateWritablePath(outside)).not.toBeNull()
  })
})
