/**
 * 原生引擎的本地 HTTP 兼容层。
 *
 * 渲染层已经有一整套按 wuqiao REST/SSE 写好的适配（会话、问题卡片、工具卡、
 * 压缩状态），所以这里不新造一套 IPC 协议，而是把原生 Agent 包成同样的
 * `/session` + `/event` 接口。好处是 UI 与 store 零改动，回退 wuqiao 也只是
 * 换一个端口来源。
 *
 * 只实现渲染层真正调用的端点；没有用到的 wuqiao API 不假装实现。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { NativeAgentSession, deleteStoredSession, isValidSessionId, storedSessionProject } from './agent-session'
import { abortTurnOnDisconnect } from './session-guards'
import { getApiToken } from '../agent-api'
import type { ToolRuntime } from './tools/runtime'

export interface NativeEngineServer {
  port: number
  close: () => Promise<void>
  sessions: Map<string, NativeAgentSession>
}

interface JsonBody {
  [key: string]: unknown
}

function readBody(req: IncomingMessage): Promise<JsonBody> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 32 * 1024 * 1024) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw) as JsonBody) } catch { reject(new Error('请求体不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
  })
  res.end(body)
}

function sendEmpty(res: ServerResponse, status = 200): void {
  res.writeHead(status, { 'access-control-allow-origin': '*' })
  res.end()
}

function matchPath(pathname: string, pattern: RegExp): RegExpMatchArray | null {
  return pathname.match(pattern)
}

/**
 * 把「这一条 /message 的客户端断开」接到「中止本轮」上，返回「请求正常结束」标记函数。
 *
 * 注意：判定逻辑在 session-guards.ts（脱离 electron 可测）；这里只是 HTTP 层的接线。
 */

/**
 * 起一个只监听 127.0.0.1 的原生引擎服务。
 * `runtime` 已经按项目加载好；工具执行时会把项目目录注入 WUQIAO_BOOK_DIR。
 */
export async function startNativeEngineServer(
  projectPath: string,
  runtime: ToolRuntime,
): Promise<NativeEngineServer> {
  const sessions = new Map<string, NativeAgentSession>()
  const sseClients = new Set<ServerResponse>()
  /* 与本机 Agent API 共用一个 token 文件。这里**必须**校验：
   * 引擎端点能建会话、发消息（模型带工具可写任意项目文件）、PATCH 权限、删会话，
   * 127.0.0.1 对同机所有进程可见，不校验就是一条本地提权链。 */
  const authToken = getApiToken()

  const broadcast = (event: Record<string, unknown>): void => {
    const payload = `data: ${JSON.stringify(event)}\n\n`
    for (const client of sseClients) {
      try { client.write(payload) } catch { sseClients.delete(client) }
    }
  }

  const server: Server = createServer(async (req, res) => {
    const method = req.method || 'GET'
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    /**
     * 取一个会话，不存在就**从 transcript 续上**。
     *
     * 换书 / 改模型配置 / 退出都会 stop 引擎（进程内的会话 Map 随之清空），
     * 而渲染层的会话还记着旧 id。以前这里直接返回 undefined → 404，
     * 于是「回书架再回来接着聊」的第一句必定报错，而且之后每一句都报同一个错
     * （id 一直没被清），只能新开对话——上下文全丢。
     * 会话本来就落盘，读回来续上是它的本意；只有 transcript 没了（被删 / 被清）
     * 或者它属于**另一本书**（不能把 A 书的记忆带进 B 书）时才算真失效。
     */
    const openSession = (id: string): NativeAgentSession | undefined => {
      const live = sessions.get(id)
      if (live) return live
      if (!isValidSessionId(id)) return undefined
      const ownedBy = storedSessionProject(id)
      if (!ownedBy) return undefined
      const same = (a: string) => path.resolve(a).replace(/\\/g, '/').toLowerCase()
      if (same(ownedBy) !== same(projectPath)) return undefined
      const restored = new NativeAgentSession(id, projectPath, runtime)
      restored.subscribe(broadcast)
      sessions.set(id, restored)
      console.log(`[engine] 会话 ${id} 已从磁盘续上（引擎重启前的那段上下文还在）`)
      return restored
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type, x-agent-token',
      })
      res.end()
      return
    }

    try {
      if (method === 'GET' && pathname === '/global/health') {
        sendJson(res, 200, { healthy: true, version: 'native-1.0' })
        return
      }

      /* 健康检查保持公开（启动探活不需要凭据，也不泄露任何数据）；
       * 其余端点一律要求 x-agent-token。 */
      if (req.headers['x-agent-token'] !== authToken) {
        sendJson(res, 401, { error: { message: 'Unauthorized' } })
        return
      }
      if (method === 'GET' && pathname === '/event') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'access-control-allow-origin': '*',
        })
        res.write(': connected\n\n')
        sseClients.add(res)
        const heartbeat = setInterval(() => {
          try { res.write(': ping\n\n') } catch { /* 下一轮清理 */ }
        }, 15000)
        req.on('close', () => {
          clearInterval(heartbeat)
          sseClients.delete(res)
        })
        return
      }

      if (method === 'POST' && pathname === '/session') {
        const body = await readBody(req)
        const id = `ses_native_${randomUUID().replace(/-/g, '').slice(0, 20)}`
        const session = new NativeAgentSession(id, projectPath, runtime, {
          providerID: typeof body.providerID === 'string' ? body.providerID : undefined,
          modelID: typeof body.modelID === 'string' ? body.modelID : undefined,
        })
        session.subscribe(broadcast)
        sessions.set(id, session)
        sendJson(res, 200, { id, slug: id, projectID: projectPath, directory: projectPath })
        return
      }

      if (method === 'GET' && pathname === '/session/status') {
        const status: Record<string, unknown> = {}
        for (const [id, session] of sessions) status[id] = { type: session.isBusy() ? 'busy' : 'idle' }
        sendJson(res, 200, status)
        return
      }

      const messageMatch = matchPath(pathname, /^\/session\/([^/]+)\/message$/)
      if (method === 'POST' && messageMatch) {
        const id = decodeURIComponent(messageMatch[1])
        const session = openSession(id)
        if (!session) return sendJson(res, 404, { error: { message: `会话不存在：${id}` } })
        const body = await readBody(req)
        const rawParts = (body.parts || []) as Array<{ type?: string; text?: string; mime?: string; filename?: string; url?: string }>
        const text = rawParts.map((p) => (p?.type === 'text' ? String(p.text || '') : '')).join('') || ''
        const attachments = rawParts
          .filter((p) => p?.type === 'file' && p.url)
          .map((p) => ({ mime: String(p.mime || ''), filename: p.filename, url: String(p.url) }))
        const model = (body.model || {}) as { providerID?: string; modelID?: string; variant?: string }
        const finishDisconnect = abortTurnOnDisconnect(req, () => session.abort())
        let result: Awaited<ReturnType<typeof session.send>>
        try {
          result = await session.send(text, model, model.variant, attachments)
        } finally {
          finishDisconnect()
        }
        sendJson(res, 200, result)
        return
      }

      const abortMatch = matchPath(pathname, /^\/session\/([^/]+)\/abort$/)
      if (method === 'POST' && abortMatch) {
        openSession(decodeURIComponent(abortMatch[1]))?.abort()
        sendEmpty(res)
        return
      }

      const summarizeMatch = matchPath(pathname, /^\/session\/([^/]+)\/summarize$/)
      if (method === 'POST' && summarizeMatch) {
        const id = decodeURIComponent(summarizeMatch[1])
        const session = openSession(id)
        if (!session) return sendJson(res, 404, { error: { message: `会话不存在：${id}` } })
        const result = await session.summarize()
        sendJson(res, 200, result)
        return
      }

      const permissionReply = matchPath(pathname, /^\/session\/([^/]+)\/permissions\/([^/]+)$/)
      if (method === 'POST' && permissionReply) {
        const sessionId = decodeURIComponent(permissionReply[1])
        const permissionId = decodeURIComponent(permissionReply[2])
        const body = await readBody(req)
        const response = body.response === 'always' || body.response === 'reject' ? body.response : 'once'
        const session = openSession(sessionId)
        if (!session) return sendJson(res, 404, { error: { message: `会话不存在：${sessionId}` } })
        if (!session.answerPermission(permissionId, response)) {
          return sendJson(res, 404, { error: { message: `权限请求不存在：${permissionId}` } })
        }
        sendEmpty(res)
        return
      }

      const sessionMatch = matchPath(pathname, /^\/session\/([^/]+)$/)
      if (method === 'PATCH' && sessionMatch) {
        const id = decodeURIComponent(sessionMatch[1])
        const session = openSession(id)
        if (!session) return sendJson(res, 404, { error: { message: `会话不存在：${id}` } })
        const body = await readBody(req)
        const raw = body.permission as unknown
        const rules = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? (raw as { rules?: unknown }).rules : undefined)
        if (Array.isArray(rules)) {
          session.setPermissionRules(rules as Parameters<typeof session.setPermissionRules>[0])
        }
        sendEmpty(res)
        return
      }
      if (method === 'DELETE' && sessionMatch) {
        const id = decodeURIComponent(sessionMatch[1])
        /* 只有合法 id 才碰盘：deleteStoredSession 内部也会校验，这里再挡一次，
         * 免得把「一个乱传的 id」当成「删掉一个会话」静默成功。 */
        if (!isValidSessionId(id)) return sendJson(res, 400, { error: { message: '会话 id 不合法' } })
        sessions.get(id)?.dispose()
        sessions.delete(id)
        deleteStoredSession(id)
        sendEmpty(res)
        return
      }

      const questionReply = matchPath(pathname, /^\/question\/([^/]+)\/reply$/)
      if (method === 'POST' && questionReply) {
        const id = decodeURIComponent(questionReply[1])
        const body = await readBody(req)
        const answers = Array.isArray(body.answers) ? body.answers as string[][] : []
        for (const session of sessions.values()) {
          if (session.answerQuestion(id, answers)) return sendEmpty(res)
        }
        sendJson(res, 404, { error: { message: `问题不存在：${id}` } })
        return
      }

      const questionReject = matchPath(pathname, /^\/question\/([^/]+)\/reject$/)
      if (method === 'POST' && questionReject) {
        const id = decodeURIComponent(questionReject[1])
        for (const session of sessions.values()) {
          if (session.rejectQuestion(id)) return sendEmpty(res)
        }
        sendEmpty(res, 404)
        return
      }

      sendJson(res, 404, { error: { message: `原生引擎未实现：${method} ${pathname}` } })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[engine] ${method} ${pathname} 失败：${message}`)
      if (!res.headersSent) sendJson(res, 500, { error: { message } })
      else res.end()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const port = (server.address() as AddressInfo).port
  console.log(`[engine] 原生引擎就绪: http://127.0.0.1:${port} (${projectPath})`)

  return {
    port,
    sessions,
    close: async () => {
      for (const client of sseClients) {
        try { client.end() } catch { /* 已关 */ }
      }
      sseClients.clear()
      /* `server.close()` 只是「不再接新连接」，已建立的 keep-alive / SSE / 正在跑的
       * POST 会把它拖住——退出时 before-quit 在 await 这个 Promise，就是「点关闭没反应」。
       * 引擎本来就要停了，把所有连接直接掐掉（会话的 abort 由下面 dispose 收尾）。 */
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      for (const session of sessions.values()) session.dispose()
      sessions.clear()
    },
  }
}
