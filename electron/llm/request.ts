import { ProviderError, type ProviderErrorKind } from './provider.interface'

/** 非流式请求的总时长上限：端点接了连接却不回时，不能让 await 永远挂着 */
export const COMPLETE_TIMEOUT_MS = 120_000

/** 用户取消时界面上看到的固定文案；不带上游英文错误名 */
export const ABORTED_MESSAGE = '已取消生成'

/** 流在收到结束标记前被掐断：半截正文不能被当成完整稿保存 */
export const STREAM_INTERRUPTED_MESSAGE =
  '模型连接在输出完成前中断（HTTP 流已关闭）。已生成的内容未保存，请重试或换模型。'

/** 把底层错误归到契约的失败类别上；ProviderError 自带类别，其余按错误名辨认 */
export function providerErrorKind(error: unknown): ProviderErrorKind {
  if (error instanceof ProviderError) return error.kind
  const name = error instanceof Error ? error.name : ''
  if (name === 'AbortError') return 'aborted'
  if (name === 'TimeoutError') return 'timeout'
  return 'network'
}

export function isAbortError(error: unknown): boolean {
  return providerErrorKind(error) === 'aborted'
}

/** 连接层抛上来的错误统一包成 ProviderError，类别交给上层识别 */
export function wrapTransportError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error
  const kind = providerErrorKind(error)
  return new ProviderError(kind, error instanceof Error ? error.message : String(error))
}

/** 上游正文截取一段附在提示后面，方便对着服务端返回排查 */
function snippet(body: string): string {
  const text = body.trim()
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

/**
 * 非 2xx 的可读提示。状态码先归类成一句能念给用户听的话，
 * 再附上上游返回片段；正文为空就不拼冒号。
 */
export function httpErrorMessage(label: string, status: number, body: string): string {
  const detail = snippet(body)
  switch (status) {
    case 401:
      return `${label}鉴权失败（401）：密钥无效或未填写${detail ? `。${detail}` : ''}`
    case 403:
      /* 403 不一定是 key 错：中转/模型会因地区、账号权限、模型可用性拒绝。
       * 原来和 401 共用“密钥无效”，会把“地区不可用”误报成 key 坏了。 */
      return `${label}请求被拒绝（403）：密钥可能无效，或模型/账号/地区受限${detail ? `。${detail}` : ''}`
    case 404:
      return `${label}端点或模型不存在（404）：请检查地址与模型名${detail ? `。${detail}` : ''}`
    case 429:
      return `${label}请求被限流（429）：稍后再试${detail ? `。${detail}` : ''}`
    default:
      return `${label}调用失败（${status}）${detail ? `：${detail}` : ''}`
  }
}

/** 先取文本再解析，解析失败时把非 JSON 的片段带进错误，而不是抛一个空的 SyntaxError */
export async function readJsonBody<T>(res: Response): Promise<T> {
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new ProviderError('parse', `返回内容不是 JSON：${snippet(text) || res.statusText}`)
  }
}
