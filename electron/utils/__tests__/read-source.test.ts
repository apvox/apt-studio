import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSource } from '../read-source'

function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-readsrc-'))
}

describe('readSource 三态', () => {
  it('ok：读到正文，text 与文件内容一致', async () => {
    const root = tempRoot()
    try {
      const file = path.join(root, 'a.md')
      writeFileSync(file, '正文\n第二段', 'utf8')
      const result = await readSource(file)
      expect(result.status).toBe('ok')
      expect(result.text).toBe('正文\n第二段')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('missing：文件不存在，text 为空，不带 error', async () => {
    const root = tempRoot()
    try {
      const result = await readSource(path.join(root, 'no-such.md'))
      expect(result.status).toBe('missing')
      expect(result.text).toBe('')
      expect(result.status === 'error' ? result.error : '').toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('error：路径是目录（读不出内容），text 为空且带错误原因，不与 missing 混淆', async () => {
    const root = tempRoot()
    try {
      const dir = path.join(root, 'a-dir')
      mkdirSync(dir)
      const result = await readSource(dir)
      expect(result.status).toBe('error')
      expect(result.text).toBe('')
      if (result.status === 'error') expect(result.error).toBeTruthy()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
