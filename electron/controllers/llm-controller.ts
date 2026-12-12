import { BrowserWindow, shell } from 'electron'
import fs from 'fs'
import path from 'path'
import {
  DEFAULT_GLOBAL_CONFIG,
  GLOBAL_CONFIG_PATH,
  MODELS_CONFIG_PATH,
  readJsonFile,
  writeJsonFile,
} from '../utils/config-utils'
import type {
  GlobalConfig,
  ModelConfigFile,
  ModelProfile,
  ProviderConfig,
  CatalogModel,
  LLMRequest,
  ModelSaveResult,
} from '../../src/shared/ipc-channels'
import { normalizeModelConfig, providerFromModel, providerGroupKey } from '../../src/shared/provider-config'
import { LLMFactory } from '../llm/llm-factory'
import { ensureWuQiaoConfig, restartWuQiaoServeIfRunning } from '../wuqiao-manager'
import { resolveModelCapabilities } from '../model-capabilities'
import { applyProxyToEnv } from '../utils/proxy'
import type { HandlerTable } from '../ipc/route'
import { providerErrorKind } from '../llm/request'

/**
 * 模型配置与生成的 IPC 层。
 *
 * 两条不变量贯穿全文件：
 *   · **models.json 是唯一真源**，wuqiao.json 由它确定性派生；写完派生文件要重启 serve，
 *     否则跑着的进程还在用旧 key（换 key 后会一直 401）。
 *   · **写盘带版本号**（mtime+size）。版本不符就拒写并把冲突交给渲染侧，
 *     绝不静默覆盖别人的改动。
 *
 * 通道处理体集中在 `llmRoutes` 路由表里；模型配置文件的文件监听由 `startModelWatching`
 * 显式启动，模块本身在 import 时不建立任何监听。
 */

const STREAM_TIMEOUT_NOTE = '模型在 120 秒内没有返回任何内容——端点可能挂住了，或模型名/密钥不对。'

/** 进行中的流式请求：requestId → 中止控制器。模块级持有，取消通道按 requestId 取回 */
const activeStreams = new Map<string, AbortController>()

// ── 读写 ────────────────────────────────────────────────────

/**
 * 读取整份模型配置（模型 + 提供商）。
 * 旧版是平铺数组；normalizeModelConfig 会补出 ProviderConfig / providerId，
 * 并把新版对象回写一次。之后每次读写都以对象为唯一形状。
 */
function readModelConfigFile(): ModelConfigFile {
  const raw = readJsonFile<unknown>(MODELS_CONFIG_PATH, [])
  const { file, changed } = normalizeModelConfig(raw)
  if (changed) {
    // 第一次从平铺数组迁成对象前留一份原文件；迁移失败或字段被误删时还能找回密钥。
    try {
      if (fs.existsSync(MODELS_CONFIG_PATH) && !fs.existsSync(`${MODELS_CONFIG_PATH}.bak`)) {
        fs.copyFileSync(MODELS_CONFIG_PATH, `${MODELS_CONFIG_PATH}.bak`)
      }
    } catch (error) {
      console.warn('[LLM] models.json 备份失败（不阻塞迁移）:', error)
    }
    writeJsonFile(MODELS_CONFIG_PATH, file)
  }
  return file
}

/**
 * 读取用户配置的模型，剔除已下线的用途、补齐上下文窗口。
 * 补齐只发生在返回值里，不回写用户文件；用户显式填的值优先。
 */
function loadModelConfigs(): ModelProfile[] {
  const stored = readModelConfigFile().models
  const result: ModelProfile[] = []

  for (const model of stored) {
    // 持久化文件里可能还留着旧值（'embedding' 已从类型里去掉），所以按 string[] 处理
    const purposes = (model.purposes ?? []) as string[]
    // 向量用途已下线：只声明 embedding 的模型没有消费者，留在列表里会被误选为生成模型
    if (purposes.length === 1 && purposes[0] === 'embedding') continue

    const kept = purposes.filter(purpose => purpose !== 'embedding')
    const usable: ModelProfile =
      kept.length === purposes.length ? model : { ...model, purposes: kept as ModelProfile['purposes'] }

    if (usable.contextWindow) {
      result.push(usable)
      continue
    }
    const { contextWindow } = resolveModelCapabilities(usable)
    result.push(contextWindow ? { ...usable, contextWindow } : usable)
  }

  return result
}

/** 提供商实体：保留模型删空后的端点/密钥/名字。 */
function loadProviderConfigs(): ProviderConfig[] {
  return readModelConfigFile().providers
}

function saveModelConfigs(config: ModelConfigFile): void {
  writeJsonFile(MODELS_CONFIG_PATH, config)
  // 派生文件有变化才重启：内容没变就不该打断正在进行的对话
  if (ensureWuQiaoConfig()) restartWuQiaoServeIfRunning()
}

/** 新模型可能还没 providerId；按 id / 分组键挂到已有提供商，找不到就新建一个。 */
function ensureProviderForModel(
  config: ModelConfigFile,
  model: ModelProfile,
): ProviderConfig {
  const existing = model.providerId
    ? config.providers.find(p => p.id === model.providerId)
    : undefined
  const matched = existing
    ?? config.providers.find(p => providerGroupKey(p) === providerGroupKey(model))
  if (matched) {
    model.providerId = matched.id
    const union = new Set([...matched.purposes, ...(model.purposes ?? [])])
    if (union.size !== matched.purposes.length) matched.purposes = [...union]
    return matched
  }
  const provider = providerFromModel(model)
  config.providers.push(provider)
  model.providerId = provider.id
  return provider
}

function findModel(modelId: string): ModelProfile | null {
  return loadModelConfigs().find(model => model.id === modelId) ?? null
}

/**
 * 版本号 = mtime 毫秒 + 字节数。
 * 不用内容哈希：这里只判「变没变」，哈希每次都要全量计算。
 * 同毫秒内的两次写由 size 兜底；真撞上说明内容本来就一致，代价只是白拒一次。
 */
function modelRevision(): string {
  try {
    const stat = fs.statSync(MODELS_CONFIG_PATH)
    return `${stat.mtimeMs}:${stat.size}`
  } catch {
    return '0:0' // 文件还不存在，也算一个合法版本
  }
}

function conflictError(): ModelSaveResult {
  return {
    success: false,
    conflict: true,
    revision: modelRevision(),
    error: `配置在别处被改过（版本不一致）。这次没有写入——请重新加载后再改，避免覆盖别人的改动。`,
  }
}

/** 没有 expectedRevision 表示不检查 */
function revisionMatches(expected?: string): boolean {
  return !expected || expected === modelRevision()
}

function broadcastModelsChanged(): void {
  const payload = { revision: modelRevision() }
  for (const win of BrowserWindow.getAllWindows()) {
    if (
      !win.isDestroyed() &&
      !win.webContents.isDestroyed()
    ) {
      win.webContents.send('llm:models-changed', payload)
    }
  }
}

/**
 * 盯住 models.json：外部改了就重载渲染侧列表。
 * 不区分是不是自己写的——自己和外部都只是「文件变了」，区分反而要维护额外状态。
 * 250ms 防抖，因为编辑器保存常触发多次事件。
 */
function watchModelsConfig(): void {
  try {
    const dir = path.dirname(MODELS_CONFIG_PATH)
    fs.mkdirSync(dir, { recursive: true })
    const fileName = path.basename(MODELS_CONFIG_PATH)
    let timer: NodeJS.Timeout | null = null

    fs.watch(dir, (_event, changed) => {
      if (changed && String(changed) !== fileName) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        broadcastModelsChanged()
      }, 250)
    })
  } catch (error) {
    // 监听失败不影响读写，只是失去自动收敛
    console.error('[LLM] models.json 监听失败（不影响正常使用）:', error)
  }
}

/** 由组合层在启动时调用：建立 models.json 的外部变更监听。import 时不触发 */
export function startModelWatching(): void {
  watchModelsConfig()
}

function applyProxyConfig(): void {
  applyProxyToEnv(process.env)
}

// ── 生成参数 ─────────────────────────────────────────────────

/** 请求参数覆盖模型默认值；maxTokens 缺省时整个字段不传，交给 provider 决定 */
function buildOptions(model: ModelProfile, request: LLMRequest, extra?: Record<string, unknown>) {
  const maxTokens = request.maxTokens ?? model.maxTokens
  return {
    temperature: request.temperature ?? model.temperature,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    responseFormat: request.responseFormat,
    thinking: request.thinking,
    ...extra,
  }
}

/** provider 层的原始错误作者看不懂；中止/超时套上一句可读提示，原文附在后面便于排查 */
function describeFailure(modelId: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const kind = providerErrorKind(error)
  const timedOut = kind === 'aborted' || kind === 'timeout' || /abort|timeout/i.test(raw)
  return timedOut ? `模型 ${modelId}：${STREAM_TIMEOUT_NOTE}原文：${raw}` : raw
}

// ── 模型目录拉取 ────────────────────────────────────────────

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const num = Number(value)
    if (Number.isFinite(num) && num > 0) return num
  }
  return undefined
}

/** 只认上游真的声明了的输入类型；image/vision/image_url 都算图片 */
function toInputTypes(raw: unknown): Array<'text' | 'image'> | undefined {
  if (!Array.isArray(raw)) return undefined
  const types = new Set<'text' | 'image'>()
  for (const item of raw) {
    const value = String(item).toLowerCase()
    if (value === 'text') types.add('text')
    else if (value === 'image' || value === 'vision' || value === 'image_url') types.add('image')
  }
  return types.size > 0 ? [...types] : undefined
}

/**
 * OpenRouter 会在模型上带 reasoning 描述档位；mandatory=true 表示思考关不掉。
 * 其它端点不返回这个字段，返回 undefined 让上层退回协议默认。
 */
function toReasoning(raw: unknown): CatalogModel['reasoning'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const source = raw as Record<string, unknown>
  return {
    mandatory: Boolean(source.mandatory),
    supported_efforts: Array.isArray(source.supported_efforts) ? source.supported_efforts.map(String) : undefined,
    default_effort: typeof source.default_effort === 'string' ? source.default_effort : undefined,
  }
}

/** 把各家的 /models 条目收敛成目录候选形态 */
function normalizeCatalogEntry(entry: unknown): CatalogModel | null {
  if (!entry || typeof entry !== 'object') return null
  const item = entry as Record<string, unknown>
  const id = String(item.id ?? item.name ?? '')
  if (!id) return null

  const contextWindow = firstNumber(
    item.context_length,
    (item.top_provider as Record<string, unknown> | undefined)?.context_length,
    item.context_window,
    item.max_context_length,
    item.max_input_tokens
  )
  const maxTokens = firstNumber(
    (item.top_provider as Record<string, unknown> | undefined)?.max_completion_tokens,
    item.max_output_tokens,
    item.max_completion_tokens,
    item.max_tokens
  )
  const arch = item.architecture as Record<string, unknown> | undefined
  const input = toInputTypes(arch?.input_modalities ?? item.input_modalities ?? item.modalities)
  const reasoning = toReasoning(item.reasoning)

  return {
    id,
    name: String(item.name ?? id),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(input ? { input } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

function modelsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  return base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`
}

// ── 路由表 ───────────────────────────────────────────────────

export const llmRoutes: HandlerTable = {
  'llm:generate': async ([request]) => {
    applyProxyConfig()
    const model = findModel(request.modelId)
    if (!model) return { success: false, content: '', error: '未找到模型配置' }
    try {
      return await LLMFactory.getProvider(model).complete(model, request.messages, buildOptions(model, request))
    } catch (error) {
      return { success: false, content: '', error: describeFailure(request.modelId, error) }
    }
  },

  'llm:generate-stream': async ([requestId, request], event) => {
    applyProxyConfig()
    const model = findModel(request.modelId)
    // 渲染侧靠 started:false 收尾；这里不发 done 也不发 error
    if (!model) return { requestId, started: false }

    const controller = new AbortController()
    activeStreams.set(requestId, controller)
    // 窗口可能在流结束前被关掉，send 前必须确认（对已销毁的 webContents 发消息会抛）
    const sender = event.sender
    const finish = () => {
      activeStreams.delete(requestId)
    }

    try {
      LLMFactory.getProvider(model).stream(model, request.messages, {
        ...buildOptions(model, request),
        signal: controller.signal,
        onChunk: chunk => {
          if (!sender.isDestroyed()) sender.send('llm:stream-chunk', { requestId, chunk })
        },
        onDone: (fullText, usage) => {
          if (!sender.isDestroyed()) sender.send('llm:stream-done', { requestId, fullText, usage })
          finish()
        },
        onError: error => {
          if (!sender.isDestroyed()) sender.send('llm:stream-error', { requestId, error })
          finish()
        },
      })
    } catch (error) {
      // provider 同步抛出：收掉登记，并把错误当作流结束报回去
      finish()
      if (!sender.isDestroyed()) {
        sender.send('llm:stream-error', { requestId, error: describeFailure(request.modelId, error) })
      }
    }

    return { requestId, started: true }
  },

  'llm:cancel': async ([requestId]) => {
    const controller = activeStreams.get(requestId)
    if (!controller) return { success: false }
    controller.abort()
    activeStreams.delete(requestId)
    return { success: true }
  },

  /**
   * 在系统默认程序里打开 models.json。
   * 不收参数：路径由主进程自己算，渲染侧无法借此启动任意程序。
   * shell.openPath 失败时返回错误文本（成功是空串），所以必须看返回值而不是等它抛。
   */
  'llm:open-models-config': async () => {
    try {
      const error = await shell.openPath(MODELS_CONFIG_PATH)
      return error ? { success: false, error } : { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:list-models': async () => loadModelConfigs(),

  'llm:list-providers': async () => loadProviderConfigs(),

  'llm:models-revision': async () => modelRevision(),

  'llm:save-model': async ([model, expectedRevision]) => {
    if (!revisionMatches(expectedRevision)) return conflictError()
    try {
      const config = readModelConfigFile()
      const index = config.models.findIndex(item => item.id === model.id)
      if (index >= 0) config.models[index] = model
      else config.models.push(model)
      ensureProviderForModel(config, index >= 0 ? config.models[index] : model)
      saveModelConfigs(config)
      // 必须回新版本，否则连续第二笔会被自己刚写出的版本拒掉
      return { success: true, revision: modelRevision() }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:save-provider': async ([provider, expectedRevision]) => {
    if (!revisionMatches(expectedRevision)) return conflictError()
    try {
      const config = readModelConfigFile()
      const index = config.providers.findIndex(item => item.id === provider.id)
      if (index < 0) return { success: false, error: '这个提供商已经不存在了。' }
      const next: ProviderConfig = {
        ...provider,
        purposes: provider.purposes?.length ? provider.purposes : config.providers[index].purposes,
      }
      config.providers[index] = next
      /* 模型上的端点/密钥是运行时事实，必须跟着提供商一起换；
       * 只改提供商而模型还拿旧 key，保存看起来成功、对话仍然 401。 */
      for (const model of config.models) {
        if (model.providerId !== next.id) continue
        model.provider = next.provider
        model.protocol = next.protocol
        model.baseUrl = next.baseUrl
        model.apiKey = next.apiKey
        if (next.providerLabel) model.providerLabel = next.providerLabel
        else delete model.providerLabel
      }
      saveModelConfigs(config)
      return { success: true, revision: modelRevision() }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:delete-model': async ([modelId, expectedRevision]) => {
    if (!revisionMatches(expectedRevision)) return conflictError()
    try {
      const config = readModelConfigFile()
      config.models = config.models.filter(model => model.id !== modelId)
      // 提供商不清：模型删空后 URL/密钥仍然留着，下一次添模型直接复用
      saveModelConfigs(config)
      return { success: true, revision: modelRevision() }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:delete-provider': async ([providerId, expectedRevision]) => {
    if (!revisionMatches(expectedRevision)) return conflictError()
    try {
      const config = readModelConfigFile()
      config.providers = config.providers.filter(provider => provider.id !== providerId)
      config.models = config.models.filter(model => model.providerId !== providerId)
      saveModelConfigs(config)
      return { success: true, revision: modelRevision() }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:set-default-model': async ([modelId]) => {
    try {
      const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
      writeJsonFile(GLOBAL_CONFIG_PATH, { ...config, defaultModelId: modelId })
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },

  'llm:get-default-model': async () => {
    const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
    return config.defaultModelId
  },

  /** 拉取端点模型目录（OpenAI 兼容 GET /v1/models） */
  'llm:fetch-models': async ([probe]) => {
    try {
      applyProxyConfig()
      if (!probe.baseUrl?.trim()) return { success: false, models: [], error: 'baseUrl 为空' }
      const url = modelsUrl(probe.baseUrl)

      let response: Response
      try {
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${probe.apiKey || ''}`, 'Content-Type': 'application/json' },
          // 没有超时的话端点挂住时 fetch 永不 settle，界面上按钮会一直转圈
          signal: AbortSignal.timeout(15_000),
        })
      } catch (error) {
        const name = error instanceof Error ? error.name : ''
        const message = name === 'TimeoutError'
          ? `请求超时（15 秒）——${url} 没有响应，确认地址可达`
          : `网络错误：${error instanceof Error ? error.message : String(error)}`
        return { success: false, models: [], error: message }
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        return { success: false, models: [], error: `HTTP ${response.status}: ${body.slice(0, 200)}` }
      }

      const data = await response.json().catch(() => null)
      const entries: unknown[] = Array.isArray(data?.data) ? data.data : []
      const models = entries.map(normalizeCatalogEntry).filter((item): item is CatalogModel => item !== null)

      // 200 但目录为空：说明端点没有目录能力，用户该手填模型，而不是反复点「获取」
      return { success: true, models, error: '', ...(models.length === 0 ? { emptyCatalog: true } : {}) }
    } catch (error) {
      return { success: false, models: [], error: String((error as Error)?.message ?? error) }
    }
  },

  'llm:test-connection': async ([model]) => {
    try {
      applyProxyConfig()
      /* 表单里“留空 = 不改动已有密钥”，测试时不能把空串直接发给上游：
       * 那会得到 401「密钥无效」，看起来像刚填的 key 坏了。
       * 按 id 回退到已保存的那份 key；新模型还没有落盘时才用表单里的。 */
      const saved = loadModelConfigs().find(m => m.id === model.id)
      const typedKey = (model.apiKey || '').trim()
      const probe = typedKey
        ? { ...model, apiKey: typedKey }
        : { ...model, apiKey: saved?.apiKey ?? '' }
      const result = await LLMFactory.getProvider(probe).complete(
        probe,
        [{ role: 'user', content: 'Say "hello" and nothing else.' }],
        { temperature: probe.temperature ?? 0.7, maxTokens: 10 }
      )
      // 成功时上游不会给原因，这里补空串让返回结构保持同一形状
      if (!result.success) return { success: false, error: result.error }
      return { success: true, error: '' }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  },
}
