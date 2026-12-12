import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { moveDirToTrash, type TrashDirent, type TrashFsImpl } from '../book-trash'

/** 假 fs：只记录调用、按队列抛错，不碰真实磁盘 */
class FakeFs implements TrashFsImpl {
  renames: Array<{ from: string; to: string }> = []
  mkdirs: string[] = []
  rmdirs: string[] = []
  chmods: string[] = []
  /** 只有目标目录下有子项；进入子目录后读出来是空的（对齐真实 fs） */
  targetDir = ''
  /** 整目录 rename 是否抛 EPERM；子项 rename 不受此标志影响 */
  renameWholeDirThrows = false
  /** rename 失败队列：null 表示这次成功；空队列时按标志决定 */
  renameErrors: Array<Error | null> = []
  children: TrashDirent[] = []

  renameSync(from: string, to: string): void {
    this.renames.push({ from, to })
    const queued = this.renameErrors.shift()
    if (queued) throw queued
    if (this.renameWholeDirThrows && from === this.targetDir) {
      throw new Error('EPERM: operation not permitted, rename')
    }
  }

  mkdirSync(dir: string): void {
    this.mkdirs.push(dir)
  }

  rmdirSync(dir: string): void {
    this.rmdirs.push(dir)
  }

  readdirSync(dir: string): TrashDirent[] {
    return dir === this.targetDir ? this.children : []
  }

  chmodSync(p: string): void {
    this.chmods.push(p)
  }
}

const EPERM = () => new Error('EPERM: operation not permitted, rename')
const noopSleep = async (): Promise<void> => { /* 测试不真等 */ }

describe('moveDirToTrash：整目录 rename 重试', () => {
  it('前两次 EPERM、第三次成功：按退避表 sleep，rename 模式一次搬走', async () => {
    const fsImpl = new FakeFs()
    fsImpl.renameErrors = [EPERM(), EPERM()]
    const sleeps: number[] = []
    const sleep = async (ms: number): Promise<void> => { sleeps.push(ms) }

    const result = await moveDirToTrash({
      target: '/lib/空的',
      trashTarget: '/lib/.wuqiao-trash/2026-12-06 12-19-00-空的',
      fsImpl,
      sleep,
      retryDelays: [300, 600, 1200, 2400, 4000],
    })

    expect(result.ok).toBe(true)
    expect(result.mode).toBe('rename')
    expect(result.failedItems).toEqual([])
    // 前两次失败各等一次：300 / 600，第三次尝试成功不再 sleep
    expect(sleeps).toEqual([300, 600])
    expect(fsImpl.renames).toHaveLength(3)
    expect(fsImpl.rmdirs).toEqual([])
  })

  it('退避重试前补清顶层目录只读位，首遍整树 chmod 走一遍', async () => {
    const fsImpl = new FakeFs()
    await moveDirToTrash({
      target: '/lib/空的',
      trashTarget: '/lib/.wuqiao-trash/x-空的',
      fsImpl,
      sleep: noopSleep,
      retryDelays: [],
    })
    expect(fsImpl.chmods).toContain('/lib/空的')
  })
})

describe('moveDirToTrash：整目录失败后的逐项兜底', () => {
  it('子项全部可搬：逐项 rename 后 rmdir 空壳，mode=per-item', async () => {
    const fsImpl = new FakeFs()
    fsImpl.targetDir = '/lib/空的'
    fsImpl.renameWholeDirThrows = true
    fsImpl.children = [
      { name: '第1章.md', isDirectory: () => false },
      { name: '章节内容', isDirectory: () => true },
      { name: '第2章.md', isDirectory: () => false },
    ]

    const result = await moveDirToTrash({
      target: '/lib/空的',
      trashTarget: '/lib/.wuqiao-trash/x-空的',
      fsImpl,
      sleep: noopSleep,
      retryDelays: [],
    })

    expect(result.ok).toBe(true)
    expect(result.mode).toBe('per-item')
    expect(result.failedItems).toEqual([])
    // 三个子项都进了回收站目录
    const moved = fsImpl.renames.map((r) => r.to)
    const trash = '/lib/.wuqiao-trash/x-空的'
    expect(moved).toContain(path.join(trash, '第1章.md'))
    expect(moved).toContain(path.join(trash, '章节内容'))
    expect(moved).toContain(path.join(trash, '第2章.md'))
    expect(fsImpl.rmdirs).toEqual(['/lib/空的'])
  })

  it('一个子项卡住：其余已搬走的回滚回原目录，failedItems 回传具体子项名，不报删掉了', async () => {
    const fsImpl = new FakeFs()
    fsImpl.targetDir = '/lib/空的'
    fsImpl.renameWholeDirThrows = true
    fsImpl.children = [
      { name: '第1章.md', isDirectory: () => false },
      { name: 'lancedb', isDirectory: () => true },
      { name: '第2章.md', isDirectory: () => false },
    ]
    // 只让 lancedb 这个子项搬不动，其余正常搬走
    const baseRename = fsImpl.renameSync.bind(fsImpl)
    fsImpl.renameSync = (from: string, to: string): void => {
      baseRename(from, to)
      if (from.endsWith('lancedb')) throw EPERM()
    }

    const result = await moveDirToTrash({
      target: '/lib/空的',
      trashTarget: '/lib/.wuqiao-trash/x-空的',
      fsImpl,
      sleep: noopSleep,
      retryDelays: [],
    })

    expect(result.ok).toBe(false)
    expect(result.mode).toBe('failed')
    expect(result.failedItems).toEqual(['lancedb'])
    expect(fsImpl.rmdirs).toEqual([])
    // 已搬走的两章被搬回原目录：书保持完整，不能留一个半搬的目录
    const movedBack = fsImpl.renames.map((r) => r.to)
    expect(movedBack).toContain(path.join('/lib/空的', '第1章.md'))
    expect(movedBack).toContain(path.join('/lib/空的', '第2章.md'))
  })

  it('子项全搬走但空壳 rmdir 失败：同样回滚子项，不把书留成空目录', async () => {
    const fsImpl = new FakeFs()
    fsImpl.targetDir = '/lib/空的'
    fsImpl.renameWholeDirThrows = true
    fsImpl.children = [{ name: '第1章.md', isDirectory: () => false }]
    fsImpl.rmdirSync = (): void => {
      throw new Error('EPERM: operation not permitted, rmdir')
    }

    const result = await moveDirToTrash({
      target: '/lib/空的',
      trashTarget: '/lib/.wuqiao-trash/x-空的',
      fsImpl,
      sleep: noopSleep,
      retryDelays: [],
    })

    expect(result.ok).toBe(false)
    expect(result.mode).toBe('failed')
    expect(fsImpl.renames.map((r) => r.to)).toContain(path.join('/lib/空的', '第1章.md'))
  })
})
