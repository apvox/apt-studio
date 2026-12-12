import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * novel-core 纯函数契约测试。
 *
 * 被测文件是仓库里的 CJS（module.exports），而包根 package.json 是 "type": "module"，
 * 直接 import 会被 Node 当成 ESM 解析炸掉。所以这里把源文件复制到临时目录、改名 .cjs
 * （.cjs 恒为 CommonJS），再用 createRequire 加载。被测函数只依赖 node 内置模块。
 *
 * 所有落盘操作都走每个用例独立的临时 fixture 目录，绝不碰 ~/.wuqiao 或真实书库。
 */

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SOURCE_JS = path.resolve(__dirname, '..', 'novel-core.js')

let loaderDir: string
let core: ReturnType<typeof require>

let fixtureDir: string

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-core-loader-'))
  const cjsPath = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjsPath)
  core = require(cjsPath)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

beforeEach(() => {
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-core-fixture-'))
})

afterEach(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true })
})

/** 读 fixture 里的细纲.md 原文 */
function readPlanRaw() {
  return fs.readFileSync(path.join(fixtureDir, '小说资料', '细纲.md'), 'utf-8')
}

// ===== 1. parsePlanChapters：五种标题写法 + 两条反例 =====

describe('parsePlanChapters —— 五种标题写法与两条反例', () => {
  const PLAN = [
    '# 第 1 章 细纲',
    '第一章正文：主角在雨夜回出租屋。',
    '## 第3章《续页》',
    '续页上压着一张旧欠条。',
    '### 第4章',
    '第4章正文：柜底翻出旧照片。',
    '## 5《验单》',
    '验单被夹在账本第三页。',
    '**61《松山》✅**',
    '松山的松雾起得早。',
    '## 1. 章节任务',
    '这是章内小标题，下面是节拍清单，不是下一章。',
    '## 97-102 案八《九岁那夜》（框架）',
    '整段框架只圈章节范围，不登记成某一章。',
  ].join('\n')

  it('五种写法都能识别成章号', () => {
    const parsed = core.parsePlanChapters(PLAN) as Map<number, { text: string; startLine: number; endLine: number; kind: string }>
    expect([...parsed.keys()]).toEqual([1, 3, 4, 5, 61])
  })

  it('章内小标题「## 1. 章节任务」不算章', () => {
    const parsed = core.parsePlanChapters(PLAN)
    expect(parsed.has(1)).toBe(true) // 第 1 章仍是真章
    expect(parsed.has(101)).toBe(false) // 不会把「1. 任务」当成 101 之类的章号
  })

  it('区间框架「## 97-102 …（框架）」只作块边界，不登记成 97 或 102', () => {
    const parsed = core.parsePlanChapters(PLAN)
    expect(parsed.has(97)).toBe(false)
    expect(parsed.has(102)).toBe(false)
  })

  it('第四种写法「## 5《验单》」自己有细纲，能被取回（此前只算边界、章号取不到）', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.getChapterPlan(5, fixtureDir)).toContain('验单被夹在账本第三页')
  })
})

// ===== 1b. 区间框架行必须挡在上一章之外 =====
// 曾经的真 bug：`## 97-102 案八《九岁那夜》（框架）` 中间夹着「案八」，
// 边界正则要求章号区间后紧跟《》，于是这行不算边界——
// 上一章把整个框架（标题 + 正文）当成自己的细纲吞了进去，写章时被注入模型。

describe('parsePlanChapters —— 区间框架挡在上一章之外', () => {
  const PLAN = [
    '## 第61章《松山》',
    '松山的松雾起得早，他先去了祠堂。',
    '## 97-102 案八《九岁那夜》（框架）',
    '框架正文：九到十二章都走这条线。',
  ].join('\n')

  it('上一章的块在框架标题行前收住，框架正文不并进来', () => {
    const parsed = core.parsePlanChapters(PLAN) as Map<number, { text: string; endLine: number }>
    const block = parsed.get(61)
    if (!block) throw new Error('第 61 章没有被解析出来')
    expect(block.text).not.toContain('九岁那夜')
    expect(block.text).not.toContain('九到十二章都走这条线')
    expect(block.endLine).toBe(2)
    expect(PLAN.split('\n')[block.endLine]).toBe('## 97-102 案八《九岁那夜》（框架）')
  })

  it('框架块自身不登记成 97 或 102（章号取不到，但正文不再污染别人）', () => {
    const parsed = core.parsePlanChapters(PLAN) as Map<number, unknown>
    expect(parsed.has(97)).toBe(false)
    expect(parsed.has(102)).toBe(false)
  })
})

describe('parsePlanChapters —— 同章两块取内容最长的，行号可复现原文', () => {
  it('胜出的是长块，切片原文与 text 完全一致', () => {
    const lines = [
      '## 第7章《短》',
      '短块：一句话带过。',
      '## 第7章《长》',
      '长块第一行：主角进门先看墙上的钟。',
      '长块第二行：抽屉拉开又推回去。',
      '长块第三行：窗外有人走过。',
    ]
    const parsed = core.parsePlanChapters(lines.join('\n'))
    const block = parsed.get(7)
    expect(block).toBeDefined()
    // 短块的正文不应出现在胜出块里
    expect(block.text).not.toContain('一句话带过')
    expect(block.text).toContain('长块第三行：窗外有人走过。')

    // startLine/endLine 切出来的原文必须与存下的 text 对得上
    expect(lines[block.startLine]).toBe('## 第7章《长》')
    expect(lines.slice(block.startLine, block.endLine).join('\n').trim()).toBe(block.text)
    // 长块之后没有别的边界，endLine 落到文件末尾
    expect(block.endLine).toBe(lines.length)
  })
})

// ===== 2b. findChapterHeading：单行识别口径（全仓库唯一真源） =====

describe('findChapterHeading —— 单行标题识别与反例', () => {
  it('五种写法都识别出章号 / 类型', () => {
    expect(core.findChapterHeading('## 第1章《夜班》')).toMatchObject({ n: 1, kind: 'h' })
    expect(core.findChapterHeading('### 第4章')).toMatchObject({ n: 4, kind: 'h' })
    expect(core.findChapterHeading('# 第 1 章 别回头')).toMatchObject({ n: 1, kind: 'h' })
    expect(core.findChapterHeading('## 5《验单》')).toMatchObject({ n: 5, kind: 'h' })
    expect(core.findChapterHeading('**61《松山》✅**')).toMatchObject({ n: 61, kind: 'bold' })
  })

  it('区间框架只作边界、n=null；章内小标题 / 卷标题不是章', () => {
    expect(core.findChapterHeading('## 97-102 案八《九岁那夜》（框架）')).toMatchObject({ n: null, kind: 'range' })
    expect(core.findChapterHeading('## 1. 章节任务')).toBeNull()
    expect(core.findChapterHeading('## 人物关系')).toBeNull()
    expect(core.findChapterHeading('## 第一卷')).toBeNull()
  })
})

// ===== 2c. 副本误判回归：非 `## 第N章` 写法不再被报「没有细纲」 =====
//   preflight / context_slim 早先各自只认 `## 第N章`：纯章号 `## 5《验单》`、
//   加粗 `**61《松山》**`、三级标题 `### 第4章` 都会被判成「这一章没有细纲」。
//   收敛后它们统一走 getChapterPlan（同一口径），这里钉死这三种写法都能取回。

describe('getChapterPlan —— 非 `## 第N章` 写法不再被误判为没有细纲', () => {
  const PLAN = [
    '### 第4章',
    '第4章正文：柜底翻出旧照片。',
    '## 5《验单》',
    '验单被夹在账本第三页。',
    '**61《松山》✅**',
    '松山的松雾起得早。',
  ].join('\n')

  it('三级标题 / 纯章号 / 加粗写法都能取回本章细纲', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.getChapterPlan(4, fixtureDir)).toContain('柜底翻出旧照片')
    expect(core.getChapterPlan(5, fixtureDir)).toContain('验单被夹在账本第三页')
    expect(core.getChapterPlan(61, fixtureDir)).toContain('松山的松雾起得早')
  })

  it('工具源码已委托 core：preflight / context_slim / plan 不再自带小节切分正则', () => {
    const toolsDir = path.resolve(__dirname, '..')
    const read = (f: string) => fs.readFileSync(path.join(toolsDir, f), 'utf-8')
    const preflight = read('novel_preflight.ts')
    const slim = read('novel_context_slim.ts')
    const plan = read('novel_plan.ts')

    // 委托点：识别来源必须是 core 导出的函数
    expect(preflight).toContain('getChapterPlan')
    expect(slim).toContain('getChapterPlan')
    expect(plan).toContain('parsePlanChapters')

    // 旧副本的标志性写法（模板串里拼章号去切 `## 第N章` 小节）已删除
    expect(preflight).not.toContain('第\\s*${chapter}')
    expect(preflight).not.toContain('##\\s*第${chapter}章')
    expect(slim).not.toContain('##\\s*第${n}章')
    expect(plan).not.toContain('##\\s*第${k}章')
    expect(plan).not.toContain('##\\s*第${n}章')
  })
})

// ===== 3. getChapterPlan：先 writePlan 落盘，再按章号取回；缺章返回 '' =====

describe('getChapterPlan —— 经 writePlan 落盘后按章取回', () => {
  const PLAN = [
    '## 第1章《借刀》',
    '正文：他把刀藏进雨靴筒。',
    '## 第2章《回马》',
    '正文：马回头望了一眼村口。',
  ].join('\n')

  it('已写细纲的章取到对应正文', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.getChapterPlan(1, fixtureDir)).toContain('他把刀藏进雨靴筒')
    expect(core.getChapterPlan(2, fixtureDir)).toContain('马回头望了一眼村口')
  })

  it('不存在的章返回空串', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.getChapterPlan(999, fixtureDir)).toBe('')
  })

  it('fixture 里没有细纲文件时也返回空串，不抛错', () => {
    expect(core.getChapterPlan(1, fixtureDir)).toBe('')
  })
})

// ===== 4. isPlanDone / markPlanDone 往返 =====

describe('markPlanDone / isPlanDone —— 已写标记往返', () => {
  const PLAN = [
    '## 第1章《借刀》',
    '正文：他把刀藏进雨靴筒。',
    '## 第2章《回马》',
    '正文：马回头望了一眼村口。',
    '**61《松山》**',
    '正文：松雾漫过碑顶。',
  ].join('\n')

  it('标记只改标题那一行：行尾加 ✅，《书名》保留，别的行不动', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.isPlanDone(1, fixtureDir)).toBe(false)

    const ok = core.markPlanDone(1, fixtureDir)
    expect(ok).toBe(true)

    const raw = readPlanRaw()
    const markedLine = raw.split('\n').find((l) => l.includes('借刀'))
    expect(markedLine).toBe('## 第1章《借刀》 ✅')
    // 书名号没被拆开
    expect(markedLine).toContain('《借刀》')
    // 正文行不带标记
    expect(raw).not.toContain('雨靴筒 ✅')
    // 第 2 章那一行没被动
    const secondLine = raw.split('\n').find((l) => l.includes('回马'))
    expect(secondLine).toBe('## 第2章《回马》')

    expect(core.isPlanDone(1, fixtureDir)).toBe(true)
  })

  it('重复调用幂等：第二次返回 true，文件里不出现第二个 ✅', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.markPlanDone(1, fixtureDir)).toBe(true)
    expect(core.markPlanDone(1, fixtureDir)).toBe(true)

    const raw = readPlanRaw()
    const markedLine = raw.split('\n').find((l) => l.includes('借刀'))
    expect((markedLine.match(/✅/g) || []).length).toBe(1)
    expect(markedLine).toBe('## 第1章《借刀》 ✅')
  })

  it('粗体写法 **61《松山》** 也能标记', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.markPlanDone(61, fixtureDir)).toBe(true)
    const raw = readPlanRaw()
    const boldLine = raw.split('\n').find((l) => l.includes('松山'))
    expect(boldLine).toBe('**61《松山》** ✅')
    expect(core.isPlanDone(61, fixtureDir)).toBe(true)
  })

  it('不存在的章：markPlanDone 返回 false，isPlanDone 返回 false', () => {
    core.writePlan(PLAN, fixtureDir)
    expect(core.markPlanDone(404, fixtureDir)).toBe(false)
    expect(core.isPlanDone(404, fixtureDir)).toBe(false)
  })
})

// ===== 5. checkPlanThickness：具体物 ≥3 判够；噪声词不计入 =====

describe('checkPlanThickness —— 具体物计数与噪声词剔除', () => {
  it('3 个具体物判够，「一个 / 一下 / 一点」这类噪声不计入', () => {
    const plan = [
      '## 第1章《对账》',
      '欠十二万，三张欠条，五分钟内算清。一个人来一下，一点面子都不留。',
    ].join('\n')
    core.writePlan(plan, fixtureDir)

    const result = core.checkPlanThickness(1, fixtureDir)
    expect(result.count).toBe(3)
    expect(result.items).toEqual(['十二万', '三张', '五分钟'])
    expect(result.enough).toBe(true)
    // 噪声词没有混进清单
    expect(result.items).not.toContain('一个')
    expect(result.items).not.toContain('一点')
  })

  it('只有 2 个具体物时判不够', () => {
    const plan = [
      '## 第2章《赶路》',
      '两张车票，三份干粮，剩下全是路上的闲话。',
    ].join('\n')
    core.writePlan(plan, fixtureDir)

    const result = core.checkPlanThickness(2, fixtureDir)
    expect(result.count).toBe(2)
    expect(result.enough).toBe(false)
  })

  it('全是噪声词时计数为 0，判不够', () => {
    const plan = [
      '## 第3章《闲聊》',
      '一个院子，一点闲话，一下午发呆。',
    ].join('\n')
    core.writePlan(plan, fixtureDir)

    const result = core.checkPlanThickness(3, fixtureDir)
    expect(result.count).toBe(0)
    expect(result.enough).toBe(false)
  })
})

// ===== 6. 伏笔：登记 / 解析 / 回收 =====

describe('伏笔档案 —— 登记去重、解析、回收', () => {
  it('addForeshadow 写出固定格式的复选框行', () => {
    const line = core.addForeshadow('印章刻字【代位受领】', '第30章半刻回收', 5, 30, fixtureDir)
    expect(line).toBe('- [ ] 印章刻字【代位受领】（埋设第5章→计划回收第30章）：第30章半刻回收')

    const file = path.join(fixtureDir, '小说资料', '伏笔.md')
    expect(fs.readFileSync(file, 'utf-8')).toContain(line)
  })

  it('同名且同埋设章重复登记被去重，返回空串，文件不重复追加', () => {
    const first = core.addForeshadow('替死的人', '身份存疑', 12, 30, fixtureDir)
    expect(first).not.toBe('')
    const second = core.addForeshadow('替死的人', '身份存疑', 12, 40, fixtureDir)
    expect(second).toBe('')

    const file = path.join(fixtureDir, '小说资料', '伏笔.md')
    const body = fs.readFileSync(file, 'utf-8')
    expect((body.match(/替死的人/g) || []).length).toBe(1)
  })

  it('readForeshadows 解析复选框：name / plantedAt / recycleAt；回收章写 ? 时 recycleAt 为 null', () => {
    core.addForeshadow('印章刻字【代位受领】', '第30章半刻回收', 5, 30, fixtureDir)
    core.addForeshadow('替死的人', '回收时机待定', 12, '?', fixtureDir)

    const list = core.readForeshadows(fixtureDir)
    const byName = Object.fromEntries(list.map((f: any) => [f.name, f]))

    expect(byName['印章刻字【代位受领】'].plantedAt).toBe(5)
    expect(byName['印章刻字【代位受领】'].recycleAt).toBe(30)
    expect(byName['替死的人'].plantedAt).toBe(12)
    expect(byName['替死的人'].recycleAt).toBeNull()
  })

  it('竖线表「第30章（半）+卷五（全）」解析为 long_arc + deferrable', () => {
    const tableLine = '1｜某条伏笔｜第1章｜第30章（半）+卷五（全）｜线索原文｜未埋'
    const file = path.join(fixtureDir, '小说资料', '伏笔.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, tableLine + '\n', 'utf-8')

    const list = core.readForeshadows(fixtureDir)
    expect(list).toHaveLength(1)
    const f = list[0]
    expect(f.name).toBe('某条伏笔')
    expect(f.plantedAt).toBe(1)
    expect(f.recycleAt).toBe(30)
    expect(f.arc).toBe('long_arc')
    expect(f.blocking).toBe('deferrable')
    expect(f.done).toBe(false)
  })

  it('recycleForeshadow 把复选框 [ ] 标成 [x] 并返回条数；第二次返回 0', () => {
    core.addForeshadow('印章刻字【代位受领】', '第30章半刻回收', 5, 30, fixtureDir)

    const first = core.recycleForeshadow('印章刻字【代位受领】', fixtureDir)
    expect(first).toBe(1)

    const file = path.join(fixtureDir, '小说资料', '伏笔.md')
    expect(fs.readFileSync(file, 'utf-8')).toContain('- [x] 印章刻字【代位受领】')

    const second = core.recycleForeshadow('印章刻字【代位受领】', fixtureDir)
    expect(second).toBe(0)
  })

  it('竖线表那条被回收时，状态栏改成「已回收」', () => {
    const tableLine = '1｜某条伏笔｜第1章｜第30章（半）+卷五（全）｜线索原文｜未埋'
    const file = path.join(fixtureDir, '小说资料', '伏笔.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, tableLine + '\n', 'utf-8')

    const marked = core.recycleForeshadow('某条伏笔', fixtureDir)
    expect(marked).toBe(1)

    const body = fs.readFileSync(file, 'utf-8')
    expect(body.trim()).toBe('1｜某条伏笔｜第1章｜第30章（半）+卷五（全）｜线索原文｜已回收')
    expect(core.readForeshadows(fixtureDir)[0].done).toBe(true)
  })

  /* 以下四条来自 deepseek-flash 真机写第 2 章的实测：
     模型正文写对了（用那把铜钥匙开了门），结算表却一条回收都没声明，
     于是「本章该回收」的伏笔永远停在 [ ]，下一章又被塞回提示词；
     同时它用「铜钥匙」把「没编号的铜钥匙」重埋了一遍，档案被撑成两套名字。 */
  it('foreshadowCore 归一：去括注/引号/修饰前缀', () => {
    expect(core.foreshadowCore('没编号的铜钥匙')).toBe('铜钥匙')
    expect(core.foreshadowCore('“铜钥匙”（第2章埋）')).toBe('铜钥匙')
    expect(core.foreshadowCore('')).toBe('')
  })

  it('旧条目未回收时，同义名再埋一次不建新条目；真新伏笔照常登记', () => {
    core.addForeshadow('没编号的铜钥匙', '老包配的钥匙', 1, 2, fixtureDir)
    const before = core.readForeshadows(fixtureDir).length

    expect(core.addForeshadow('铜钥匙', '她发现它能开地下一层', 2, 9, fixtureDir)).toBe('')
    expect(core.readForeshadows(fixtureDir)).toHaveLength(before)

    expect(core.addForeshadow('排班表上的红圈', '被红笔圈出的名字', 2, 7, fixtureDir)).not.toBe('')
    expect(core.readForeshadows(fixtureDir)).toHaveLength(before + 1)
  })

  it('autoRecycleDue：到期且正文命中核心词 → 标记回收，重复调用不重复计数', () => {
    core.addForeshadow('没编号的铜钥匙', '老包配的钥匙', 1, 2, fixtureDir)
    const text = '陆昭把那把铜钥匙插进锁孔，地下一层的门开了。'

    const first = core.autoRecycleDue(2, text, fixtureDir)
    expect(first).toEqual(['没编号的铜钥匙'])
    expect(core.readForeshadows(fixtureDir)[0].done).toBe(true)

    expect(core.autoRecycleDue(2, text, fixtureDir)).toEqual([])
  })

  it('autoRecycleDue 不误收：未到期不动、正文没提到不动', () => {
    core.addForeshadow('没编号的铜钥匙', '老包配的钥匙', 1, 2, fixtureDir)
    const text = '陆昭把那把铜钥匙插进锁孔。'

    expect(core.autoRecycleDue(1, text, fixtureDir)).toEqual([]) // 还没到期
    expect(core.autoRecycleDue(2, '陆昭回宿舍倒头就睡。', fixtureDir)).toEqual([]) // 没提到
    expect(core.readForeshadows(fixtureDir)[0].done).toBe(false)
  })
})
