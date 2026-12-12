import type {
  LLMProvider,
  CompletionOptions,
  CompletionResult,
  StreamOptions,
  ChatMessage,
  TokenUsage,
} from './provider.interface'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { readSsePayloads } from './sse'
import {
  ABORTED_MESSAGE,
  COMPLETE_TIMEOUT_MS,
  STREAM_INTERRUPTED_MESSAGE,
  httpErrorMessage,
  isAbortError,
  readJsonBody,
  wrapTransportError,
} from './request'

/** baseUrl 已经带 /v1 时不要再拼一层 */
function chatEndpoint(model: ModelProfile): string {
  const base = (model.baseUrl || '').trim().replace(/\/+$/, '')
  return base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
}

/** 请求体基线：模型标识、会话消息、上限 token 数与流式开关；思考/采样选项在 buildBody 里追加 */
function buildBaseBody(
  model: ModelProfile,
  messages: ChatMessage[],
  opts: CompletionOptions,
  stream: boolean
): Record<string, unknown> {
  return {
    model: model.modelName,
    messages,
    max_tokens: opts.maxTokens ?? model.maxTokens,
    stream,
  }
}

/**
 * 请求体。thinking 三态：true 显式开、false 显式关（否则 temperature 会被静默忽略）、
 * undefined 保持不表态，照常发 temperature。
 */
function buildBody(
  model: ModelProfile,
  messages: ChatMessage[],
  opts: CompletionOptions,
  stream: boolean
): Record<string, unknown> {
  const body = buildBaseBody(model, messages, opts, stream)

  if (opts.thinking === true) {
    body.thinking = { type: 'enabled' }
  } else {
    if (opts.thinking === false) body.thinking = { type: 'disabled' }
    body.temperature = opts.temperature ?? model.temperature
  }

  if (opts.responseFormat) body.response_format = opts.responseFormat
  return body
}

const stripThink = (text: string): string => text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()

interface Delta {
  content?: string
  reasoning_content?: string
}

interface ChunkPayload {
  choices?: Array<{ delta?: Delta; message?: { content?: string } }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

function usageOf(payload: ChunkPayload): TokenUsage | undefined {
  const usage = payload.usage
  if (!usage) return undefined
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
  }
}

export class OpenAIProvider implements LLMProvider {
  async complete(model: ModelProfile, messages: ChatMessage[], opts: CompletionOptions): Promise<CompletionResult> {
    let res: Response
    try {
      res = await fetch(chatEndpoint(model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` },
        body: JSON.stringify(buildBody(model, messages, opts, false)),
        signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS),
      })
    } catch (error) {
      throw wrapTransportError(error)
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { success: false, content: '', error: httpErrorMessage('OpenAI 兼容接口', res.status, body) }
    }

    const data = await readJsonBody<ChunkPayload>(res)
    return {
      success: true,
      content: stripThink(data.choices?.[0]?.message?.content ?? ''),
      usage: usageOf(data),
    }
  }

  async stream(model: ModelProfile, messages: ChatMessage[], opts: StreamOptions): Promise<void> {
    try {
      const res = await fetch(chatEndpoint(model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${model.apiKey}` },
        body: JSON.stringify(buildBody(model, messages, opts, true)),
        signal: opts.signal,
      })

      if (!res.ok) {
        const body = await res.text().catch(() => '')
        opts.onError(httpErrorMessage('OpenAI 兼容接口', res.status, body))
        return
      }
      if (!res.body) {
        opts.onError('无法读取响应流')
        return
      }

      let fullText = ''
      let inThinking = false

      /** 把一帧 delta 翻成要发给 UI 的文本：思维链包在 <think> 里 */
      const emit = (delta: Delta | undefined) => {
        if (!delta) return
        let chunk = ''
        if (delta.reasoning_content) {
          if (!inThinking) {
            inThinking = true
            chunk += '<think>\n'
          }
          chunk += delta.reasoning_content
        }
        if (delta.content != null) {
          if (inThinking) {
            inThinking = false
            chunk += '\n</think>\n\n'
          }
          chunk += delta.content
        }
        if (!chunk) return
        fullText += chunk
        opts.onChunk(chunk)
      }

      let sawDone = false
      for await (const payload of readSsePayloads(res.body)) {
        if (payload === '[DONE]') { sawDone = true; break }
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ finish_reason?: string | null; delta?: Delta }>
          }
          if (parsed.choices?.[0]?.finish_reason) { sawDone = true; break }
          emit(parsed.choices?.[0]?.delta)
        } catch {
          // 单帧坏掉不影响整条流
        }
      }

      /* 连接正常关闭 ≠ 模型说完了。代理超时、服务端崩溃都会让 for await 正常结束；
       * 收到 `[DONE]` 或任意 finish_reason 才算完成，否则明确报错，让内容保留为草稿。 */
      if (!sawDone) {
        throw new Error(STREAM_INTERRUPTED_MESSAGE)
      }

      if (inThinking) {
        const closing = '\n</think>\n\n'
        fullText += closing
        opts.onChunk(closing)
      }

      opts.onDone(stripThink(fullText))
    } catch (error) {
      opts.onError(isAbortError(error) ? ABORTED_MESSAGE : error instanceof Error ? error.message : String(error))
    }
  }
}
