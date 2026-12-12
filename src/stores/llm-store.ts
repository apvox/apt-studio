import { create } from 'zustand'
import { host } from '../services/ipc-client'
import type {
  ModelProfile,
  ProviderConfig,
  OkResult,
  TokenUsage,
  ChatMessagePayload,
} from '../shared/ipc-channels'

/**
 * 模型配置状态层。
 *
 * 分层理由：选择规则、并发基线、界面事实三者的生命周期不同，混在一个对象里
 * 会让"列表变了"和"选中项失效"互相牵制，所以拆开——
 *   · 纯函数层：模型列表 + 选中 id → 实际生效的模型（首选失效回落默认），不碰 IPC、不碰状态；
 *   · 基线层：models.json 的 revision 是乐观锁基线，不是界面事实，不进 store；
 *   · store 层：只存模型列表、默认 id、是否已加载三件事实，动作按拉取 / 落盘 / 选中 / 流式分组。
 *
 * 两件必须记住的事：
 *   1. 写 models.json 要带版本号（revision），主进程据此拒绝并发覆盖；
 *      每成功一版就记下来，下一笔拿新的去比——否则会被自己刚写的改动拒掉。
 *   2. models.json 被外部改动时由主进程推 `llm:models-changed`，
 *      这里只重载、不写盘，所以不会和外部写入成环。
 */

/**
 * 实际生效的模型：首选 preferredId；它已不在列表里时回落到 defaultId；两者都落空返回 null。
 * 回落规则集中在这一个函数里，界面与各 store 不再各自 `find` 一遍、各写一份兜底。
 */
export function resolveEffectiveModel(
  models: readonly ModelProfile[],
  preferredId: string | null | undefined,
  defaultId: string | null | undefined,
): ModelProfile | null {
  const hit = (id?: string | null) => (id ? models.find(m => m.id === id) : undefined)
  return hit(preferredId) ?? hit(defaultId) ?? null
}

/** 最近一次见到的 models.json 版本；只服务并发写入校验，不参与界面渲染 */
let revision: string | null = null

/** 采用主进程回传或推送里的新版本号，作为下一笔写入的基线 */
function applyRevision(rev?: string): void {
  if (rev) revision = rev
}

let watchAttached = false

/**
 * 外部改动订阅只挂一次，避免多个 store 实例重复监听。
 * `self=true` 表示这笔改动由本进程自己写入：写入路径成功后已经重载过列表，
 * 再重载一次是纯重复；这里只采纳它带回来的新 revision，不触发二次重载。
 */
function attachModelWatcher(onChanged: () => void): void {
  if (watchAttached) return
  watchAttached = true
  host.on('llm:models-changed', payload => {
    applyRevision(payload.revision)
    if (payload.self) return
    onChanged()
  })
}

type StreamChunkHandler = (chunk: string) => void
type StreamDoneHandler = (fullText: string, usage?: TokenUsage) => void
type StreamErrorHandler = (error: string) => void

/** 流式生成的回调；三种终结回调最多触发一次 */
type StreamCallbacks = {
  onChunk?: StreamChunkHandler
  onDone?: StreamDoneHandler
  onError?: StreamErrorHandler
}

interface GenerateOptions {
  responseFormat?: { type: string }
  thinking?: boolean
  maxTokens?: number
  temperature?: number
}

interface LlmModelState {
  models: ModelProfile[]
  /** 提供商实体：模型删空后仍保留 URL/密钥/名称 */
  providers: ProviderConfig[]
  defaultModelId: string | null
  loaded: boolean

  /** 启动期一次性拉取：模型列表 + 默认模型 id；已加载过直接返回 */
  load: () => Promise<void>
  /** 重新拉取模型列表与版本基线（外部改动或本地落盘成功后调用） */
  refresh: () => Promise<void>
  /** 新增或覆盖一条模型；版本冲突时抛错，磁盘未被改动 */
  upsertModel: (model: ModelProfile) => Promise<boolean>
  /** 同一提供商的多条模型：逐条落盘、只重载一次；有失败抛最后一条错误 */
  upsertProviderModels: (models: ModelProfile[]) => Promise<boolean>
  /** 更新提供商的端点/密钥/名称，并同步其下全部模型 */
  saveProvider: (provider: ProviderConfig) => Promise<boolean>
  removeModel: (modelId: string) => Promise<boolean>
  /** 连提供商配置带其下模型一起删除（模型删空本身不会删提供商） */
  removeProvider: (providerId: string) => Promise<boolean>
  setDefault: (modelId: string) => void
  /** 流式生成；返回本次请求 id */
  streamCompletion: (
    messages: ChatMessagePayload[],
    callbacks: StreamCallbacks,
    modelId?: string,
    options?: GenerateOptions
  ) => Promise<string>
  /** 连通性探测，结果直接来自主进程 */
  probeConnection: (model: ModelProfile) => Promise<OkResult>
}

const CONFLICT_HINT = '配置在别处被改过，这次没有写入。'

export const useLLMStore = create<LlmModelState>()((set, get) => ({
  models: [],
  providers: [],
  defaultModelId: null,
  loaded: false,

  load: async () => {
    if (get().loaded) return
    await get().refresh()
    if (!host.online) {
      set({ loaded: true })
      return
    }
    const defaultId = await host.invoke('llm:get-default-model')
    set({ defaultModelId: defaultId, loaded: true })
  },

  refresh: async () => {
    attachModelWatcher(() => void get().refresh())
    if (!host.online) return
    const [models, providers] = await Promise.all([
      host.invoke('llm:list-models'),
      host.invoke('llm:list-providers'),
    ])
    try {
      // 先读列表再取版本：旧版 models.json 会在第一次 list 时迁移并回写，
      // 先取版本会拿到迁移前的旧值，下一笔保存被自己刚写出的版本拒掉。
      revision = await host.invoke('llm:models-revision')
    } catch {
      // 取不到版本号就不做并发检查，不能因此卡住加载
    }
    set({ models, providers, loaded: true })
  },

  upsertModel: async model => {
    const result = await host.invoke('llm:save-model', model, revision ?? undefined)
    applyRevision(result.revision)
    if (result.conflict) {
      // 冲突表示磁盘没被改：必须抛出去，静默会让用户以为存成功了
      console.warn('[LLM] 保存被拒（版本冲突）:', result.error)
      throw new Error(result.error || CONFLICT_HINT)
    }
    if (result.success) await get().refresh()
    return result.success
  },

  upsertProviderModels: async models => {
    if (models.length === 0) return true
    let failure: string | undefined
    for (const model of models) {
      const result = await host.invoke('llm:save-model', model, revision ?? undefined)
      applyRevision(result.revision)
      if (!result.success) failure = result.error
    }
    await get().refresh()
    if (failure) throw new Error(failure || '保存失败')
    return true
  },

  saveProvider: async provider => {
    const result = await host.invoke('llm:save-provider', provider, revision ?? undefined)
    applyRevision(result.revision)
    if (result.conflict) {
      console.warn('[LLM] 提供商保存被拒（版本冲突）:', result.error)
      throw new Error(result.error || CONFLICT_HINT)
    }
    if (result.success) await get().refresh()
    return result.success
  },

  removeModel: async modelId => {
    const result = await host.invoke('llm:delete-model', modelId, revision ?? undefined)
    applyRevision(result.revision)
    if (result.conflict) {
      console.warn('[LLM] 删除被拒（版本冲突）:', result.error)
      throw new Error(result.error || CONFLICT_HINT)
    }
    if (!result.success) return false
    await get().refresh()
    if (get().defaultModelId === modelId) {
      set({ defaultModelId: null })
      void host.invoke('llm:set-default-model', null)
    }
    return true
  },

  removeProvider: async providerId => {
    const result = await host.invoke('llm:delete-provider', providerId, revision ?? undefined)
    applyRevision(result.revision)
    if (result.conflict) {
      console.warn('[LLM] 提供商删除被拒（版本冲突）:', result.error)
      throw new Error(result.error || CONFLICT_HINT)
    }
    if (!result.success) return false
    await get().refresh()
    const currentDefault = get().defaultModelId
    if (currentDefault && !get().models.some(model => model.id === currentDefault)) {
      set({ defaultModelId: null })
      void host.invoke('llm:set-default-model', null)
    }
    return true
  },

  setDefault: modelId => {
    const prev = get().defaultModelId
    set({ defaultModelId: modelId })
    // 主进程写盘可能失败（版本冲突 / 权限）。fire-and-forget 会让界面显示"已设为默认"，
    // 重启后又变回去；失败必须回滚并留痕。
    host.invoke('llm:set-default-model', modelId).then(r => {
      if (r?.success === false) {
        console.error('[LLM] 默认模型没写进去：', r.error)
        set({ defaultModelId: prev })
      }
    }).catch(e => {
      console.error('[LLM] 默认模型没写进去：', e)
      set({ defaultModelId: prev })
    })
  },

  streamCompletion: async (messages, callbacks, modelId, options) => {
    const target = modelId ?? get().defaultModelId
    if (!target) {
      callbacks.onError?.('未配置默认模型')
      return ''
    }

    const requestId = crypto.randomUUID()
    const unsubscribers: Array<() => void> = []
    let settled = false

    // 收尾幂等：重复调用不会重复解绑，也不会让终结回调触发两次
    const settle = () => {
      if (settled) return
      settled = true
      for (const off of unsubscribers) off()
      unsubscribers.length = 0
    }
    const fail = (message: string) => {
      if (settled) return
      callbacks.onError?.(message)
      settle()
    }

    unsubscribers.push(
      host.on('llm:stream-chunk', data => {
        if (data.requestId === requestId && !settled) callbacks.onChunk?.(data.chunk)
      }),
      host.on('llm:stream-done', data => {
        if (data.requestId !== requestId || settled) return
        callbacks.onDone?.(data.fullText, data.usage)
        settle()
      }),
      host.on('llm:stream-error', data => {
        if (data.requestId === requestId) fail(data.error)
      })
    )

    let started: { started?: boolean; error?: string } | undefined
    try {
      started = await host.invoke('llm:generate-stream', requestId, {
        modelId: target,
        messages,
        stream: true,
        maxTokens: options?.maxTokens,
        temperature: options?.temperature,
        responseFormat: options?.responseFormat as { type: 'json_object' | 'text' } | undefined,
        thinking: options?.thinking,
      })
    } catch (error) {
      settle()
      throw error
    }

    // 主进程遇到「模型不存在」只回 started:false，不发 done 也不发 error；
    // 不在这里兜住，三个监听就永远收不掉，界面会一直转圈。
    if (started?.started === false) {
      settle()
      throw new Error(started.error || '模型不存在或不可用（可能已从模型列表删除）')
    }

    return requestId
  },

  probeConnection: async model => host.invoke('llm:test-connection', model),
}))
