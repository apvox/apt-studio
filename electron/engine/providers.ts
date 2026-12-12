/**
 * 原生引擎的模型适配。
 *
 * 复用 models.json（唯一真源），把它翻译成 pi-ai 的 Model 描述：
 *  - DeepSeek / 任意 OpenAI 兼容中转 → api: 'openai-completions'
 *  - Gemini 原生（protocol === 'gemini'）→ api: 'google-generative-ai'
 *
 * 注意 baseUrl 的两种规范化不同：
 *  - OpenAI 兼容要落到 /v1（pi 再拼 /chat/completions）
 *  - Gemini 原生要落到 /v1beta（pi 再拼 /models/xxx:streamGenerateContent）
 * 混用会得到 /v1/v1/... 或 /v1beta/v1/...，这不是兜底问题，是协议不同。
 */
import type { Model } from '@mariozechner/pi-ai'
export type EngineApi = 'openai-completions' | 'google-generative-ai'
export type EngineModel = Model<EngineApi>
import { readJsonFile, MODELS_CONFIG_PATH } from '../utils/config-utils'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { normalizeModelConfig } from '../../src/shared/provider-config'
import { normalizeBaseUrl, normalizeGeminiBaseUrl, wuqiaoProviderNames, isOpenRouterModel, engineThinkingLevelMap } from '../../src/shared/model-utils'
import { resolveModelCapabilities } from '../model-capabilities'

export interface ResolvedEngineModel {
  model: EngineModel
  apiKey: string
  providerLabel: string
  /**
   * 这个模型的采样温度。
   *
   * pi 的 `Model` 结构里**没有** temperature（它属于每次请求的 StreamOptions），
   * 所以温度不能塞进 model，只能由调用方在发请求时带上——见 agent-session 的 streamFn。
   * 未配置时保持 undefined，交给上游默认值：补一个 1.0 出去等于替用户做了个他没做的决定。
   */
  temperature?: number
}

/** 读取 models.json 里的全部模型；兼容旧版数组与新版对象。 */
export function loadEngineModels(): ModelProfile[] {
  return normalizeModelConfig(readJsonFile<unknown>(MODELS_CONFIG_PATH, [])).file.models
}

function modelProvider(id: string, baseUrl: string): string {
  const host = String(baseUrl || '').toLowerCase()
  if (host.includes('deepseek.com')) return 'deepseek'
  if (host.includes('openrouter.ai')) return 'openrouter'
  if (host.includes('moonshot.cn')) return 'moonshotai'
  return `custom-${id}`
}

/** 把一条 ModelProfile 转成 pi-ai 模型。 */
export function toEngineModel(profile: ModelProfile): ResolvedEngineModel {
  const isGeminiNative = profile.protocol === 'gemini'
  const api = isGeminiNative ? 'google-generative-ai' : 'openai-completions'
  const baseUrl = isGeminiNative
    ? normalizeGeminiBaseUrl(profile.baseUrl)
    : normalizeBaseUrl(profile.baseUrl)

  const thinkingLevelMap = engineThinkingLevelMap(profile.reasoning, { openRouter: isOpenRouterModel(profile) })

  /* 上下文窗口与输出上限：与状态栏那个能力环走**同一个**解析函数。
     原来是各写一遍 `profile.contextWindow || 128000`，于是「状态栏显示 200K、
     引擎却按 128K 压缩」——两个数字都"对"，只是来源不同。 */
  const caps = resolveModelCapabilities(profile)

  const model: EngineModel = {
    id: profile.modelName,
    name: profile.name || profile.modelName,
    api,
    provider: modelProvider(profile.id, profile.baseUrl),
    baseUrl,
    reasoning: Boolean(profile.reasoning?.supported_efforts?.length || profile.reasoning?.mandatory),
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: caps.contextWindow || 128000,
    maxTokens: caps.outputLimit || 8192,
    thinkingLevelMap,
    // 自定义中转常见两类差异：不带 store 字段、流式 usage 不一定回。
    // 交给 pi 的 compat 统一关掉，避免上游 400。
    ...(isGeminiNative
      ? {}
      : {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            supportsUsageInStreaming: false,
          },
        }),
  }

  return {
    model,
    apiKey: profile.apiKey,
    providerLabel: profile.providerLabel || profile.name || profile.modelName,
    /* 用 typeof 判而不是 `||`：0 是合法温度（要确定性输出），`0 || 默认` 会把它吃掉，
       用户把滑杆拉到 0 发现"还是随机"，是这类写法最典型的后果。 */
    temperature: typeof profile.temperature === 'number' ? profile.temperature : undefined,
  }
}

/** 按 id 取模型；缺省时取第一个可用模型（有密钥，或本地模型不需要密钥）。 */
export function resolveEngineModel(modelId?: string): ResolvedEngineModel {
  const models = loadEngineModels()
  const found = modelId ? models.find((m) => m.id === modelId) : undefined
  // 原来这里只找 apiKey：只配了一个 Ollama / 本地模型的用户，默认解析永远失败，
  // 哪怕界面上明明选好了模型。可用判据必须和下面那条抛错判据一致。
  const profile = found || models.find((m) => m.modelName && (m.apiKey || m.protocol === 'local'))
  if (!profile) throw new Error('models.json 里没有可用模型（请先在设置里配置一个模型）')
  if (!profile.apiKey && profile.protocol !== 'local') {
    throw new Error(`模型「${profile.name || profile.id}」没有 API Key`)
  }
  return toEngineModel(profile)
}

/**
 * 按渲染层发来的 wuqiao 键取模型。
 *
 * 渲染层沿用 wuqiao 的 `{providerID, modelID}` 形状：
 * providerID 是 wuqiao 配置里的 provider 键（custom-deepseek-2 这类），
 * modelID 是 profile.modelName（deepseek-v4-pro 这类），都不是 models.json 的 id。
 * 所以不能拿 modelID 去 find(m.id)；必须用同一份 naming 规则把 models 算一遍再配对。
 */
export function resolveEngineModelByKey(providerID?: string, modelID?: string): ResolvedEngineModel {
  const models = loadEngineModels()
  if (modelID) {
    const usable = models.filter((m) => m.baseUrl && m.modelName)
    const names = wuqiaoProviderNames(usable)
    const idx = usable.findIndex((m, i) =>
      m.modelName === modelID && (!providerID || names[i] === providerID))
    if (idx >= 0) return toEngineModel(usable[idx])
    // provider 名对不上（例如用户改过 label）时按 modelName 唯一匹配
    const byModel = models.filter((m) => m.modelName === modelID)
    if (byModel.length === 1) return toEngineModel(byModel[0])
  }
  return resolveEngineModel()
}


