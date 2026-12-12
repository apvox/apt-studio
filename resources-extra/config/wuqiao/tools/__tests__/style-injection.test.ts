import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 文风记忆 / 角色语气档案的读取回归。
 *
 * 这两份文件最容易出现「写了但读不到」：以前文风记忆只认 L1~L4 等固定标题，
 * 角色语气档案只认 `- ` / `【` 开头的行。作家手写一段新偏好、或者用
 * `## 林舟` + 段落写角色语气，都会被静默丢掉。这里把两种写法钉住。
 */

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SOURCE_JS = path.resolve(__dirname, '..', 'novel-core.js')

let loaderDir: string
let core: ReturnType<typeof require>

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuqiao-style-loader-'))
  const cjsPath = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjsPath)
  core = require(cjsPath)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

function withBook(fn: (book: string, info: string) => void) {
  const book = fs.mkdtempSync(path.join(os.tmpdir(), 'wuqiao-style-book-'))
  const info = path.join(book, '小说资料')
  fs.mkdirSync(info, { recursive: true })
  try {
    fn(book, info)
  } finally {
    fs.rmSync(book, { recursive: true, force: true })
  }
}

describe('readStyleMemory', () => {
  it('保留 L1，同时注入作家自己加的段落', () => {
    withBook((book, info) => {
      fs.writeFileSync(path.join(info, '文风记忆.md'), [
        '# 文风记忆',
        '> 这是给人看的说明，不该进 prompt',
        '## 我的偏好',
        '不要写“空气仿佛凝固”。',
        '## L1 硬约束',
        '句子要短。',
      ].join('\n'), 'utf-8')

      const out = core.readStyleMemory(book)
      expect(out).toContain('## L1 硬约束')
      expect(out).toContain('句子要短。')
      expect(out).toContain('## 我的偏好')
      expect(out).toContain('不要写“空气仿佛凝固”。')
      expect(out).not.toContain('这是给人看的说明')
    })
  })

  it('没有 ## 标题时，整段正文也能被读到', () => {
    withBook((book, info) => {
      fs.writeFileSync(path.join(info, '文风记忆.md'), [
        '# 文风记忆',
        '句子短一点，少用“仿佛”。',
      ].join('\n'), 'utf-8')

      expect(core.readStyleMemory(book)).toContain('句子短一点，少用“仿佛”。')
    })
  })
})

describe('readVoiceProfile', () => {
  it('手写 ## 角色 + 段落也能注入，不只剩 - 开头行', () => {
    withBook((book, info) => {
      fs.writeFileSync(path.join(info, '角色语气档案.md'), [
        '# 角色语气档案',
        '> 这是说明，不该进 prompt',
        '## 林舟',
        '说话短，少用形容词。',
        '第二段是手写补充。',
      ].join('\n'), 'utf-8')

      const out = core.readVoiceProfile(book, 800)
      expect(out).toContain('## 林舟')
      expect(out).toContain('说话短，少用形容词。')
      expect(out).toContain('第二段是手写补充。')
      expect(out).not.toContain('这是说明')
    })
  })

  it('工具生成的 - 行格式仍然兼容', () => {
    withBook((book, info) => {
      fs.writeFileSync(path.join(info, '角色语气档案.md'), [
        '# 角色语气档案',
        '【角色语气档案（从已写章节统计）】',
        '- 林舟：句长 12；口头禅「行」',
      ].join('\n'), 'utf-8')

      const out = core.readVoiceProfile(book, 800)
      expect(out).toContain('【角色语气档案')
      expect(out).toContain('- 林舟：句长 12')
    })
  })
})
