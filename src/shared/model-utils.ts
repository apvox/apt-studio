/**
 * 单源共享：wuqiao provider 名推断（唯一真源——wuqiao-manager 与 agent-store 必须用同一逻辑，
 *   否则 models.json 的 provider 字段（deepseek/custom…）与 wuqiao.json 的键（baseUrl 推断）对不上→对话 500）
 *
 * 这个函数**只按 baseUrl/provider 推断**，不认识用户给模型起的名字（providerLabel）。
 *   写 wuqiao.json 时 providerLabel 优先（「Gemini」→ `custom-gemini`），
 *   发送消息时却只调这个函数（→ `custom-apinebula.ai`）——两边名字对不上，
 *   wuqiao 直接 `ProviderModelNotFoundError: Model not found`。
 *   所以取键必须走下面的 `wuqiaoProviderNames()` / `wuqiaoProviderNameOf()`（带全表），
 *   这个单模型版本只留给「表里找不到它」的兜底。
 */
export function wuqiaoProviderName(m: { baseUrl?: string; provider?: string }): string {
  const b = (m.baseUrl || '').toLowerCase()
  if (b.includes('deepseek')) return 'deepseek'
  if (b.includes('moonshot')) return 'kimi'
  if (m.provider && m.provider !== 'custom' && m.provider !== 'openai') return m.provider
  const host = (m.baseUrl || '').replace(/^https?:\/\//, '').split('/')[0].replace(/[^a-z0-9.-]/g, '') || 'custom'
  return `custom-${host}`
}

export interface WuQiaoProviderSource {
  id?: string
  baseUrl?: string
  provider?: string
  providerLabel?: string
  apiKey?: string
  modelName?: string
}

/** 能进 wuqiao 配置的模型（与 wuqiao-manager 的 usable 过滤条件一致）。 */
export function isWuQiaoUsable(m: { baseUrl?: string; modelName?: string }): boolean {
  return Boolean(m.baseUrl && m.modelName)
}

const providerLabelSlug = (label: string) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)

/**
 * 给**整张模型表**分配 wuqiao provider 键，返回与入参等长的数组。
 *
 * 这段规则原本只活在 wuqiao-manager 里（写配置时算一次）：
 *   · 用户给了 providerLabel → `custom-<label>`，同名依次 -2/-3（名字归用户，不同 key 不互相盖）
 *   · 没给 → 按域名推断；同一域名的第二把 key 追加 -2/-3
 * 现在抽到这里，写配置和发消息共用同一份结果。
 * 顺序敏感：调用方必须传**同一份、同一顺序**的模型表（wuqiao-manager 传 usable，
 *   发送端也必须先 filter(isWuQiaoUsable)），否则同名 -2/-3 会错位。
 */
export function wuqiaoProviderNames(models: WuQiaoProviderSource[]): string[] {
  const labelNames = new Set<string>()
  const hostKeys = new Map<string, string[]>()
  return models.map((m) => {
    const label = (m.providerLabel || '').trim()
    const slug = label ? providerLabelSlug(label) : ''
    if (slug) {
      let name = `custom-${slug}`
      let i = 2
      while (labelNames.has(name)) name = `custom-${slug}-${i++}`
      labelNames.add(name)
      return name
    }
    const base = wuqiaoProviderName(m)
    if (!base.startsWith('custom-')) return base
    const key = m.apiKey || ''
    const seen = hostKeys.get(base) || []
    const at = seen.indexOf(key)
    if (at >= 0) return at === 0 ? base : `${base}-${at + 1}`
    seen.push(key)
    hostKeys.set(base, seen)
    return seen.length === 1 ? base : `${base}-${seen.length}`
  })
}

/**
 * 取某个模型在 wuqiao.json 里的 provider 键。
 * 必须传整张模型表：同一 providerLabel / 同一域名的第 2、3 个模型名字带序号，
 * 只拿单个对象算出来的名字会缺序号（→ `Model not found`）。
 */
export function wuqiaoProviderNameOf(
  model: WuQiaoProviderSource,
  all: WuQiaoProviderSource[],
): string {
  const list = all.filter(isWuQiaoUsable)
  const idx = list.findIndex(x => x === model || (model.id != null && x.id === model.id))
  if (idx >= 0) return wuqiaoProviderNames(list)[idx]
  return wuqiaoProviderNames([model])[0]
}

/**
 * 判断是否 deepseek 模型（唯一带思考 variants 的 provider）
 */
export function isDeepseekModel(m: { baseUrl?: string; provider?: string }): boolean {
  return (m.baseUrl || '').toLowerCase().includes('deepseek') || m.provider === 'deepseek'
}

// ===== 上下文容量与自动压缩阈值：唯一真源 =====
//
// 判据（阈值）和量纲（分母）都只能有一处。分母不允许兜底成固定值：
// 拿不到模型声明的 contextWindow 就放弃压缩，否则对大容量模型会在真实容量的
// 百分之几就判「该压缩」，每轮压一次、每次都是完整模型调用。

/** 自动压缩的占用阈值（占模型上下文容量的比例）。两条压缩路径共用这一条。 */
export const AUTO_COMPACT_THRESHOLD = 0.85

/**
 * 取一个模型的上下文容量（token）。
 * **拿不到就返回 undefined** —— 调用方必须据此**放弃压缩**，而不是猜一个分母。
 *   这正是原来那个 bug 的形状：拿不到真实容量时用 128000 顶上去，
 *   于是模型容量比它大就压得过勤、比它小就压得太晚。
 */
export function contextCapacityOf(m?: { contextWindow?: number }): number | undefined {
  const w = m?.contextWindow
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : undefined
}

/** 占用是否已达自动压缩阈值。容量拿不到时**恒为 false**（不压，不猜）。 */
export function needsAutoCompact(usedTokens: number, capacity: number | undefined, threshold = AUTO_COMPACT_THRESHOLD): boolean {
  if (!capacity || capacity <= 0) return false
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return false
  return usedTokens / capacity >= threshold
}

/**
 * 单源：是否 OpenRouter 系（baseUrl 指向 openrouter.ai）。
 * 此前这个正则在 model-utils.ts 和 wuqiao-manager.ts 各写了一份——
 * 两处必须同步改，漏一处就会出现「配置生成了变体、但发送时不传」这类静默不一致。
 */
export function isOpenRouterModel(m: { baseUrl?: string; provider?: string }): boolean {
  return /openrouter\.ai/i.test(m.baseUrl || '')
}

// ===== 思考档位：按模型声明的能力算（getSupportedThinkingLevels） =====
//
// 为什么要这么干（这条是踩出来的）：
//   原来档位是在界面里写死的——deepseek 给三档、其他给两档。
//   而 space-bunny-alpha 声明了 mandatory:true（思考关不掉），
//   写死的做法会照常显示「不思考」，用户一点就被上游 400 拒。
//   正确做法是从模型自己声明的能力算出档位表，所以永远不会显示它不支持的档。
//
// 档位按 OpenRouter 的口径（也是 OpenAI 的口径）：
//   none/exclude 不用；off(=none) / minimal / low / medium / high / xhigh / max

/** 全部档位，从弱到强。off 表示明确要求关闭思考 */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = typeof THINKING_LEVELS[number]

/** pi-ai 认识的档位（没有 max；最高档落成 xhigh） */
export const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const
export type PiThinkingLevel = typeof PI_THINKING_LEVELS[number]

/**
 * 把「模型声明的档位」翻译成 pi-ai 的 thinkingLevelMap。
 *
 * pi 没有 max 档：声明 `supported_efforts: ['max']` 的模型必须映射到 xhigh，
 * 否则整张表落成 null，pi 把请求降成 off 而上游直接 400。
 * mandatory 的模型不能发 off，这里留 null（不传该字段）。
 * off 的值：OpenRouter 认 `none`；其它兼容端点不猜，留 null。
 */
export function engineThinkingLevelMap(
  reasoning: { mandatory?: boolean; supported_efforts?: string[] } | undefined,
  opts: { openRouter: boolean },
): Record<PiThinkingLevel, string | null> {
  const supported = reasoning?.supported_efforts || []
  const has = (level: string) => supported.includes(level)
  const mandatory = Boolean(reasoning?.mandatory)

  // 没声明档位时，OpenRouter 多数推理模型是 mandatory；给三档保守值。
  // （UI 侧 getSupportedThinkingLevels 走的是同一套 low/medium/high 兜底。）
  if (!supported.length) {
    return {
      off: mandatory ? null : opts.openRouter ? 'none' : null,
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: null,
    }
  }

  return {
    off: mandatory ? null : (has('none') || opts.openRouter) ? 'none' : null,
    minimal: has('minimal') ? 'minimal' : null,
    low: has('low') ? 'low' : null,
    medium: has('medium') ? 'medium' : null,
    high: has('high') ? 'high' : null,
    // pi 没有 max；声明了 max 就用它顶到 xhigh。声明了 xhigh 则尊重 xhigh。
    xhigh: has('max') ? 'max' : has('xhigh') ? 'xhigh' : null,
  }
}

/**
 * 推理等级的显示文本：直接用原文，不做本地化。
 *
 * 上游模型选择模块是 `label: effort.name` 原样透传，档位名就是模型自己公布的名字。
 * 翻译成中文程度词会让不同构的词读不出是同一维度上的递增。
 * 保留这层是为了调用点集中（输入框、模型菜单、空回复诊断），现在它是 identity。
 */
export function thinkingLevelLabel(level: string): string {
  return level
}

/**
 * 算出一个模型支持哪些思考档位。
 * @param model 带 reasoning 声明的模型档案（没有声明就退回协议默认）
 * @returns 可安全发送的档位列表，从弱到强
 */
export function getSupportedThinkingLevels(model: {
  baseUrl?: string
  provider?: string
  reasoning?: { mandatory?: boolean; supported_efforts?: string[] }
}): string[] {
  const r = model.reasoning
  const isDS = isDeepseekModel(model)

  // ① 有明确声明 → 以声明为准（最可靠）
  if (r?.supported_efforts?.length) {
    // OpenRouter 的关闭档写 `none`，界面统一叫 `off`。
    const declared = THINKING_LEVELS.filter((lv) =>
      r.supported_efforts!.includes(lv) || (lv === 'off' && r.supported_efforts!.includes('none')),
    )
    // 声明里没有 off 且 mandatory=true → 连 off 都不给
    if (r.mandatory) return declared.length ? declared : ['low', 'medium', 'high']
    // 没声明 off 但也不是 mandatory → 仍不给 off（未声明就不发，宁少不错）
    return declared.length ? declared : ['low', 'medium', 'high']
  }

  // ② deepseek：按官方文档给全——思考开关 + reasoning_effort 的 low/high/max，
  //    真正有意义的是 4 档：off / low / high / max。漏掉 max 就等于用户想深想也没得选。
  if (isDS) return ['off', 'low', 'high', 'max']

  // ③ OpenRouter 但没拿到声明：它家大多数推理模型 reasoning 是 mandatory，
  //    给 off 风险很高（400），所以保守地不给 off
  if (isOpenRouterModel(model)) return ['low', 'medium', 'high']

  // ④ 其余兼容端点：没有 variants 配置，不显示档位
  return []
}

/** 把一个档位收敛到该模型支持的集合里（发送前兜底，防 400） */
export function clampThinkingLevel(model: Parameters<typeof getSupportedThinkingLevels>[0], want: string): string | undefined {
  const supported = getSupportedThinkingLevels(model)
  if (!supported.length) return undefined
  if (supported.includes(want)) return want
  // 想要的不支持：优先往下找最接近的（宁可浅一点，也别因为非法值整个请求失败）
  const wi = THINKING_LEVELS.indexOf(want as ThinkingLevel)
  if (wi === -1) return supported[supported.length - 1]
  for (let i = wi; i >= 0; i--) {
    if (supported.includes(THINKING_LEVELS[i])) return THINKING_LEVELS[i]
  }
  return supported[0]
}

// ===== 意图 → 思考档 自动映射 =====
//
// 为什么做（实测数据，不是感觉）：
//   探针实测 space-bunny 在 high 档下，一个「用一句话说明助手是谁」的请求
//   跑了 11.6 秒只产出 201 个字。你问一句「写到第几章了」「有多少字」，
//   用的也是同一个最贵的档位——既慢又烧钱。
//
// 为什么只降不升：
//   写章/细纲/续写这些是质量关键路径，降档就是降智，代价远大于多花几秒。
//   所以规则表只覆盖"廉价操作"，命中就降档，没命中一律沿用用户手动选的档。
//   这也意味着这个功能永远不会让写出来的章变差。
//
// 判据顺序很重要：先判"是不是写作类"，是就直接放行；否则再判"是不是查询类"。

/** 纯查询/寒暄——最贵的档位纯属浪费。每条都必须带实义关键词，不能只靠句尾的「了/吗」。 */
const INTENT_CHEAP = [
  // 斜杠命令：工具已经处理过，几乎不需要推理
  /^\s*\/(status|help|clear|new)\b/i,
  // 查询进度（必须带实义词，不能只靠句尾）
  /写到第几章|写完了吗|写了多少字|多少字了|共几章|几章了|更新到第|写到第\s*\d+|第\s*\d+\s*章了吗/,
  /(还有|剩下|欠|要写)\s*多少章|进度(怎么样|如何)|什么进度|状态(怎么样|如何)|目前进度/,
  // 查询设定（必须点名对象）
  /(列出|看看|查看|看一下|读一下|读读)(一下)?(章节|人物|角色|世界观|大纲|细纲|伏笔|时间线|摘要|素材|状态)/,
  /有哪些(人物|角色|伏笔|章节|设定|大纲)|都有谁|谁出场|伏笔(有哪些|清单|列表)|人物(有哪些|清单|列表)/,
  // 寒暄
  /^(你好|您好|hi|hello|在吗|谢谢|好的|嗯+|哦+|test|测试|辛苦)[!。.~？?]*$/i,
]

/** 明确要走质量路径的意图——命中就完全不干预 */
const INTENT_WRITE = [
  /写(第?\s*\d+\s*章|一章|几章|新的|下一章|点)/,
  /续写|重写|改写|接着写|往下写|挂机|连写/,
  /细纲|大纲|分卷|人物设定|世界观|金手指|人设|剧情|情节/,
  /第\s*\d+\s*章.*(重写|覆盖|修改|重做)/,
  /\b(写|生成|创作)\b.*(章|大纲|细纲|剧情|人物)/,
  // 点评/改写类也算质量路径；裸的「怎么样」不算——「进度怎么样」是查状态，
  // 一并收进来会让自动降档形同虚设。
  /(改得怎么样|哪里不好|有什么问题|点评|评价|评一下|帮我改|润色|哪里不对劲)/,
  /(这段|这句|这章|这段话|这个人物|这个设定|这段对白).*(怎么样|好不好|行不行|如何)/,
]

export interface EffortSuggestion {
  /** 建议档位；null = 不干预，沿用用户手动设置 */
  effort: string | null
  /** 中文理由，UI 上显示给用户看（否则用户不知道为什么这次快了） */
  reason: string
  matched: boolean
}

/**
 * 根据这一轮的输入，判断是否该自动降档。
 * @param input 用户这一轮说的话（含注入上下文，所以用长度受限的原文）
 * @param supported 该模型支持的档位（用来保证建议值合法）
 * @returns 只降不升；命中不了写作意图且命中查询意图才降
 */
export function suggestEffortForInput(input: string, supported: string[]): EffortSuggestion {
  const text = (input || '').trim()
  if (!text) return { effort: null, reason: '', matched: false }
  // 写作优先：质量路径永远不自动降
  if (INTENT_WRITE.some(re => re.test(text))) return { effort: null, reason: '这是写作请求，沿用你选的档位', matched: false }
  if (!INTENT_CHEAP.some(re => re.test(text))) return { effort: null, reason: '', matched: false }

  // 护栏：带着实质内容来的请求不降档。「帮我看看这句改得怎么样：她走了」会被查询规则命中，
  // 但那是让模型点评真文字；长了、带引文/代码块的一律不干预。
  const hasPayload = text.length > 60 || /[「」“”"']/.test(text) || /```/.test(text) || /\n/.test(text)
  if (hasPayload) return { effort: null, reason: '这句带着实质内容，不自动降档', matched: false }

  // 从用户当前档位往下找一档「更省」的合法值；已经是最省的那档就不动了
  const pick = (from: string): string | null => {
    const list = supported.length ? supported : ['low', 'medium', 'high']
    const i = list.indexOf(from)
    if (i <= 0) return null          // 已经在最低档，不降
    return list[Math.max(0, i - 1)]
  }
  return {
    effort: pick('high'),
    reason: '这句是查状态/寒暄，不需要长思考',
    matched: true,
  }
}

/** 给 auto 建议找目标档：相对当前实际发送的档往下走一档 */
export function lowerEffortOneStep(current: string, supported: string[]): string | undefined {
  if (!supported.length) return undefined
  const i = supported.indexOf(current)
  if (i <= 0) return undefined
  return supported[i - 1]
}

/**
 * 裸域名补 /v1，带路径的原样返回。
 *
 * wuqiao 用 @ai-sdk/openai-compatible，它在 baseURL 后直接拼 `/chat/completions`；
 * 人填裸域名 `https://apinebula.ai` 会拼成 `/chat/completions`，网关 405。
 * 实测 `/v1/chat/completions` 200。DeepSeek 官方两种都通，统一补 /v1 不会弄坏它。
 */
export function normalizeBaseUrl(raw: string): string {
  const u = String(raw || '').trim().replace(/\/+$/, '')
  if (!u) return u
  const noProtocol = u.replace(/^https?:\/\//i, '')
  return noProtocol.includes('/') ? u : u + '/v1'
}

/**
 * Gemini 原生 SDK 的 baseURL 规则：拼 `${baseURL}/models/${model}:generateContent`，
 * 官方默认带 `/v1beta`。裸域名补 `/v1beta`，带路径的原样保留。
 * 不要和 normalizeBaseUrl 混用——Gemini 原生端点不是 `/v1/chat/completions`。
 */
export function normalizeGeminiBaseUrl(raw: string): string {
  const u = String(raw || '').trim().replace(/\/+$/, '')
  if (!u) return u
  const noProtocol = u.replace(/^https?:\/\//i, '')
  return noProtocol.includes('/') ? u : u + '/v1beta'
}
