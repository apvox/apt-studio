import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic, writeFileAtomicSync } from '../atomic-write'

function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-atomic-'))
}

describe('writeFileAtomic', () => {
  it('字符串与二进制都能写回，落盘后不留临时文件', async () => {
    const root = tempRoot()
    try {
      const textTarget = path.join(root, '第1章.md')
      await writeFileAtomic(textTarget, '正文内容')
      expect(readFileSync(textTarget, 'utf8')).toBe('正文内容')

      const binTarget = path.join(root, 'cover.jpg')
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
      await writeFileAtomic(binTarget, bytes)
      expect(readFileSync(binTarget)).toEqual(bytes)

      // 同目录不该残留 .tmp / 隐藏临时文件
      const leftovers = readdirSync(root).filter((n) => n.endsWith('.tmp') || n.includes('.importing'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('写盘失败不会覆盖旧文件，也不留临时残片', async () => {
    const root = tempRoot()
    try {
      // 旧文件先在位
      const oldFile = path.join(root, 'old.md')
      writeFileSync(oldFile, '旧内容')

      // 目标路径的父级是一个普通文件：mkdir 就会 ENOTDIR，写不进去
      const brokenTarget = path.join(oldFile, 'new.md')
      await expect(writeFileAtomic(brokenTarget, '新内容')).rejects.toThrow()

      // 旧文件原样保留
      expect(readFileSync(oldFile, 'utf8')).toBe('旧内容')
      expect(existsSync(brokenTarget)).toBe(false)

      const leftovers = readdirSync(root).filter((n) => n.endsWith('.tmp'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rename 失败时清理临时文件，已有目录内容不动', async () => {
    const root = tempRoot()
    try {
      // target 是一个已存在的非空目录：rename 盖不过去
      const dirTarget = path.join(root, 'a-dir')
      mkdirSync(dirTarget)
      writeFileSync(path.join(dirTarget, 'inside.txt'), '原有')

      await expect(writeFileAtomic(dirTarget, 'x')).rejects.toThrow()

      expect(readFileSync(path.join(dirTarget, 'inside.txt'), 'utf8')).toBe('原有')
      const leftovers = readdirSync(root).filter((n) => n.endsWith('.tmp'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('durable=true 写入后内容正确（fsync 路径可跑通）', async () => {
    const root = tempRoot()
    try {
      const target = path.join(root, 'durable.txt')
      await writeFileAtomic(target, '落盘内容', { durable: true })
      expect(readFileSync(target, 'utf8')).toBe('落盘内容')
      expect(readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('writeFileAtomicSync', () => {
  it('同步版字符串与二进制都能写回，落盘后不留临时文件', () => {
    const root = tempRoot()
    try {
      const textTarget = path.join(root, '第1章.md')
      writeFileAtomicSync(textTarget, '正文内容')
      expect(readFileSync(textTarget, 'utf8')).toBe('正文内容')

      const binTarget = path.join(root, 'cover.jpg')
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])
      writeFileAtomicSync(binTarget, bytes)
      expect(readFileSync(binTarget)).toEqual(bytes)

      const leftovers = readdirSync(root).filter((n) => n.endsWith('.tmp'))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('同步版写盘失败不会覆盖旧文件，也不留临时残片', () => {
    const root = tempRoot()
    try {
      const oldFile = path.join(root, 'old.md')
      writeFileSync(oldFile, '旧内容')

      // 目标父级是普通文件：mkdirSync 就 ENOTDIR，写不进去
      const brokenTarget = path.join(oldFile, 'new.md')
      expect(() => writeFileAtomicSync(brokenTarget, '新内容')).toThrow()

      expect(readFileSync(oldFile, 'utf8')).toBe('旧内容')
      expect(existsSync(brokenTarget)).toBe(false)
      expect(readdirSync(root).filter((n) => n.endsWith('.tmp'))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('同步版 durable=true 写入后内容正确', () => {
    const root = tempRoot()
    try {
      const target = path.join(root, 'sync-durable.txt')
      writeFileAtomicSync(target, '同步落盘', { durable: true })
      expect(readFileSync(target, 'utf8')).toBe('同步落盘')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
