import type {
  LLMProvider,
  CompletionOptions,
  CompletionResult,
  ChatMessage,
  StreamOptions,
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

interface GeminiPart {
  text?: string
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  }
}

const textOf = (payload: GeminiResponse): string =>
  payload.candidates
    ?.flatMap(candidate => candidate.content?.parts ?? [])
    .map(part => part.text ?? '')
    .join('') ?? ''

const usageOf = (payload: GeminiResponse): TokenUsage | undefined => {
  const meta = payload.usageMetadata
  if (!meta) return undefined
  return {
    promptTokens: meta.promptTokenCount ?? 0,
    completionTokens: meta.candidatesTokenCount ?? 0,
    totalTokens: meta.totalTokenCount ?? 0,
  }
}

export class GeminiProvider implements LLMProvider {
  /** Gemini 用 model 角色，system 单独提出来放 systemInstruction */
  private toContents(messages: ChatMessage[]) {
    const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = []
    let systemInstruction = ''
    for (const message of messages) {
      if (message.role === 'system') {
        systemInstruction = message.content
        continue
      }
      contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] })
    }
    return { contents, systemInstruction }
  }

  /** baseUrl 已经带 /v1beta 时不再拼一层 */
  private endpoint(model: ModelProfile, stream: boolean): string {
    const base = (model.baseUrl || '').trim().replace(/\/+$/, '')
    const root = base.endsWith('/v1beta') ? base : `${base}/v1beta`
    return `${root}/models/${model.modelName}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`
  }

  /** 采样参数：调用方显式传值才覆盖模型档默认值，缺省回落模型配置 */
  private buildGenerationConfig(opts: CompletionOptions, model: ModelProfile): Record<string, unknown> {
    const config: Record<string, unknown> = {}
    config.temperature = opts.temperature ?? model.temperature
    config.maxOutputTokens = opts.maxTokens ?? model.maxTokens
    return config
  }

  private buildBody(model: ModelProfile, messages: ChatMessage[], opts: CompletionOptions): Record<string, unknown> {
    const { contents, systemInstruction } = this.toContents(messages)
    const body: Record<string, unknown> = {
      contents,
      generationConfig: this.buildGenerationConfig(opts, model),
    }
    if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] }
    return body
  }

  private headers(model: ModelProfile): Record<string, string> {
    return { 'Content-Type': 'application/json', 'x-goog-api-key': model.apiKey }
  }

  async complete(model: ModelProfile, messages: ChatMessage[], opts: CompletionOptions): Promise<CompletionResult> {
    let res: Response
    try {
      res = await fetch(this.endpoint(model, false), {
        method: 'POST',
        headers: this.headers(model),
        body: JSON.stringify(this.buildBody(model, messages, opts)),
        signal: AbortSignal.timeout(COMPLETE_TIMEOUT_MS),
      })
    } catch (error) {
      throw wrapTransportError(error)
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { success: false, content: '', error: httpErrorMessage('Gemini', res.status, body) }
    }

    const data = await readJsonBody<GeminiResponse>(res)
    return { success: true, content: textOf(data), usage: usageOf(data) }
  }

  async stream(model: ModelProfile, messages: ChatMessage[], opts: StreamOptions): Promise<void> {
    try {
      const res = await fetch(this.endpoint(model, true), {
        method: 'POST',
        headers: this.headers(model),
        body: JSON.stringify(this.buildBody(model, messages, opts)),
        signal: opts.signal,
      })

      if (!res.ok) {
        const body = await res.text().catch(() => '')
        opts.onError(httpErrorMessage('Gemini', res.status, body))
        return
      }
      if (!res.body) {
        opts.onError(`Gemini 响应体为空（模型 ${model.modelName}），流读取已中断；请确认网络与代理连通后重试`)
        return
      }

      let fullText = ''
      let usage: TokenUsage | undefined
      let sawDone = false

      for await (const payload of readSsePayloads(res.body)) {
        if (payload === '[DONE]') { sawDone = true; break }
        try {
          const data = JSON.parse(payload) as GeminiResponse
          if (data.candidates?.[0]?.finishReason) sawDone = true
          const text = textOf(data)
          if (text) {
            fullText += text
            opts.onChunk(text)
          }
          usage = usageOf(data) ?? usage
        } catch {
          // 坏帧跳过
        }
      }

      if (!sawDone) {
        throw new Error(STREAM_INTERRUPTED_MESSAGE)
      }

      opts.onDone(fullText, usage)
    } catch (error) {
      opts.onError(isAbortError(error) ? ABORTED_MESSAGE : error instanceof Error ? error.message : String(error))
    }
  }
}
