/**
 * 内置服务商目录。
 *
 * 内部分两层登记：先按协议族分组（openai 兼容 / gemini 原生 / 本地无鉴权），
 * 每家只写自己的端点与型号种子；对外的 `BUILTIN_PRESETS`、`PROVIDER_LABELS`、
 * `presetOf` 都在组装时从种子派生。加一家服务商只动种子区，不会出现
 * "下拉里有、设置页没有"的平行表。
 *
 * 这里只放出厂默认。用户改过的东西落在 models.json，两者不混；
 * 种子里的模型清单只是"第一次填表时给个起步值"，不承担"官方模型全集"的职责
 * （openrouter 这类目录动辄几百个，只能靠端点拉取）。
 */

/** 协议族：openai 兼容 / gemini 原生 / 本地（不鉴权） */
export type ProviderProtocol = 'openai' | 'gemini' | 'local'

export type ProviderId =
  | 'openai' | 'deepseek' | 'bigmodel' | 'gemini' | 'ollama'
  | 'openrouter' | 'mimo' | 'custom'

/** 出厂预设里的一个模型：名字 + 建议的输出上限 */
export interface PresetModel {
  name: string
  maxTokens: number
}

export interface ProviderPreset {
  provider: ProviderId
  /** 界面显示名。下拉、分组标题、首次启动页共用这一个 */
  displayName: string
  /** 默认端点；custom 留空——没有默认地址可言 */
  baseUrl: string
  protocol: ProviderProtocol
  models: PresetModel[]
}

/** 记录里省掉 provider：键已经在说这件事，再写一遍容易和键写岔 */
type PresetRow = Omit<ProviderPreset, 'provider'>

/** 型号种子：[型号名, 建议输出上限]，组装时再填回 PresetModel */
type ModelSeed = [string, number]

interface ProviderSeed {
  /** 界面显示名 */
  label: string
  /** 默认端点；自定义服务商留空 */
  url: string
  /** 起步型号清单 */
  seeds: ModelSeed[]
}

/** 本地推理不需要密钥，界面据此隐藏 apiKey 输入框 */
const LOCAL_PROVIDERS: ReadonlySet<ProviderId> = new Set<ProviderId>(['ollama'])

/** 这一家的凭据是不是可有可无（本地服务） */
export const isLocalProvider = (provider: ProviderId): boolean => LOCAL_PROVIDERS.has(provider)

/** openai 兼容族：协议值由族默认注入，端点与型号各家覆盖 */
const OPENAI_SEEDS: Partial<Record<ProviderId, ProviderSeed>> = {
  openai: {
    label: 'OpenAI',
    url: 'https://api.openai.com',
    seeds: [
      ['gpt-4o', 16384],
      ['gpt-4o-mini', 16384],
      ['gpt-4-turbo', 4096],
      ['gpt-3.5-turbo', 4096],
    ],
  },
  deepseek: {
    label: 'DeepSeek',
    url: 'https://api.deepseek.com',
    // 官方只剩这两个型号名；老名字已下线，填了也只会拿到 404
    seeds: [
      ['deepseek-flash', 65536],
      ['deepseek-v4-pro', 65536],
    ],
  },
  bigmodel: {
    label: '智谱 GLM 系列',
    url: 'https://open.bigmodel.cn/api/paas/v4',
    seeds: [
      ['glm-4.5', 65536],
      ['glm-4.5-air', 65536],
      ['glm-4.6', 65536],
      ['glm-4.7', 65536],
      ['glm-4.7-flashx', 65536],
      ['glm-5-turbo', 65536],
      ['glm-5', 65536],
    ],
  },
  openrouter: {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    seeds: [],
  },
  mimo: {
    label: 'MiMo（小米）',
    url: 'https://api.xiaomimimo.com/v1',
    seeds: [['mimo-v2.6-pro', 32768]],
  },
  custom: {
    label: '自定义',
    // 自定义服务商没有"默认地址"：端点必须由用户填，留空反而能提醒他这一步不能跳过
    url: '',
    seeds: [],
  },
}

/** gemini 原生族 */
const GEMINI_SEEDS: Partial<Record<ProviderId, ProviderSeed>> = {
  gemini: {
    label: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com',
    seeds: [
      ['gemini-3.1-pro-preview', 65536],
      ['gemini-3-flash-preview', 65536],
    ],
  },
}

/** 本地族：不起鉴权流程 */
const LOCAL_SEEDS: Partial<Record<ProviderId, ProviderSeed>> = {
  ollama: {
    label: '本地 Ollama 服务',
    url: 'http://localhost:11434',
    seeds: [
      ['llama3.3', 4096],
      ['llama3.2', 4096],
      ['qwen2.5', 8192],
      ['qwen2.5-coder', 8192],
      ['mistral', 4096],
      ['phi4', 4096],
      ['gemma3', 8192],
    ],
  },
}

const FAMILY: Record<ProviderProtocol, Partial<Record<ProviderId, ProviderSeed>>> = {
  openai: OPENAI_SEEDS,
  gemini: GEMINI_SEEDS,
  local: LOCAL_SEEDS,
}

/** 把种子组装成对外预设行；协议值跟随所属族，避免每家再抄一遍 */
function assemble(protocol: ProviderProtocol, id: ProviderId): PresetRow {
  const seed = FAMILY[protocol][id]!
  return {
    displayName: seed.label,
    baseUrl: seed.url,
    protocol,
    models: seed.seeds.map(([name, maxTokens]) => ({ name, maxTokens })),
  }
}

/** 声明顺序即下拉顺序 */
const PRESET_ORDER: ProviderId[] = [
  'openai', 'deepseek', 'bigmodel', 'gemini', 'ollama', 'openrouter', 'mimo', 'custom',
]

const PRESETS: Record<ProviderId, PresetRow> = {
  openai: assemble('openai', 'openai'),
  deepseek: assemble('openai', 'deepseek'),
  bigmodel: assemble('openai', 'bigmodel'),
  gemini: assemble('gemini', 'gemini'),
  ollama: assemble('local', 'ollama'),
  openrouter: assemble('openai', 'openrouter'),
  mimo: assemble('openai', 'mimo'),
  custom: assemble('openai', 'custom'),
}

/** 键 + 行 → 完整预设。`provider` 由键注入，保证两者永远一致 */
const withProvider = (id: ProviderId): ProviderPreset => ({ provider: id, ...PRESETS[id] })

export const BUILTIN_PRESETS: ProviderPreset[] = PRESET_ORDER.map(withProvider)

/** 分组标题与下拉共用的显示名，避免各处再抄一遍中文名 */
export const PROVIDER_LABELS: Record<string, string> = PRESET_ORDER.reduce(
  (labels, id) => { labels[id] = PRESETS[id].displayName; return labels },
  {} as Record<ProviderId, string>
)

/** 按 provider 取出厂预设；未知 id 给 null，不猜一个近似的 */
export const presetOf = (provider: ProviderId): ProviderPreset | null =>
  PRESETS[provider] ? withProvider(provider) : null
