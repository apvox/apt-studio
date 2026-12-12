/**
 * novel_delete_chapter 删章流程 · core 可测函数契约测试
 *
 * 做法同 novel-core.test.ts：被测 novel-core.js 是 CJS（module.exports），包根
 * package.json 是 "type": "module"，直接 import 会被 Node 当 ESM 解析炸掉，所以
 * 复制到临时目录改名 .cjs，用 createRequire 加载。
 *
 * 每个用例独立 mkdtemp 临时书目录（骨架：章节内容/、小说资料/、.wuqiao/），
 * 绝不碰 ~/.wuqiao 或真实书库。落盘断言一律读回磁盘比对，不只看 ok=true。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SOURCE_JS = path.resolve(__dirname, '..', 'novel-core.js')

let loaderDir: string
let core: ReturnType<typeof require>
let fixtureDir: string

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-del-loader-'))
  const cjsPath = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjsPath)
  core = require(cjsPath)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

beforeEach(() => {
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-del-book-'))
  fs.mkdirSync(path.join(fixtureDir, '章节内容'))
  fs.mkdirSync(path.join(fixtureDir, '小说资料'))
  fs.mkdirSync(path.join(fixtureDir, '.wuqiao'))
})

afterEach(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true })
})

/** 写一章正文 */
function putChapter(name: string, body: string) {
  fs.writeFileSync(path.join(fixtureDir, '章节内容', name), body, 'utf-8')
}

/** 写 chapter-titles.json */
function putTitles(titles: Record<string, string>) {
  fs.writeFileSync(
    path.join(fixtureDir, '.wuqiao', 'chapter-titles.json'),
    JSON.stringify(titles, null, 2),
    'utf-8',
  )
}

/** 读回 chapter-titles.json（坏 JSON 时返回 null） */
function readTitles(): Record<string, string> | null {
  const p = path.join(fixtureDir, '.wuqiao', 'chapter-titles.json')
  if (!fs.existsSync(p)) return null
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')) } catch { return null }
}

/** 写细纲 */
function putPlan(plan: string) {
  fs.writeFileSync(path.join(fixtureDir, '小说资料', '细纲.md'), plan, 'utf-8')
}

function planLine(keyword: string): string | undefined {
  return fs.readFileSync(path.join(fixtureDir, '小说资料', '细纲.md'), 'utf-8')
    .split('\n')
    .find((l) => l.includes(keyword))
}

const PLAN_BOTH_MARKED = [
  '## 第12章《夜航》 ✅',
  '节拍：他在码头等到后半夜。',
  '## 第13章《归舟》 ✅',
  '节拍：船靠岸时天刚亮。',
].join('\n')

describe('按章号删', () => {
  it('第 12 章进回收站，第 13 章原样留下', () => {
    putChapter('第12章.md', '第十二章正文：夜航。')
    putChapter('第13章.md', '第十三章正文：归舟。')
    putTitles({ '第12章.md': '夜航', '第13章.md': '归舟' })
    putPlan(PLAN_BOTH_MARKED)

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.number).toBe(12)
    expect(res.file).toBe('第12章.md')

    // 原稿不在章节内容/ 了
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '第12章.md'))).toBe(false)
    // 第 13 章文件名、内容都没动
    const ch13 = path.join(fixtureDir, '章节内容', '第13章.md')
    expect(fs.existsSync(ch13)).toBe(true)
    expect(fs.readFileSync(ch13, 'utf-8')).toBe('第十三章正文：归舟。')
  })

  it('纯数字串 "12" 也按章号解析（兼容旧命名 新书第12章.md）', () => {
    putChapter('新书第12章.md', '旧命名第十二章正文。')
    const res = core.deleteChapter('12', fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.file).toBe('新书第12章.md')
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '新书第12章.md'))).toBe(false)
  })
})

describe('按文件名删', () => {
  it('给带后缀的文件名（第12章-旧名.md）能精确命中并移走', () => {
    putChapter('第12章-旧名.md', '旧名版第十二章正文。')
    putChapter('第13章.md', '第十三章正文。')

    const res = core.deleteChapter('第12章-旧名.md', fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.file).toBe('第12章-旧名.md')
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '第12章-旧名.md'))).toBe(false)
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '第13章.md'))).toBe(true)
  })
})

describe('多匹配：报错并列候选，一个文件都不少', () => {
  it('同章正式稿 + 另一版并存时停下，两个文件都还在', () => {
    putChapter('第12章.md', '正式稿。')
    putChapter('第12章_另一版.md', '另一版稿。')

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('multiple')
    expect(res.candidates.sort()).toEqual(['第12章.md', '第12章_另一版.md'].sort())

    // 不删任何东西
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '第12章.md'))).toBe(true)
    expect(fs.existsSync(path.join(fixtureDir, '章节内容', '第12章_另一版.md'))).toBe(true)
  })
})

describe('回收站落点与内容完整', () => {
  it('副本路径在 .wuqiao-trash/chapters/，文件名带时间戳，内容与原稿逐字一致', () => {
    const body = '第十二章正文：一段长到需要逐字节比对的稿子。'
    putChapter('第12章.md', body)

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.trashRel).toMatch(/^\.wuqiao-trash\/chapters\/\d{8}-\d{6}-第12章\.md$/)

    const trashFile = path.join(fixtureDir, res.trashRel.split('/').join(path.sep))
    expect(fs.existsSync(trashFile)).toBe(true)
    expect(fs.readFileSync(trashFile, 'utf-8')).toBe(body)
  })
})

describe('chapter-titles.json 更新', () => {
  it('被删章的 key 消失，别的章的 key 原样保留；文件不存在时跳过', () => {
    putChapter('第12章.md', '正文。')
    putChapter('第13章.md', '正文。')
    putTitles({ '第12章.md': '夜航', '第13章.md': '归舟' })

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.titles).toBe('removed')

    const titles = readTitles()
    expect(titles).not.toHaveProperty('第12章.md')
    expect(titles?.['第13章.md']).toBe('归舟')
  })

  it('没有章名元数据文件时返回 absent，不新建文件', () => {
    putChapter('第12章.md', '正文。')
    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.titles).toBe('absent')
    expect(fs.existsSync(path.join(fixtureDir, '.wuqiao', 'chapter-titles.json'))).toBe(false)
  })
})

describe('后续章号不变', () => {
  it('删掉第 12 章后，第 13 章文件名仍是 第13章.md，不重命名、不顺延', () => {
    putChapter('第12章.md', '第十二章。')
    putChapter('第13章.md', '第十三章。')

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)

    const rest = fs.readdirSync(path.join(fixtureDir, '章节内容'))
    expect(rest).toEqual(['第13章.md'])
  })
})

describe('只读（444）章文件也能删', () => {
  it('chmod 444 锁定的章文件先解锁再进回收站', () => {
    putChapter('第12章.md', '只读稿正文。')
    const src = path.join(fixtureDir, '章节内容', '第12章.md')
    fs.chmodSync(src, 0o444)

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(fs.existsSync(src)).toBe(false)

    const trashFile = path.join(fixtureDir, res.trashRel.split('/').join(path.sep))
    expect(fs.existsSync(trashFile)).toBe(true)
    expect(fs.readFileSync(trashFile, 'utf-8')).toBe('只读稿正文。')
  })
})

describe('细纲完成标记', () => {
  it('被删章标题行的 ✅ 去掉，其它章的 ✅ 不动', () => {
    putChapter('第12章.md', '正文。')
    putChapter('第13章.md', '正文。')
    putPlan(PLAN_BOTH_MARKED)

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.planCleared).toBe(true)

    const ch12Line = planLine('夜航')
    expect(ch12Line).toBeTruthy()
    expect(ch12Line).not.toContain('✅')
    expect(ch12Line).not.toContain('✓')
    // 第 13 章标记原样保留
    expect(planLine('归舟')).toBe('## 第13章《归舟》 ✅')
  })

  it('细纲里没有这一章时跳过，不报错', () => {
    putChapter('第12章.md', '正文。')
    putPlan('## 第13章《归舟》 ✅\n节拍：船靠岸。')

    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(true)
    expect(res.planCleared).toBe(false)
  })
})

describe('零匹配报错', () => {
  it('找不到章时提示先用 novel_read_state 看章列表', () => {
    putChapter('第13章.md', '正文。')
    const res = core.deleteChapter(12, fixtureDir)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('none')
    expect(res.message).toContain('novel_read_state')
  })

  it('给了不存在的文件名同样报 none', () => {
    const res = core.deleteChapter('第99章.md', fixtureDir)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('none')
  })
})
