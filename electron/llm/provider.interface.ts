import type { LLMResponse, ModelProfile, TokenUsage as ContractTokenUsage } from '../../src/shared/ipc-channels'

/** 各家上游的 token 计数字段名不同，统一成这三个数 */
export type TokenUsage = ContractTokenUsage

/** 渲染层传来的消息体；'system' 由各 provider 单独抽出，其余按 user/assistant 归类 */
export interface ChatMessage {
  role: string
  content: string
}

/** 补全入参。缺省字段不下发，交给 provider 与模型自己的默认值 */
export interface CompletionOptions {
  temperature: number
  /** 不传就不带这个字段 */
  maxTokens?: number
  responseFormat?: { type: string }
  /** true 显式开思考、false 显式关（关掉才能让 temperature 生效）、undefined 不表态 */
  thinking?: boolean
}

export interface StreamOptions extends CompletionOptions {
  /** 用户取消时中止上游请求；由调用方持有 AbortController */
  signal: AbortSignal
  onChunk: (chunk: string) => void
  onDone: (fullText: string, usage?: TokenUsage) => void
  onError: (error: string) => void
}

/**
 * 一次性补全的结果。
 * 直接复用 IPC 契约上的判别联合：这是同一次生成的同一份数据，
 * 没理由在边界两侧各写一个形状相同的结构，然后再靠人保证它们不漂。
 */
export type CompletionResult = LLMResponse

/**
 * 失败归类。归类决定界面往哪一类提示上靠，原始原因仍保留在 message 里，
 * 不让上层只能拿到一句被压扁的中文。
 */
export type ProviderErrorKind =
  /** 用户主动取消 */
  | 'aborted'
  /** 等到总时长上限也没有结果 */
  | 'timeout'
  /** 上游回了非 2xx */
  | 'http'
  /** 连接层失败：DNS、断网、端点不可达 */
  | 'network'
  /** 回体不是可解析的 JSON */
  | 'parse'
  /** 流正常关闭但没收到结束标记，正文可能被截断 */
  | 'interrupted'

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind
  readonly status?: number

  constructor(kind: ProviderErrorKind, message: string, status?: number) {
    super(message)
    this.name = 'ProviderError'
    this.kind = kind
    this.status = status
  }
}

/**
 * provider 契约。两家上游的差异（路径、鉴权头、消息角色、字段名）
 * 各自封在实现里，对上只暴露「一次性补全」与「流式输出」两件事。
 */
export interface LLMProvider {
  /** 一次性拿完整回复 */
  complete(model: ModelProfile, messages: ChatMessage[], opts: CompletionOptions): Promise<CompletionResult>
  /** 流式：文本走 onChunk，结束调 onDone；出错只调 onError，不再调 onDone */
  stream(model: ModelProfile, messages: ChatMessage[], opts: StreamOptions): Promise<void>
}
