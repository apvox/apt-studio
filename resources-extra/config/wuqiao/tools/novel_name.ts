/**
 * novel_name —— 书名 / 人名生成（带三层去重）
 *
 * 为什么要有这个工具：模型自己起名会收敛到高频词（陈默、林晚、苏晚），
 *   一本书里重复、跨书重复、和市场上已经烂大街的名字撞。
 *   这里把"起名"从模型手里拿走：词库组合 + 随机 + 去重，模型只负责选。
 *
 * action:
 *   book     生成书名候选（题材 × 规则句式）
 *   person   生成人名候选（姓 × 名，可按性别/风格收窄）
 *   check    查重：给一批名字，报哪些在书库或黑名单里
 *
 * 去重三层：
 *   1. 当前书 小说资料/人物库.md
 *   2. 书库所有书的 人物库.md 与 大纲.md（同一个人名换本书也别再用）
 *   3. 热门网文名黑名单（固定表 + 可选 ~/.wuqiao/name-blacklist.txt 追加）
 */
import { tool } from '../plugin'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const BOOKS_ROOT =
  process.env.WUQIAO_BOOKS_ROOT ||
  path.join(os.homedir(), 'Documents', 'WuQiao', '小说')

// ── 词库 ──────────────────────────────────────────────────────────
const SURNAMES = (
  '闻 周 陈 林 苏 顾 沈 陆 江 程 何 许 丁 孟 傅 唐 韩 秦 魏 邵 裴 谢 ' +
  '温 宋 白 段 岑 薛 罗 蒋 钟 曹 郝 祝 阮 洪 游 戚 简 池 邬 巫 冷 路 穆 褚 明 易 耿'
).split(/\s+/)

const MALE_CHARS = (
  '砚 舟 岳 峥 衡 澈 燧 岸 戈 策 决 渡 野 凛 昀 珩 笙 肃 聿 铖 燊 霖 峻 彰 沨 ' +
  '澈 砚 予 岩 重 卓 陇 隼 珩 烨 峰 前 醒 燃 灼 砚 庭 阔 潭 拙 钝 桅 桓'
).split(/\s+/)

const FEMALE_CHARS = (
  '霜 絮 黎 灵 韵 恬 棠 晏 绾 疏 青 禾 秋 桐 杳 溪 澜 序 芷 蔻 蔓 幺 婳 稔 ' +
  '栖 遥 眠 陶 荔 芽 稚 熙 婉 满 箩 缇 萃 芽 芽 洇 瓯 盏 芽'
).split(/\s+/)

const NEUTRAL_CHARS = '予 之 也 然 巳 未 一 三 七 白 青 小 阿 noda'.split(/\s+/)

// 题材词（书名用）：名词 + 状态
const SUBJECTS = (
  '零点 深夜 末班车 失物处 认领单 停用站 雨夜 报废场 旧货仓 地下室 值班室 ' +
  '消防通道 分诊台 代办点 寄存柜 广播站 落水井 长廊 后门 电梯间 收发室'
).split(/\s+/)

const TWISTS = (
  '请勿入场 谢绝归还 今日闭馆 不得回头 只认实物 限时领取 过期不候 照单交割 ' +
  '概不赊欠 禁止代领 无人签收 来者不拒 先到先得 仅限本人 闭门复核 一次作废'
).split(/\s+/)

// 高频网文名黑名单（行业内撞得太多的）
const HOT_BLACKLIST = (
  '陈默 林晚 苏晚 林晓 李默 陆沉 沈墨 顾寒 萧炎 叶凡 苏倾城 苏小小 林动 萧萧 ' +
  '陈北玄 叶辰 林轩 楚天 王浩 张凡 李凡 苏沐橙 江疏影 白若溪 陆雪琪 苏雪 ' +
  '秦岚 顾清寒 沈清秋 白清欢 林清欢'
).split(/\s+/)

// ── 工具函数 ──────────────────────────────────────────────────────
const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)]
const shuffle = <T,>(a: T[]) => a.slice().sort(() => Math.random() - 0.5)
const uniq = (a: string[]) => Array.from(new Set(a))

function readSafe(p: string): string {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

/** 书库里出现过的人名（粗抽：人物库/大纲里 2–3 字、常见姓氏开头） */
function libraryNames(): Set<string> {
  const out = new Set<string>()
  let dirs: string[] = []
  try {
    dirs = fs.readdirSync(BOOKS_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(BOOKS_ROOT, d.name))
  } catch {
    return out
  }
  for (const dir of dirs) {
    for (const f of ['小说资料/人物库.md', '小说资料/大纲.md', '参考文风.md']) {
      const text = readSafe(path.join(dir, f))
      if (!text) continue
      const re = /(?:^|[^\u4e00-\u9fa5])([\u4e00-\u9fa5]{1,2})([\u4e00-\u9fa5]{1,2})(?=[^\u4e00-\u9fa5]|$)/g
      let m: RegExpExecArray | null
      while ((m = re.exec(text))) {
        const name = m[1] + m[2]
        if (SURNAMES.includes(m[1]) && name.length >= 2 && name.length <= 3) out.add(name)
      }
    }
  }
  return out
}

/**
 * 书里的「名字表」——**作家自己维护，工具只读不写**。
 *
 * 为什么单独成表：名字是"人"的属性，不是工具的私有状态。
 *   - 作家想留的名字，工具不许判重、不许换掉；
 *   - 作家不想要的名字（哪怕是工具刚生成的），加一行就永久不用；
 *   - 换书就换表，互不干扰。
 * 格式（小说资料/名字表.md，两个二级标题下每行一个名字）：
 *   ## 保留    ← 已定下的名字，生成时避开重名、优先沿用
 *   ## 禁用    ← 作家明确不要的名字
 * 文件不存在 = 两边都空，不报错（工具不替作家建表）。
 */
const e0 = () => String.fromCharCode(10)

function readNameTable(): { keep: string[]; ban: string[] } {
  // 两份合并：全局表（~/.wuqiao/名字表.md，设置里维护，所有书共用）+ 本书表。
  //   全局是主，书里的补充；同名时禁用优先（宁可不用，也别撞上）。
  const globalText = readSafe(path.join(process.env.USERPROFILE || process.env.HOME || '', '.wuqiao', '名字表.md'))
  const bookText = readSafe(path.join(process.cwd(), '小说资料', '名字表.md'))
  const text = [globalText, bookText].filter(Boolean).join(e0())
  if (!text) return { keep: [], ban: [] }
  const keep: string[] = []
  const ban: string[] = []
  let section = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    // 跳过说明行：> 引用、<标签>、(括号提示)——这些不是名字
    if (!line || /^[><()（]/.test(line)) continue
    if (!line) continue
    const h = line.match(/^#{1,4}\s*(.+)$/)
    if (h) {
      section = h[1].includes('禁用') ? 'ban' : h[1].includes('保留') ? 'keep' : ''
      continue
    }
    const name = line.replace(/^[-*·]\s*/, '').split(/[\s，,、／/|｜]/)[0].trim()
    if (!name || name.length > 8) continue
    if (section === 'ban') ban.push(name)
    else if (section === 'keep') keep.push(name)
  }
  return { keep: uniq(keep), ban: uniq(ban) }
}

function blacklist(): Set<string> {
  const extra = readSafe(path.join(os.homedir(), '.wuqiao', 'name-blacklist.txt'))
    .split(/\s+/)
    .filter(Boolean)
  return new Set([...HOT_BLACKLIST, ...extra, ...readNameTable().ban])
}

function currentBookNames(): Set<string> {
  const p = path.join(process.cwd(), '小说资料', '人物库.md')
  const text = readSafe(p)
  const out = new Set<string>()
  for (const s of SURNAMES) {
    const re = new RegExp(`${s}[\\u4e00-\\u9fa5]{1,2}`, 'g')
    const hit = text.match(re)
    if (hit) hit.forEach((n) => out.add(n))
  }
  return out
}

function generatePerson(gender: 'male' | 'female' | 'any', n: number): string[] {
  const pool = gender === 'male' ? MALE_CHARS : gender === 'female' ? FEMALE_CHARS : MALE_CHARS.concat(FEMALE_CHARS)
  const taken = new Set([...libraryNames(), ...blacklist(), ...currentBookNames(), ...readNameTable().keep])
  const out: string[] = []
  let guard = 0
  while (out.length < n && guard < n * 60) {
    guard++
    const s = pick(SURNAMES)
    const style = Math.random()
    let name: string
    if (style < 0.62) name = s + pick(pool)
    else if (style < 0.85) name = s + pick(pool) + pick(NEUTRAL_CHARS.filter((c) => /[\u4e00-\u9fa5]/.test(c)))
    else name = s + pick(NEUTRAL_CHARS.filter((c) => /[\u4e00-\u9fa5]/.test(c)))
    if (name.length < 2 || name.length > 3) continue
    if (taken.has(name) || out.includes(name)) continue
    out.push(name)
  }
  return out
}

function generateBook(n: number): string[] {
  const out: string[] = []
  const taken = new Set(
    (() => {
      try {
        return fs.readdirSync(BOOKS_ROOT)
      } catch {
        return [] as string[]
      }
    })(),
  )
  let guard = 0
  while (out.length < n && guard < n * 40) {
    guard++
    const a = pick(SUBJECTS)
    const b = pick(TWISTS)
    const shape = Math.random()
    const title = shape < 0.55 ? `${a}，${b}` : shape < 0.8 ? `${a}${b}` : `${a}之后，${b}`
    const flat = title.replace(/[，、]/g, '')
    if (taken.has(title) || taken.has(flat) || out.includes(title)) continue
    out.push(title)
  }
  return out
}

export default tool({
  description:
    '起名：书名或人名，带三层去重（当前书人物库 / 书库所有书 / 热门网文名黑名单）。' +
    '返回候选列表；模型负责挑，不负责发明。',
  args: {
    action: tool.schema.enum(['book', 'person', 'check']).describe('book=书名候选，person=人名候选，check=查重'),
    count: tool.schema.number().optional().describe('候选数量，默认 12'),
    gender: tool.schema.enum(['male', 'female', 'any']).optional().describe('人名性别倾向'),
    names: tool.schema.array(tool.schema.string()).optional().describe('check 用：要查的名字'),
  },
  async execute(args) {
    const n = Math.max(1, Math.min(40, args.count ?? 12))
    if (args.action === 'book') {
      return JSON.stringify({ 候选: generateBook(n), 说明: '带题材信号与规则句，已排除书库同名' }, null, 2)
    }
    if (args.action === 'person') {
      const list = generatePerson(args.gender ?? 'any', n)
      return JSON.stringify({ 候选: list, 说明: `已排除：书库 ${libraryNames().size} 个、黑名单 ${blacklist().size} 个、本书已有 ${currentBookNames().size} 个` }, null, 2)
    }
    const lib = libraryNames()
    const hot = blacklist()
    const cur = currentBookNames()
    const table = readNameTable()
    const banSet = new Set(table.ban)
    // 允许一次只问一个（args.name），也允许一次问一串（args.names）
    const ask = uniq([...(args.names ?? []), ...(args.name ? [args.name] : [])].map((x) => x.trim()).filter(Boolean))
    const rows = ask.map((name) => {
      // 「保留」和「别用」是两件事：保留=这名已经定了、沿用即可；其余=另起一个
      const keepIt = table.keep.includes(name)
      const why: string[] = []
      if (banSet.has(name)) why.push('在你写的禁用表里')
      if (cur.has(name)) why.push('本书人物库已有')
      if (lib.has(name)) why.push('书库别的书用过')
      if (hot.has(name)) why.push('热门名黑名单')
      const 判定 = keepIt ? '已定下：沿用，不要另起' : why.length ? `别用：${why.join('；')}` : '可用'
      return { 名字: name, 判定, 依据: keepIt ? ['在你写的保留表里', ...why] : why }
    })
    return JSON.stringify({
      结果: rows,
      说明: rows.length ? undefined : '传给 check 的名字是空的——用 names:[...] 或 name:"单个"' ,
      名字表: { 保留: table.keep.length, 禁用: table.ban.length },
    }, null, 2)
  },
})
