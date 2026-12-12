import fs from 'node:fs'
import path from 'node:path'
import { DIR_WUQIAO_INTERNAL } from '../../src/shared/project-paths'

/**
 * 每本书的数据目录统一为 `<书>/.wuqiao`。
 * 这是新项目的唯一数据目录；本版不做任何旧目录搬迁。
 */
export function ensureProjectDataDir(projectPath: string): string {
  fs.mkdirSync(path.join(projectPath, DIR_WUQIAO_INTERNAL), { recursive: true })
  return DIR_WUQIAO_INTERNAL
}
