import { describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 同 fs-whitelist.test.ts：模块加载期不碰 Electron 主进程 API。
vi.mock('electron', () => ({ app: { isPackaged: false } }))

import { clearReadonlyTarget } from '../fs-controller'

const isReadonly = (file: string) => (statSync(file).mode & 0o222) === 0

describe('旧定稿锁遗留下来的只读章节', () => {
  it('写盘前自动清掉只读位，旧书不会卡在保存失败', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-clear-readonly-'))
    const file = path.join(dir, '第3章.md')
    try {
      writeFileSync(file, '旧稿', 'utf8')
      chmodSync(file, 0o444)
      expect(isReadonly(file)).toBe(true)

      await clearReadonlyTarget(file)

      expect(isReadonly(file)).toBe(false)
      expect(statSync(file).size).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('文件不存在时不报错：首次保存是正常路径', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-clear-readonly-'))
    try {
      await expect(clearReadonlyTarget(path.join(dir, '还不存在.md'))).resolves.toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
