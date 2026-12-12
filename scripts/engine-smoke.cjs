/**
 * engine-smoke.cjs —— 原生引擎闭环冒烟（Node 直连，不开 UI）
 *
 * 做三件事，全用最低成本模型（deepseek-flash）：
 *   1. 用真实书目录起原生引擎（startNativeEngine → HTTP server）
 *   2. POST /session 建会话 → POST /session/:id/message 发一句话
 *   3. 收 /event 的 SSE，打印事件形状与最终正文，确认 reasoning / text / tool 分得开
 *
 * 依赖 `scripts/engine-smoke-build.cjs` 先把 electron/engine 打成 CJS。
 * 用法：node scripts/engine-smoke-build.cjs && node scripts/engine-smoke.cjs
 */
const http = require('node:http')

const BOOK = process.argv[2] || 'C:\\Users\\APP\\Documents\\WuQiao\\小说\\11'
const MODEL = { providerID: 'a9935998-a604-41f8-a5ea-f549517892d9', modelID: 'deepseek-flash' }
const TEXT = process.argv[3] || '只回四个字：连通正常。不要调用任何工具。'

function req(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null
    const r = http.request(
      { host: '127.0.0.1', port, method, path, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} },
      (res) => {
        let buf = ''
        res.on('data', (c) => { buf += c })
        res.on('end', () => {
          try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) } catch { resolve({ status: res.statusCode, raw: buf }) }
        })
      },
    )
    r.on('error', reject)
    if (data) r.write(data)
    r.end()
  })
}

;(async () => {
  const { pathToFileURL } = require('node:url')
  const path = require('node:path')
  const mod = await import(pathToFileURL(path.join(__dirname, '..', '.tmp', 'engine-smoke.mjs')).href)
  const { startNativeEngine, stopNativeEngine } = mod
  const t0 = Date.now()
  const { port } = await startNativeEngine(BOOK)
  console.log(`[smoke] 引擎已起 port=${port}（${Date.now() - t0}ms）`)

  const health = await req(port, 'GET', '/global/health')
  console.log('[smoke] health', health.json)

  // SSE 先挂上，再发消息，避免漏掉首批事件
  const events = []
  const sse = http.get({ host: '127.0.0.1', port, path: '/event' }, (res) => {
    let buf = ''
    res.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const line = block.split('\n').find((l) => l.startsWith('data: '))
        if (!line) continue
        try { events.push(JSON.parse(line.slice(6))) } catch { /* ignore */ }
      }
    })
  })

  const created = await req(port, 'POST', '/session', MODEL)
  if (!created.json?.id) throw new Error('建会话失败：' + JSON.stringify(created))
  const sid = created.json.id
  console.log('[smoke] session', sid)

  const t1 = Date.now()
  const sent = await req(port, 'POST', `/session/${sid}/message`, {
    model: MODEL,
    parts: [{ type: 'text', text: TEXT }],
  })
  console.log(`[smoke] send 返回 ${sent.status}（${Date.now() - t1}ms）`)

  const deadline = Date.now() + 90_000
  let idle = false
  while (Date.now() < deadline && !idle) {
    await new Promise((r) => setTimeout(r, 300))
    idle = events.some((e) => e.type === 'session.idle')
  }
  sse.destroy()

  const kinds = new Map()
  for (const e of events) kinds.set(e.type, (kinds.get(e.type) || 0) + 1)
  console.log('[smoke] 事件分布', Object.fromEntries(kinds))

  const text = events
    .filter((e) => e.type === 'message.part.delta' && e.properties?.field === 'text' && String(e.properties?.partID).startsWith('text-'))
    .map((e) => e.properties.delta)
    .join('')
  const reasoning = events
    .filter((e) => e.type === 'message.part.delta' && e.properties?.field === 'reasoning')
    .map((e) => e.properties.delta)
    .join('')
  const leaked = events
    .filter((e) => e.type === 'message.part.delta' && e.properties?.field === 'text' && String(e.properties?.partID).startsWith('think-'))
    .length
  const finalPart = events
    .filter((e) => e.type === 'message.part.updated' && e.properties?.part?.type === 'text' && String(e.properties?.part?.id).startsWith('text-final-'))
    .map((e) => String(e.properties.part.text || ''))
    .pop() || ''
  const snap = events.filter((e) => e.type === 'session.snapshot').pop()
  console.log('[smoke] 快照段数:', snap?.properties?.parts?.length ?? 0, '/ 快照正文字数:', String(snap?.properties?.text || '').length)
  console.log('[smoke] 正文:', JSON.stringify(text))
  console.log('[smoke] 快照长度:', finalPart.length, '/ delta 长度:', text.length, '/ 快照包含正文:', finalPart.startsWith(text))
  console.log('[smoke] 思考长度:', reasoning.length, '/ 旧 field=text 漏进正文的 think 增量:', leaked)
  console.log('[smoke] 用时', Date.now() - t1, 'ms / idle:', idle)

  await stopNativeEngine()
  process.exit(idle && text.trim() ? 0 : 1)
})().catch(async (err) => {
  console.error('[smoke] 失败：', err)
  process.exit(1)
})
