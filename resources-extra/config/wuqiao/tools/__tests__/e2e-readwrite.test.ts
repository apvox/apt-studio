/**
 * 端到端工具读写 fixture 测试（本地、不连网、不调模型）。
 *
 * 做法：
 *  1. 与 tools-contract.test.ts 同一套 esbuild 参数，把被测工具 .ts 打成临时目录里的
 *     .cjs（工具定义走本地 plugin 模块）；novel-core.js / novel-metrics.js
 *     及 baselines 目录复制到产物旁边，运行时 require 得到解析。
 *  2. 每个用例把 fixtures/minimal-book 复制到独立临时书目录，用 WUQIAO_BOOK_DIR 指过去，
 *     直接调工具定义的 execute() 真读真写；断言一律读回磁盘文件比对，不只看 success=true。
 *  3. 三条主路径：
 *       ① 写章 novel_write_chapter：接管模式（自带 text/summary/settlementJson），
 *          跳过 LLM 正文生成与摘要/状态提取，验证正文、摘要、时间线、人物状态、细纲标记落盘。
 *       ② 读细纲/设定 novel_read_state：返回的章号、标题、设定与 fixture 文件一致；
 *          细纲两种标题写法（《》单章 / 区间框架）都能被 core 解析。
 *       ③ 改设定 novel_update_state：整文件覆盖写世界观.md，落盘后再读一次能读到新值。
 *
 * 临时目录在用例结束后清掉，仓库内不留产物。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'


const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../../../..')
const toolsDir = path.join(root, 'resources-extra', 'config', 'wuqiao', 'tools')
const fixtureBook = path.join(here, 'fixtures', 'minimal-book')

/** 本测试驱动的三个工具（与生产运行时同一套源码）。 */
const TOOLS = ['novel_write_chapter', 'novel_read_state', 'novel_update_state'] as const

/** 与 tools-contract.test.ts 对齐的外部依赖：产物里留 require，运行时从产物目录解析。 */
const EXTERNAL = [
  './novel-core.js',
  './novel-metrics.js',
  'electron',
  'better-sqlite3',
  '@lancedb/lancedb',
  'node-pty',
]

const requireFromTest = createRequire(import.meta.url)

let loaderDir: string | null = null
const defs = new Map<string, any>()
/** novel-core 纯函数实例（细纲解析断言用，加载方式同 novel-core.test.ts）。 */
let core: any = null

let bookDir: string | null = null
let savedBookDir: string | undefined

function resolveDef(mod: any): any {
  if (mod?.default && typeof mod.default.execute === 'function') return mod.default
  return Object.values(mod || {}).find((v: any) => v && typeof v.execute === 'function')
}

beforeAll(async () => {
  loaderDir = mkdtempSync(path.join(tmpdir(), 'wuqiao-e2e-loader-'))

  /* 产物旁边放 core / metrics / baselines，否则顶层 require('./novel-core.js') 解析不到。 */
  for (const sidecar of ['novel-core.js', 'novel-metrics.js']) {
    cpSync(path.join(toolsDir, sidecar), path.join(loaderDir, sidecar))
  }
  const baselineSrc = path.join(toolsDir, 'baselines')
  if (existsSync(baselineSrc)) {
    cpSync(baselineSrc, path.join(loaderDir, 'baselines'), { recursive: true })
  }

  for (const name of TOOLS) {
    const outfile = path.join(loaderDir, `${name}.cjs`)
    await build({
      entryPoints: [path.join(toolsDir, `${name}.ts`)],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      sourcemap: false,
      logLevel: 'silent',
      absWorkingDir: root,
      
      define: { 'import.meta.url': '__filename' },
      external: [...EXTERNAL],
    })
    const mod = requireFromTest(outfile)
    const def = resolveDef(mod)
    expect(def, `工具 ${name} 解析不到带 execute 的定义`).toBeTruthy()
    defs.set(name, def)
  }

  const coreCjs = path.join(loaderDir, 'novel-core.cjs')
  cpSync(path.join(toolsDir, 'novel-core.js'), coreCjs)
  core = requireFromTest(coreCjs)
}, 120_000)

afterAll(() => {
  if (loaderDir) rmSync(loaderDir, { recursive: true, force: true })
  loaderDir = null
})

beforeEach(() => {
  bookDir = mkdtempSync(path.join(tmpdir(), 'wuqiao-e2e-book-'))
  cpSync(fixtureBook, bookDir, { recursive: true })
  savedBookDir = process.env.WUQIAO_BOOK_DIR
  process.env.WUQIAO_BOOK_DIR = bookDir
})

afterEach(() => {
  process.env.WUQIAO_BOOK_DIR = savedBookDir
  if (bookDir) rmSync(bookDir, { recursive: true, force: true })
  bookDir = null
})

function bookPath(rel: string): string {
  return path.join(bookDir as string, rel)
}

function readBook(rel: string): string {
  return readFileSync(bookPath(rel), 'utf-8')
}

async function execTool(name: string, args: Record<string, unknown>): Promise<any> {
  const def = defs.get(name)
  const raw = await def.execute(args)
  return typeof raw === 'string' ? JSON.parse(raw) : raw
}

// ──────────────────────────────────────────────────────────────────────────
// 路径一：写章（接管模式 · 本地落盘，不走 LLM）
// ──────────────────────────────────────────────────────────────────────────

/** 第 2 章正文（接管稿）。长度过接管模式下限 120 汉字，不含占位符/测试类字样。 */
const CHAPTER_TWO_BODY = [
  '早上九点，林舟推开旧楼的门。楼道里一股潮味，墙皮起卷，十七号在走廊尽头。',
  '他在门口站了一会儿，听见里面有人翻动纸页。门没锁，虚掩着一条缝。',
  '影子映在对面墙上，比他高出半个头。对方先开口，叫出的不是他的名字，是他父亲的名字。',
  '林舟攥住门框，指尖发凉。他想问的话堵在喉咙口，最后只问了一句，你怎么知道这个名字。',
  '里面的人没答，纸页又响了一声，像是把什么东西压回了抽屉最底下。',
].join('\n')

/** 接管模式摘要（≥20 字，跳过 LLM 摘要）。 */
const CHAPTER_TWO_SUMMARY =
  '第2章：林舟按纸条找到旧楼，门后影子报出他父亲的名字，线索从码头牵到旧楼。'

/** 接管模式结算表（跳过 LLM 状态提取；高置信条目自动回灌人物库/时间线）。 */
const CHAPTER_TWO_SETTLEMENT = JSON.stringify({
  characters: [
    { name: '林舟', change: '顺着纸条找到旧楼，第一次听到父亲的名字', confidence: 0.9 },
  ],
  newCharacters: [],
  world: [],
  foreshadows: [],
  recycledForeshadows: [],
  knowledge: [],
  timeline: [{ event: '林舟在旧楼门口听到父亲的名字' }],
})

describe('路径一 · novel_write_chapter 写第 2 章', () => {
  it('正文/摘要/时间线/人物状态/细纲标记都按工具契约真实落盘', async () => {
    const started = Date.now()
    const res = await execTool('novel_write_chapter', {
      requirement: '写第2章',
      chapterNumber: 2,
      text: CHAPTER_TWO_BODY,
      summary: CHAPTER_TWO_SUMMARY,
      settlementJson: CHAPTER_TWO_SETTLEMENT,
    })
    console.log(`[e2e] 路径一写章耗时 ${Date.now() - started}ms`)

    // 返回契约：章号与字数
    expect(res.章节号).toBe(2)
    expect(res.字数).toBe(CHAPTER_TWO_BODY.length)

    // 正文文件真实出现，且内容与接管稿逐字一致（不是只看返回成功）
    const chapterFile = bookPath(path.join('章节内容', '第2章.md'))
    expect(existsSync(chapterFile)).toBe(true)
    expect(readFileSync(chapterFile, 'utf-8')).toBe(CHAPTER_TWO_BODY)

    /* 定稿锁已移除：finalize 后章文件必须保持可写，作者才能直接改稿。
       旧实现会 chmod 0o444，这里守住回退。 */
    expect(statSync(chapterFile).mode & 0o222).not.toBe(0)

    // 摘要落盘：章节摘要.md 追加 `### 第2章` 块，内容是接管摘要
    const summaryFile = readBook(path.join('小说资料', '章节摘要.md'))
    expect(summaryFile).toContain('### 第2章')
    expect(summaryFile).toContain(CHAPTER_TWO_SUMMARY)

    // 时间线落盘：事件条目 + 角色状态条目都能在 jsonl 里读到
    const timelineRaw = readBook(path.join('小说资料', '时间线.jsonl'))
    const events = timelineRaw
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l))
    expect(
      events.some(
        (e) => e.chapter === 2 && e.type === 'event' && String(e.change).includes('父亲的名字'),
      ),
    ).toBe(true)
    expect(
      events.some((e) => e.chapter === 2 && e.type === 'char_state' && e.entity === '林舟'),
    ).toBe(true)

    // 人物库回灌：林舟小节的「当前状态」被覆盖成新值，旧状态不再残留
    const characterFile = readBook(path.join('小说资料', '人物库.md'))
    expect(characterFile).toContain('- 当前状态：顺着纸条找到旧楼，第一次听到父亲的名字')
    expect(characterFile).not.toContain('对父亲当年的事一无所知')

    // 细纲标记：第 2 章标题行被打上 ✅
    const planFile = readBook(path.join('小说资料', '细纲.md'))
    const ch2Line = planFile.split('\n').find((l) => l.includes('第2章《码头来客》'))
    expect(ch2Line).toBeTruthy()
    expect(ch2Line as string).toContain('✅')
  })
})

// ──────────────────────────────────────────────────────────────────────────
// 路径二：读细纲 / 设定（novel_read_state）
// ──────────────────────────────────────────────────────────────────────────

describe('路径二 · novel_read_state 读细纲与设定', () => {
  it('返回的章号/标题/设定与 fixture 文件一致；两种细纲标题写法可解析', async () => {
    const started = Date.now()
    const res = await execTool('novel_read_state', {})
    console.log(`[e2e] 路径二读状态耗时 ${Date.now() - started}ms`)

    // 章号口径：已有 1 章 → 当前章号 1，下一章要写 2
    expect(res.当前章号).toBe(1)
    expect(res.下一章要写).toBe(2)

    // 细纲：第 2 章《码头来客》被读进「本章细纲」
    expect(res.本章细纲).toContain('《码头来客》')

    // 设定：世界观 / 人物库 / 伏笔 / 章节列表都从文件读出来
    expect(res.世界观).toContain('雨夜码头的路灯')
    expect(res.人物库).toContain('林舟')
    expect(res.伏笔总数).toBe(1)
    expect(res.章节列表).toContain('第1章.md')

    // 细纲解析（core 纯函数）：《》单章写法登记为第 1、2 章；
    // 区间框架 `## 4-5 《回廊回响》（框架）` 只当边界，不登记成单章。
    const planRaw = readBook(path.join('小说资料', '细纲.md'))
    const parsed = core.parsePlanChapters(planRaw) as Map<number, { text: string }>
    expect([...parsed.keys()]).toEqual([1, 2])
    expect(parsed.get(2)?.text).toContain('《码头来客》')
    // 框架正文没有被并进第 2 章细纲（边界识别生效）
    expect(parsed.get(2)?.text).not.toContain('回廊回响')
    expect(planRaw).toContain('## 4-5 《回廊回响》（框架）')
  })
})

// ──────────────────────────────────────────────────────────────────────────
// 路径三：改设定（novel_update_state 整文件覆盖写）
// ──────────────────────────────────────────────────────────────────────────

describe('路径三 · novel_update_state 改世界观设定', () => {
  it('覆盖写世界观.md，落盘后再读一次能读到新值', async () => {
    const before = readBook(path.join('小说资料', '世界观.md'))
    expect(before).toContain('照不到栈桥底下')

    // 只改「一个意象」这一处，其余原样保留；新长度必须过 update_state 的半长护栏
    const next = before.replace(
      '雨夜码头的路灯，照不到栈桥底下。',
      '雨夜码头的路灯，照不到旧楼十七号的门牌。',
    )
    expect(next.length).toBeGreaterThanOrEqual(before.length * 0.5)

    const started = Date.now()
    const res = await execTool('novel_update_state', { file: 'worldbuilding', content: next })
    console.log(`[e2e] 路径三改设定耗时 ${Date.now() - started}ms`)

    expect(res.已更新).toBe('世界观.md')

    // 读回文件比对：新值在，旧值没了
    const after = readBook(path.join('小说资料', '世界观.md'))
    expect(after).toContain('照不到旧楼十七号的门牌')
    expect(after).not.toContain('照不到栈桥底下')

    // 再走一次读路径：工具返回里也是新值，而不是磁盘改了、缓存还是旧的
    const state = await execTool('novel_read_state', {})
    expect(state.世界观).toContain('照不到旧楼十七号的门牌')
    expect(state.世界观).not.toContain('照不到栈桥底下')
  })
})

// ──────────────────────────────────────────────────────────────────────────
// 路径四：资料页上摆着的每一份，工具都得写得进去
//
// 现场故障：作者让助手把全书承诺写进「创作罗盘」，工具回「未知文件:
//   创作罗盘（可选 worldbuilding/characters/summary）」——工具白名单只有三份，
//   而资料页有十一份、写章时都在注入。助手于是只能建议作者自己新建 md 手贴。
// ──────────────────────────────────────────────────────────────────────────

describe('路径四 · novel_update_state 覆盖全部资料文档', () => {
  it('创作罗盘：文件不存在时能建，中文名/键/文件名三种写法等价', async () => {
    const compass = [
      '# 创作罗盘（作者意图）',
      '',
      '## 全书一句话承诺',
      '一个装订匠替人补名字，补到最后发现自己的名字也在被人改。',
      '',
      '## 核心卖点',
      '- 每一章都能数出来的账：谁欠谁多少、还剩几天',
      '',
      '## 必须保留的设定（写章时不可违背）',
      '- 名字改多了会淡，淡没了人就等于走了',
    ].join('\n')

    const res = await execTool('novel_update_state', { file: '创作罗盘', content: compass })
    expect(res.已更新).toBe('author_intent.md')
    expect(readBook(path.join('小说资料', 'author_intent.md'))).toContain('装订匠')

    // 同一份文件，用键写也认（换一行内容，长度过护栏）
    const next = compass.replace('装订匠', '补名字的匠人')
    const res2 = await execTool('novel_update_state', { file: 'author_intent', content: next })
    expect(res2.已更新).toBe('author_intent.md')
    expect(readBook(path.join('小说资料', 'author_intent.md'))).toContain('补名字的匠人')

    // 写进创作罗盘就等于写进了写章上下文
    const state = await execTool('novel_read_state', {})
    expect(state.创作罗盘).toContain('补名字的匠人')
  })

  it('素材库：没有写工具的那份也能落盘；超长时明确告知只注入前 800 字', async () => {
    const material = ['# 素材库', '', '- 旧楼走廊的声控灯，跺一下脚才亮三秒', '- 曹姐的口头禅：你先别急，急也没用'].join('\n')
    const res = await execTool('novel_update_state', { file: 'material', content: material })
    expect(res.已更新).toBe('素材库.md')
    expect(res.注入提示, '没超上限时不该吓唬模型').toBeUndefined()

    const state = await execTool('novel_read_state', {})
    expect(state.素材库).toContain('声控灯')

    const long = material + '\n'
      + Array.from({ length: 40 }, (_, i) => `- 第${i + 1}条：走廊尽头那道门永远虚掩，风一过就响`).join('\n')
    expect(long.length).toBeGreaterThan(800)
    const res2 = await execTool('novel_update_state', { file: 'material', content: long })
    expect(res2.注入提示).toContain('800')
  })

  it('拒绝空内容（空串会把整份文档清空）', async () => {
    await expect(execTool('novel_update_state', { file: 'author_intent', content: '   ' }))
      .rejects.toThrow(/拒绝写入空内容/)
  })

  it('缩水护栏：不到一半就拒；overwrite:true 才允许整份替换', async () => {
    const before = readBook(path.join('小说资料', '世界观.md'))
    const tiny = '雨夜码头的路灯。'
    expect(tiny.length).toBeLessThan(before.length * 0.5)

    await expect(execTool('novel_update_state', { file: 'worldbuilding', content: tiny }))
      .rejects.toThrow(/不到一半/)
    expect(readBook(path.join('小说资料', '世界观.md'))).toBe(before)

    const res = await execTool('novel_update_state', { file: 'worldbuilding', content: tiny, overwrite: true })
    expect(res.已更新).toBe('世界观.md')
    expect(readBook(path.join('小说资料', '世界观.md'))).toBe(tiny)
  })

  it('写着由专用工具负责的文档时，指向那个工具而不是说「未知文件」', async () => {
    await expect(execTool('novel_update_state', { file: '细纲', content: '## 第3章《随便》' }))
      .rejects.toThrow(/novel_plan/)
    await expect(execTool('novel_update_state', { file: 'outline', content: '# 大纲' }))
      .rejects.toThrow(/novel_plan/)
  })

  it('认不出来的文档：报错里带可写清单，模型不必再试错一轮', async () => {
    await expect(execTool('novel_update_state', { file: '随便什么', content: 'x' }))
      .rejects.toThrow(/创作罗盘/)
  })

  it('伏笔：写进去解析不出一行就回滚，不让账本变成「总数 0」', async () => {
    const before = readBook(path.join('小说资料', '伏笔.md'))
    await expect(execTool('novel_update_state', { file: 'foreshadows', content: '这是一句关于伏笔的说明，没有任何行格式。' }))
      .rejects.toThrow(/解析不出来/)
    expect(readBook(path.join('小说资料', '伏笔.md'))).toBe(before)
  })

  it('伏笔：合规的行写进去后，read_state 能数出来', async () => {
    const rows = [
      '- [ ] 父亲的旧名（埋设第1章→计划回收第5章）：旧楼门后那个人报出的名字',
      '- [ ] 半张验单（埋设第2章→计划回收第8章）：编号被人撕掉一半',
    ].join('\n')
    const res = await execTool('novel_update_state', { file: 'foreshadows', content: rows })
    expect(res.已更新).toBe('伏笔.md')

    const state = await execTool('novel_read_state', {})
    expect(state.伏笔总数).toBe(2)
  })
})
