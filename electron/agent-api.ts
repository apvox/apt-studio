/**
 * Agent API Server — 供外部工具调用 WuQiao 功能
 *
 * 在 Electron 主进程启动时注册，监听 localhost:18080。
 * 所有请求必须带 X-Agent-Token 头认证。
 * 工作流操作通过 IPC 转发给渲染进程执行。
 */
import { app, BrowserWindow } from 'electron'
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// ===== 配置 =====

const API_PORT = 18080
const API_HOST = '127.0.0.1'

/** 实际监听端口：18080 被别的软件占了就退到系统分配的空闲端口，
 *  并把端口写进文件 + 环境变量，工具侧按同一来源读，不会各猜一个。 */
let activePort: number | null = null

function portFilePath(): string {
  return path.join(app.getPath('userData'), 'wuqiao-api-port.json')
}

function publishPort(port: number): void {
  activePort = port
  // 工具（novel-core / novel_search_knowledge）在同一个进程里跑，直接读 env 最稳
  process.env.WUQIAO_API_PORT = String(port)
  try {
    fs.writeFileSync(portFilePath(), JSON.stringify({ port }, null, 2), 'utf-8')
  } catch (e) {
    console.warn('[Agent API] 端口文件写入失败（工具仍可用环境变量）:', e)
  }
}

export function getAgentApiPort(): number {
  return activePort ?? API_PORT
}

/** 从配置文件读取或生成 API Token——导出（wuqiao serve spawn 时经 env 传给工具——根治 token 路径猜测） */
export function getApiToken(): string {
  const configPath = path.join(app.getPath('userData'), 'wuqiao-api-token.json')
  try {
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
      if (data.token) return data.token
    }
  } catch { /* ignore */ }
  const token = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(configPath, JSON.stringify({ token }, null, 2), 'utf-8')
  console.log('[Agent API] 已生成新的 API Token')
  return token
}

// ===== 工具函数 =====

function json(res: http.ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function error(res: http.ServerResponse, msg: string, status = 400) {
  json(res, { success: false, error: msg }, status)
}

/** 通过 webContents 调用渲染进程的工具（原始实现，不要直接调——走下面的 callRenderer） */
async function rawCallRenderer(channel: string, ...args: unknown[]): Promise<unknown> {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) throw new Error('没有可用的窗口')

  // 旧引擎清理：agent:workflow / agent:workflow-status / agent:batchGenerate 分支已删（工作流体系移除）
  // 调试日志两条也删了（对应 HTTP 路由与渲染侧 handler 一并移除）。
  if (channel === 'project:open') {
    const projectPath = args[0] as string
    return win.webContents.executeJavaScript(
      `window.__agentProjectOpenHandler?.(${JSON.stringify(projectPath)})`
    )
  }
  if (channel === 'agent:create-project') {
    const [name, projectPath, genre, targetAudience] = args as string[]
    return win.webContents.executeJavaScript(
      `window.__agentCreateProjectHandler?.(${JSON.stringify(name)}, ${JSON.stringify(projectPath)}, ${JSON.stringify(genre)}, ${JSON.stringify(targetAudience)})`
    )
  }
  if (channel === 'agent:open-project-silent') {
    const projectPath = args[0] as string
    return win.webContents.executeJavaScript(
      `window.__agentProjectOpenSilentHandler?.(${JSON.stringify(projectPath)})`
    )
  }
  if (channel === 'agent:updateConfig') {
    const config = args[0] as Record<string, unknown>
    return win.webContents.executeJavaScript(
      `window.__agentUpdateConfigHandler?.(${JSON.stringify(config)})`
    )
  }

  // 其他 channel 走 preload 注入的 wuqiaoHost.invoke。
  // 必须用 preload 真实暴露的 `wuqiaoHost`；写成不存在的全局名会让路由层把 undefined
  // 包成 `{success:true}`，删除与统计接口会假成功或返回空结果。
  const argsJson = JSON.stringify(args)
  return win.webContents.executeJavaScript(
    `window.wuqiaoHost?.invoke(${JSON.stringify(channel)}, ...${argsJson})`
  )
}

/**
 * HTTP API (agent-api, :18080) 允许触达渲染层的通道白名单。
 *
 * 为什么要白名单：这些通道的 handler 在渲染进程里（要同步更新 React store），
 * 所以只能走 executeJavaScript；但通道名不能让 HTTP 请求方自己指定——
 * 若直接暴露 `invoke(channel, ...)`，等于把整个 preload 的 IPC 面
 * （100 个通道，含 fs:delete-file）挂在 :18080 上，拿到 token 就能删文件。
 *
 * 新增能力时在这里加一行，不要图省事放开成通配。
 */
const ALLOWED_CHANNELS = new Set([
  'books:delete',
  'kb:stats',
  'kb:search',
  'llm:generate',
  'project:open',
  'agent:create-project',
  'agent:open-project-silent',
  'agent:updateConfig',
  // /api/project/state 读项目配置（只读）。以前路由调了却没进白名单，这个接口 100% 500。
  'db:project-core-get',
])

/** 渲染进程卡住时不要让 HTTP 请求一直挂着 */
const RENDERER_TIMEOUT_MS = 15_000

async function callRenderer(channel: string, ...args: unknown[]): Promise<unknown> {
  if (!ALLOWED_CHANNELS.has(channel)) {
    throw new Error(
      `agent-api 不允许调用通道 ${channel}（白名单在 electron/agent-api.ts 的 ALLOWED_CHANNELS）`
    )
  }
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      rawCallRenderer(channel, ...args),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`渲染进程在 ${RENDERER_TIMEOUT_MS}ms 内没有响应通道 ${channel}`)),
          RENDERER_TIMEOUT_MS
        )
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// ===== 路由 =====

type RouteHandler = (body: Record<string, unknown>, query: Record<string, string>) => Promise<unknown>

interface Route { method: string; pattern: string; handler: RouteHandler; paramNames: string[] }

function defineRoutes(): Route[] {
  return [
    // -- 项目 --
    { method: 'POST', pattern: '/api/project/create', paramNames: [], handler: async (body) => {
      const { name, path: projectPath, genre, targetAudience } = body as { name: string; path: string; genre: string; targetAudience: string }
      if (!name || !projectPath) throw new Error('需要 name 和 path')
      return callRenderer('agent:create-project', name, projectPath, genre || '玄幻', targetAudience || '男频')
    }},
    { method: 'POST', pattern: '/api/project/open', paramNames: [], handler: async (body) => {
      const projectPath = body.projectPath as string
      if (!projectPath) throw new Error('需要 projectPath')
      return callRenderer('agent:open-project-silent', projectPath)
    }},
    { method: 'GET', pattern: '/api/project/state', paramNames: [], handler: async () => {
      return callRenderer('db:project-core-get')
    }},
    { method: 'POST', pattern: '/api/project/config', paramNames: [], handler: async (body) => {
      return callRenderer('agent:updateConfig', body)
    }},
    // 删除整本书（主进程 books:delete 内聚清理：停 watch/关 db/停 serve/清 recent/重试删）
    { method: 'POST', pattern: '/api/books/delete', paramNames: [], handler: async (body) => {
      const bookPath = (body as { bookPath?: string }).bookPath
      if (!bookPath) throw new Error('需要 bookPath')
      return callRenderer('books:delete', bookPath)
    }},

    // -- 章节（旧引擎清理：蓝图/草稿/生成 API 已删——章节以 章节内容/ 文件为准，见 /api/kb/search） --

    // V50: 助手对话（一句话驱动完整小说 agent）
    { method: 'POST', pattern: '/api/agent/chat', paramNames: [], handler: async (b) => {
      const body = b || {}
      const message = String(body.message ?? '')
      if (!message) return { success: false, error: '缺少 message' }
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) return { success: false, error: '没有可用的窗口' }
      const result = await win.webContents.executeJavaScript(
        `window.__agentChatHandler?.(${JSON.stringify(message)})`
      )
      return result ?? { success: false, error: 'renderer 未注册 __agentChatHandler' }
    }},
    // 旧引擎清理：finalize / logic-check / quality-loop / batch-generate / blueprint / architecture 路由已删（工作流体系移除）
    // 发布前清理：/api/debug/novel-write 已删——它会直接往当前项目写第 1 章，
    // 属于开发期临时接口，绝不能出现在 1.0 的本地 HTTP 面里。

    // -- 角色/伏笔/时间线（旧引擎清理：DB API 已删——3md 体系角色在人物库.md、伏笔在伏笔.md、时间线在时间线.jsonl） --

    // -- 导出（旧引擎清理：/api/export/txt 已删——导出走前端 ExportDialog/export-service（3md 文件导出）） --

    // -- 知识库 --
    { method: 'GET', pattern: '/api/kb/stats', paramNames: [], handler: async () => {
      return callRenderer('kb:stats')
    }},
    { method: 'GET', pattern: '/api/kb/search', paramNames: [], handler: async (_b, q) => {
      if (!q.q) throw new Error('需要 q 参数')
      return callRenderer('kb:search', q.q, parseInt(q.top_k as string) || 5)
    }},
    { method: 'POST', pattern: '/api/kb/import', paramNames: [], handler: async (body) => {
      // 导入本地文件到知识库（设定/资料/参考文档——助手收集资料后可自入库）
      const filePath = (body as { filePath?: string }).filePath
      if (!filePath) throw new Error('需要 filePath')
      const { importDocument } = await import('./services/knowledge-base')
      const { getCurrentProjectPath } = await import('./database')
      /* 同一处口径：当前打开的那本，不是 recent[0]。 */
      const projectPath = getCurrentProjectPath() ?? ''
      if (!projectPath) throw new Error('未打开项目')
      return importDocument(filePath, projectPath)
    }},

    // -- 工作流状态（旧引擎清理：已删——工作流体系移除） --

    // 发布前清理：/api/debug/log、/api/debug/clear、/api/llm/test 已删。
    // 这三个都是开发期直接打渲染层/模型的测试口，正式版不需要，留着只是扩大攻击面。

    // -- 配置 --
    { method: 'GET', pattern: '/api/config', paramNames: [], handler: async () => {
      return callRenderer('db:project-core-get')
    }},
    { method: 'POST', pattern: '/api/config', paramNames: [], handler: async (body) => {
      // 兼容 { novelConfig: { ... } } 嵌套格式和扁平格式
      const data = body.novelConfig ? { ...body.novelConfig, ...body } : body
      delete data.novelConfig
      /* 走渲染层的 updateConfig（写 store + 落库一条链），不是 db:project-core-update：
       * 后者只写库、不回写内存里的 currentProject，改完界面还是旧的。
       * 原来这里调 db:project-core-update —— 它不在白名单里，接口每次都 500。 */
      return callRenderer('agent:updateConfig', data)
    }},
  ]
}

// ===== HTTP 服务器 =====

let server: http.Server | null = null

export function startAgentAPI(): void {
  const token = getApiToken()
  const routes = defineRoutes()

  server = http.createServer(async (req, res) => {
    /* 同源策略：渲染进程在开发态跑在 http://localhost:5173，打包态是 file://（Origin: null），
     * 都跟这个服务自己的 origin 不同。原来写死成服务自身 origin，等于只允许自己调自己。
     * 服务只绑回环、每个请求还要校验 X-Agent-Token，所以按请求 Origin 回显最省事；
     * 没有 Origin（curl / 其他本机程序）时给 *。 */
    const reqOrigin = req.headers.origin
    res.setHeader('Access-Control-Allow-Origin', typeof reqOrigin === 'string' && reqOrigin ? reqOrigin : '*')
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Agent-Token')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

    if (req.headers['x-agent-token'] !== token) {
      error(res, 'Unauthorized', 401)
      return
    }

    const url = new URL(req.url || '/', `http://${API_HOST}:${API_PORT}`)
    const pathname = url.pathname
    const query: Record<string, string> = {}
    url.searchParams.forEach((v, k) => { query[k] = v })

    const MAX_BODY_SIZE = 10 * 1024 * 1024 // 10MB
    let body: Record<string, unknown> = {}
    if (req.method === 'POST') {
      try {
        const chunks: Buffer[] = []
        let totalSize = 0
        for await (const chunk of req) {
          totalSize += chunk.length
          if (totalSize > MAX_BODY_SIZE) {
            error(res, 'Request body too large', 413)
            req.destroy()
            return
          }
          chunks.push(chunk)
        }
        const raw = Buffer.concat(chunks).toString('utf-8')
        if (raw) {
          try {
            body = JSON.parse(raw)
          } catch (e) {
            // 畸形 JSON 必须报 400。
            //   原来空 catch 吞掉，body 保持 {} 继续走路由 → /api/config 收到一堆缺字段的
            //   请求，仍然回 {success:true}，实际一个字段都没写——调用方以为成功了。
            error(res, `请求体不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`, 400)
            req.destroy()
            return
          }
        }
      } catch (e) {
        // 流本身出错（客户端断开等）——上面 400 分支已经 return 了，这里只兜底
        if (!res.headersSent) error(res, `读取请求体失败: ${e instanceof Error ? e.message : String(e)}`, 400)
        req.destroy()
        return
      }
    }

    // 匹配路由
    for (const route of routes) {
      if (route.method !== req.method) continue
      const regex = new RegExp('^' + route.pattern.replace(/:(\w+)/g, '([^/]+)') + '$')
      const match = pathname.match(regex)
      if (match) {
        route.paramNames.forEach((name, i) => { query[name] = match[i + 1] })
        try {
          const result = await route.handler(body, query)
          json(res, { success: true, data: result })
        } catch (err) {
          const errMsg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err)
          console.error(`[AgentAPI] Route error: ${errMsg}`)
          error(res, errMsg, 500)
        }
        return
      }
    }

    error(res, `Not Found: ${req.method} ${pathname}`, 404)
  })

  // 必须监听 error：18080 被占用时 Node 抛 'error' 事件，
  //   EventEmitter 找不到监听器就变成 uncaughtException —— 主进程直接崩，
  //   触发条件很日常：上次进程没退干净、或同机别的软件占了 18080。
  let retried = false
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && !retried) {
      retried = true
      console.warn(`[Agent API] ${API_HOST}:${API_PORT} 已被占用，改用系统分配的空闲端口`)
      server!.listen(0, API_HOST)
      return
    }
    console.error(`[Agent API] 监听失败 ${API_HOST}:${API_PORT} —`, err.message)
    server = null
  })

  server.on('listening', () => {
    const addr = server?.address()
    if (!addr || typeof addr === 'string') return
    publishPort(addr.port)
    console.log(`[Agent API] ✅ http://${API_HOST}:${addr.port}`)
    // 不再把 token 明文打进 stdout（dev 模式渲染层 console 也转到这里）
    console.log('[Agent API] 🔑 Token 已生成（见 wuqiao-api-token.json）')
  })

  server.listen(API_PORT, API_HOST)
}

export function stopAgentAPI(): void {
  server?.close()
  server = null
}
