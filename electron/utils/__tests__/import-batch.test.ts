import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 隔离主进程重依赖：测试只碰批次计划 / 清单 / 回滚清单这些纯逻辑与文件收拾，
// 不真的起 Electron、不连数据库。
vi.mock('../../database', () => ({ getCurrentProjectPath: () => null }))
vi.mock('electron', () => ({ dialog: {} }))

import {
  buildImportBatchPlan,
  rollbackTargets,
  parseImportManifest,
  sweepStaleImportBatches,
  summaryContent,
} from '../../controllers/import-controller'

function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-batch-'))
}

const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

const chapters = [
  { ordinal: 1, title: '开端', body: '第一章正文', chars: 5 },
  { ordinal: 2, body: '第二章正文', chars: 5 },
]

/** 铺一个"上次崩溃留下的批次"：清单 + 已 promote 的章节 + 暂存目录 */
function plantBatch(
  root: string,
  opts: { body: string; manifest: (chapterFile: string) => Record<string, unknown> },
) {
  const internal = path.join(root, '.wuqiao')
  mkdirSync(internal, { recursive: true })
  const chapterFile = path.join(root, '章节内容', '第1章 开端.md')
  mkdirSync(path.dirname(chapterFile), { recursive: true })
  writeFileSync(chapterFile, opts.body)
  const staging = path.join(internal, 'import-staging-b1')
  mkdirSync(staging, { recursive: true })
  writeFileSync(path.join(staging, '第1章 开端.md'), '半成品')
  const manifestPath = path.join(internal, 'import-pending-b1.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      batchId: 'b1',
      createdAt: '2026-12-05T00:00:00.000Z',
      stagingDir: staging,
      ownedTargets: [chapterFile],
      ...opts.manifest(chapterFile),
    }),
    'utf8',
  )
  return { chapterFile, staging, manifest: manifestPath }
}

describe('导入批次：路径计划与回滚清单', () => {
  it('暂存目录 / 清单路径 / 章节最终位置按口径拼出', () => {
    const root = path.join(tempRoot(), '书')
    const plan = buildImportBatchPlan(root, chapters)

    expect(plan.stagingDir.startsWith(path.join(root, '.wuqiao', 'import-staging-'))).toBe(true)
    expect(plan.manifestPath.startsWith(path.join(root, '.wuqiao', 'import-pending-'))).toBe(true)
    expect(plan.manifestPath.endsWith('.json')).toBe(true)

    expect(plan.chapters[0].target).toBe(path.join(root, '章节内容', '第1章 开端.md'))
    expect(plan.chapters[0].staging).toBe(path.join(plan.stagingDir, '第1章 开端.md'))
    expect(plan.chapters[1].target).toBe(path.join(root, '章节内容', '第2章.md'))

    expect(plan.skeleton.map((s) => s.file)).toEqual(['世界观.md', '人物库.md'])
    expect(plan.summaryPath).toBe(path.join(root, '小说资料', '章节摘要.md'))
  })

  it('回滚清单：章节必在列，骨架/摘要只收本次新建的 extras', () => {
    const root = path.join(tempRoot(), '书')
    const plan = buildImportBatchPlan(root, chapters)
    const base = rollbackTargets(plan)
    expect(base).toHaveLength(2)
    expect(base).toContain(plan.chapters[0].target)
    expect(base).toContain(plan.chapters[1].target)

    const withExtras = rollbackTargets(plan, [plan.skeleton[0].target, plan.summaryPath])
    expect(withExtras).toHaveLength(4)
    expect(withExtras).toContain(plan.skeleton[0].target)
    expect(withExtras).toContain(plan.summaryPath)
  })
})

describe('导入批次：摘要占位文本', () => {
  it('写盘的文本与清单里记的指纹是同一份（换行也算）', () => {
    const text = summaryContent(chapters)
    expect(text).toBe('### 第1章\n开端\n（导入，待助手补摘要）\n\n### 第2章\n（导入，待助手补摘要）\n')
    expect(digest(text)).toBe(digest(summaryContent(chapters)))
  })
})

describe('导入批次：清单解析', () => {
  it('合法清单解析出 ownedTargets 与暂存目录', () => {
    const manifest = parseImportManifest(JSON.stringify({
      batchId: 'b1',
      createdAt: '2026-12-05T00:00:00.000Z',
      stagingDir: '/tmp/staging',
      ownedTargets: ['/book/章节内容/第1章.md'],
    }))
    expect(manifest?.ownedTargets).toEqual(['/book/章节内容/第1章.md'])
    expect(manifest?.stagingDir).toBe('/tmp/staging')
    // 旧清单没有 digests / completed：解析出来就是没有，不编造
    expect(manifest?.digests).toBeUndefined()
    expect(manifest?.completed).toBeUndefined()
  })

  it('坏 JSON / 缺 ownedTargets 都返回 null，不当成有效批次收', () => {
    expect(parseImportManifest('{ 不是 json')).toBeNull()
    expect(parseImportManifest(JSON.stringify({ batchId: 'x' }))).toBeNull()
  })

  it('digests 里非字符串的项被丢掉，completed 只认 true', () => {
    const manifest = parseImportManifest(JSON.stringify({
      ownedTargets: ['/a.md'],
      digests: { '/a.md': 'abc123', '/b.md': 42 },
      completed: 'yes',
    }))
    expect(manifest?.digests).toEqual({ '/a.md': 'abc123' })
    expect(manifest?.completed).toBeUndefined()
  })
})

describe('导入批次：崩溃残留收拾', () => {
  it('未完成的批次：指纹与清单一致的删掉，无关文件不动', async () => {
    const root = tempRoot()
    try {
      const { chapterFile, staging, manifest } = plantBatch(root, {
        body: '半成品',
        manifest: (file) => ({ digests: { [file]: digest('半成品') } }),
      })
      const unrelated = path.join(root, '章节内容', '第99章.md')
      writeFileSync(unrelated, '原有')

      const cleaned = await sweepStaleImportBatches(root)
      expect(cleaned).toBe(1)
      expect(existsSync(chapterFile)).toBe(false)
      expect(existsSync(staging)).toBe(false)
      expect(existsSync(manifest)).toBe(false)
      expect(existsSync(unrelated)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('内容被改过 → 保留文件，只清暂存与清单', async () => {
    const root = tempRoot()
    try {
      const { chapterFile, staging, manifest } = plantBatch(root, {
        body: '用户后来改过的正文',
        manifest: (file) => ({ digests: { [file]: digest('半成品') } }),
      })
      await sweepStaleImportBatches(root)
      expect(existsSync(chapterFile)).toBe(true)
      expect(readFileSync(chapterFile, 'utf8')).toBe('用户后来改过的正文')
      expect(existsSync(staging)).toBe(false)
      expect(existsSync(manifest)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('同长度改动（「他」→「她」）也认得出：这正是字节数判据会误删的那一类', async () => {
    const root = tempRoot()
    try {
      const original = '他把门推开，看见她。'
      const edited = '她把门推开，看见他。' // 与上一行等长，只有字不同
      expect(edited.length).toBe(original.length)
      const { chapterFile } = plantBatch(root, {
        body: edited,
        manifest: (file) => ({ digests: { [file]: digest(original) } }),
      })
      await sweepStaleImportBatches(root)
      expect(existsSync(chapterFile)).toBe(true)
      expect(readFileSync(chapterFile, 'utf8')).toBe(edited)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('标了 completed 的批次：目标一个都不动（活已经干完了）', async () => {
    const root = tempRoot()
    try {
      const { chapterFile, staging, manifest } = plantBatch(root, {
        body: '写完的正文',
        manifest: () => ({ completed: true }),
      })
      await sweepStaleImportBatches(root)
      expect(existsSync(chapterFile)).toBe(true)
      expect(existsSync(staging)).toBe(false)
      expect(existsSync(manifest)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('旧版清单（没有指纹）→ 不猜着删，只清暂存与清单', async () => {
    const root = tempRoot()
    try {
      const { chapterFile, staging, manifest } = plantBatch(root, { body: '半成品', manifest: () => ({}) })
      await sweepStaleImportBatches(root)
      expect(existsSync(chapterFile)).toBe(true)
      expect(existsSync(staging)).toBe(false)
      expect(existsSync(manifest)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('没有内部目录时直接返回 0，不报错', async () => {
    const root = tempRoot()
    try {
      expect(await sweepStaleImportBatches(root)).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
