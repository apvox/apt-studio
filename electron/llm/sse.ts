/**
 * SSE 分帧：把 fetch 的字节流切成一条条 `data:` 负载。
 * 两家 provider 的流式都走这里，帧边界、CRLF、末尾残留只维护一份。
 */
export async function* readSsePayloads(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const payloadOf = (line: string): string | null => {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line
    if (!trimmed.startsWith('data:')) return null
    const payload = trimmed.slice(5).trim()
    /* `[DONE]` 必须原样交出去：它和"连接被掐断"是两件事，
     * provider 靠这个区分正常结束和半路断流，避免把截断的正文当完整稿保存。 */
    if (payload === '[DONE]') return '[DONE]'
    return payload || null
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const payload = payloadOf(line)
        if (payload) yield payload
      }
    }
    // 收尾：最后一行可能没有换行符
    for (const line of buffer.split('\n')) {
      const payload = payloadOf(line)
      if (payload) yield payload
    }
  } finally {
    reader.releaseLock()
  }
}
