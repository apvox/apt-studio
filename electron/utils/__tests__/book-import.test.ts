import { describe, expect, it, vi } from 'vitest'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// config-utils 顶层 import electron；测试环境没有 Electron 运行时，按现有测试惯例
// 把 electron 垫片 mock 掉（本流程不真正用 app / dialog）。
vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import {
  importStagingDir,
  isImportStagingName,
  importBookDir,
  sweepStaleImportStaging,
} from '../book-import'

function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-import-'))
}

function makeSource(root: string): string {
  const src = path.join(root, '我的小说')
  mkdirSync(path.join(src, '章节内容'), { recursive: true })
  writeFileSync(path.join(src, '章节内容', '第1章.md'), '第一章正文')
  mkdirSync(path.join(src, '小说资料'), { recursive: true })
  writeFileSync(path.join(src, '小说资料', '卷纲.md'), '卷纲内容')
  return src
}

describe('isImportStagingName', () => {
  it('正反例区分暂存目录与普通目录 / 其它点目录', () => {
    expect(isImportStagingName('.importing-lx3k-9f2a')).toBe(true)
    expect(isImportStagingName('.importing-1700000000000-ab12')).toBe(true)
    expect(isImportStagingName('.wuqiao-trash')).toBe(false)
    expect(isImportStagingName('我的小说')).toBe(false)
    expect(isImportStagingName('importing-x')).toBe(false)
  })
})

describe('importBookDir：成功导入', () => {
  it('目标目录内容与源一致，书库根下不留 .importing-* 残留', async () => {
    const root = tempRoot()
    try {
      const booksRoot = path.join(root, '书库')
      mkdirSync(booksRoot, { recursive: true })
      const src = makeSource(root)

      const { target } = await importBookDir({ src, booksRoot, name: '我的小说' })

      expect(existsSync(target)).toBe(true)
      expect(readFileSync(path.join(target, '章节内容', '第1章.md'), 'utf8')).toBe('第一章正文')
      expect(readFileSync(path.join(target, '小说资料', '卷纲.md'), 'utf8')).toBe('卷纲内容')

      const leftovers = readdirSync(booksRoot).filter((n) => n.startsWith('.importing-'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('afterCopy 抛错：目标不存在、暂存清掉，错误原样抛出', async () => {
    const root = tempRoot()
    try {
      const booksRoot = path.join(root, '书库')
      mkdirSync(booksRoot, { recursive: true })
      const src = makeSource(root)
      const boom = new Error('afterCopy 校验没过')

      await expect(importBookDir({
        src,
        booksRoot,
        name: '我的小说',
        afterCopy: () => { throw boom },
      })).rejects.toBe(boom)

      expect(existsSync(path.join(booksRoot, '我的小说'))).toBe(false)
      const leftovers = readdirSync(booksRoot).filter((n) => n.startsWith('.importing-'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('目标已存在：不覆盖旧书，不留暂存目录', async () => {
    const root = tempRoot()
    try {
      const booksRoot = path.join(root, '书库')
      mkdirSync(booksRoot, { recursive: true })
      const src = makeSource(root)
      const oldTarget = path.join(booksRoot, '我的小说')
      mkdirSync(path.join(oldTarget, '章节内容'), { recursive: true })
      writeFileSync(path.join(oldTarget, '章节内容', '旧章.md'), '旧内容')

      await expect(importBookDir({ src, booksRoot, name: '我的小说' })).rejects.toThrow()

      // 旧书原样保留
      expect(readFileSync(path.join(oldTarget, '章节内容', '旧章.md'), 'utf8')).toBe('旧内容')
      expect(existsSync(path.join(oldTarget, '章节内容', '第1章.md'))).toBe(false)
      const leftovers = readdirSync(booksRoot).filter((n) => n.startsWith('.importing-'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('sweepStaleImportStaging：崩溃残留收拾', () => {
  it('只删陈旧暂存目录：active 集合里的保留，普通书目录与 .wuqiao-trash 不动', async () => {
    const root = tempRoot()
    try {
      const booksRoot = path.join(root, '书库')
      mkdirSync(booksRoot, { recursive: true })

      const stale1 = path.join(booksRoot, '.importing-aaa1')
      const stale2 = path.join(booksRoot, '.importing-bbb2')
      const active = path.join(booksRoot, '.importing-ccc3')
      const book = path.join(booksRoot, '一本正常的书')
      const trash = path.join(booksRoot, '.wuqiao-trash')
      for (const dir of [stale1, stale2, active, book, trash]) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(path.join(dir, '里面.txt'), 'x')
      }

      const activeNames = new Set([path.basename(active)])
      const cleaned = await sweepStaleImportStaging(booksRoot, activeNames)

      expect(cleaned).toBe(2)
      expect(existsSync(stale1)).toBe(false)
      expect(existsSync(stale2)).toBe(false)
      expect(existsSync(active)).toBe(true)
      expect(existsSync(book)).toBe(true)
      expect(existsSync(trash)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('书库根不存在时返回 0，不报错', async () => {
    const root = tempRoot()
    try {
      expect(await sweepStaleImportStaging(path.join(root, '没有书库'))).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('importStagingDir', () => {
  it('生成点目录名且路径落在书库根内', () => {
    const root = tempRoot()
    try {
      const booksRoot = path.join(root, '书库')
      mkdirSync(booksRoot, { recursive: true })
      const { dir, name } = importStagingDir(booksRoot, 'abcd1234')
      expect(name).toMatch(/^\.importing-/)
      expect(dir).toBe(path.join(booksRoot, name))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
