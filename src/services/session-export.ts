/**
 * 会话导出服务 —— 把当前 agent 会话打成一个 ZIP 包
 *
 * 新建。落地加号菜单里「下载日志」那一项：
 *   菜单项只调 `exportSessionZip(conv)`，其余逻辑都在这里。
 *
 * ## 包内容
 * ```
 * README.txt          这个包是什么 / 什么时候导的 / WuQiao 版本
 * conversation.md     人类可读的会话全文（角色、正文、思考、工具调用名与参数摘要、结果摘要）
 * conversation.json   原始结构化数据（完整消息 + goal + 元信息 + 统计）
 * attachments/        消息里带的附件（尽力导出，拿不到的在 README.txt 里说明）
 * files/              agent 会话中创建/修改过的文件（同上，尽力导出）
 * ```
 *
 * ## 落盘
 * 走 `session:export-zip` 这一条**专用窄通道**：主进程自己弹「保存文件」框、自己写盘
 * （字节用 base64 搬运，主进程 `Buffer.from(b64,'base64')` 还原再写）。
 *
 * 为什么不是 `dialog:select-folder` + `fs:write-file-binary` 拼起来：
 *   那两条通道的语义是「程序自己决定路径」，共用 `fs-controller.ts` 的 validatePath() 白名单，
 *   只放行 ~/.wuqiao、~/.config/wuqiao、当前项目目录、系统临时目录。
 *   用户选桌面/下载/别的盘 → `Access denied: ... is outside allowed directories`
 *   —— 一个叫「下载日志」的功能存不到下载目录，等于没做完（实测，不是推测）。
 *   而 `session:export-zip` 的语义是「用户明确指定路径」，用户点了保存框的确定就是授权，
 *   所以它不过那套白名单。两套语义不能混用。
 *
 * 也不能拿 `fs:write-file` 凑合：那条按 utf-8 落盘，ZIP 头里的高位字节会被写坏，
 * 包直接解不开（实测过）。
 *
 * ## 顺序
 * 先算包，再弹保存框 —— 从前的顺序是「先选框再算包」，但保存框和写盘现在在同一条
 * 通道里，没法把对话框单拎到前面。代价是用户取消时那点计算白做了；
 * 上限由 MAX_BINARY_BYTES 兜着（附件/产物合计最大几十 MB），换来的是「选完之后不再有失败点」。
 *
 * ## ZIP 用 store（不压缩）
 * 理由见 zip-writer.ts 顶部注释。代价写在导出的 README.txt 里。
 */
import { host } from './ipc-client'
import { buildZip, textEntry, base64ToBytes, bytesToBase64, type ZipEntry } from './zip-writer'
import { sanitizeFileStem } from '../shared/file-name'
import type { AgentConversation, AgentMessage, MessagePart } from '../stores/agent-store'
import type { ToolCallInfo } from './agent/tool-registry'

/** WuQiao 版本（写进 README.txt / conversation.json）
 * 从"手写常量"改成读**构建注入的真源**。
 *  原来是 `const WUQIAO_VERSION = '1.1.10'`，注释还写着"和 package.json 的 version 手工对齐"——
 *  而**对齐机制其实早就有了**（vite.config.ts 的 `define: { __APP_VERSION__: pkg.version }`），
 *  只是这里没用它。结果 1.1.10 → 1.1.11 那次升级漏了这份拷贝，
 *  导出包里的 README 一直写着旧版本号。
 *  现在 `__APP_VERSION__` 直接来自 package.json → **不可能再走散**。
 *  定式：一个事实只能有一处来源；已经有注入机制时，手写一份拷贝就是纯负债。 */
const WUQIAO_VERSION = __APP_VERSION__

/** 磁盘上的 ZIP 用这个扩展名；包内文件一律 ASCII 名（兼容旧版 PowerShell 的 Expand-Archive） */
const ASCII_UNSAFE = /[^A-Za-z0-9._-]/g

/** 摘要字段的截断长度（工具返回值可能几万字，全文进 json 就够了） */
const RESULT_PREVIEW = 600
const ARG_PREVIEW = 400

/** 单个附件/文件的体积上限 —— 超过就跳过并在 README 里说明（防止一次导出几百 MB） */
const MAX_BINARY_BYTES = 20 * 1024 * 1024

export interface SessionExportResult {
  /** 成功为 true；**用户在保存框里取消也是 false**，那种情况下 error 为空 */
  ok: boolean
  /** 落盘的绝对路径（成功时） */
  path?: string
  /** 失败原因（取消时为空） */
  error?: string
}

// ===== 时间 / 文件名工具 =====

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 本地时间的 `YYYY-MM-DD HH:mm:ss`（给人看的，不用 ISO，免得用户按 UTC 理解） */
function formatLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} `
    + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

/** 文件名用的紧凑时间戳 `YYYYMMDD-HHmmss` */
function fileStamp(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`
    + `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
}

/** 把任意标题压成安全的文件名片段（保留中文；非法字符与保留设备名判据见 shared/file-name） */
function safeTitle(raw: string): string {
  return sanitizeFileStem(raw, 'session').slice(0, 40) || 'session'
}

/**
 * 取扩展名（不带点）；没有扩展名返回空串。
 *
 * 修：原来只用 `name.lastIndexOf('/')` 找最后一段 —— **只认正斜杠**，
 *   Windows 的 `E:\a\b\c.png` 会被当成一整个名字（虽然本函数恰好因为
 *   "点号一定在最后"而侥幸能用，但**同一文件里的路径处理口径不一致**，
 *   下一个照着这段去写 basename 的人就会踩空）。
 *
 *   → 改成同时认 `/` 和 `\`，取两者中更靠后的那个。
 *   全项目 basename 有 6 份实现（最稳的是 `attachment.ts` 的
 *     `split(/[/\\]/).filter(Boolean).pop()` 那份），**统一是另一件事**，
 *     这里先把口径改对。
 */
function extOf(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  const leaf = slash >= 0 ? name.slice(slash + 1) : name
  const dot = leaf.lastIndexOf('.')
  return dot > 0 ? leaf.slice(dot + 1).replace(ASCII_UNSAFE, '') : ''
}

/** 包内路径转 ASCII 名（旧版 PowerShell 的 Expand-Archive 不认 UTF-8 文件名标记） */
function asciiEntryName(raw: string): string {
  // 目录分隔符要留着 —— 只把最后一段文件名（和扩展名）ASCII 化
  const slash = raw.lastIndexOf('/')
  const dir = slash >= 0 ? raw.slice(0, slash + 1) : ''
  const leaf = slash >= 0 ? raw.slice(slash + 1) : raw
  const dot = leaf.lastIndexOf('.')
  const base = dot > 0 ? leaf.slice(0, dot) : leaf
  const ext = dot > 0 ? leaf.slice(dot + 1) : ''
  const safeBase = base.replace(ASCII_UNSAFE, '_') || 'file'
  const safeExt = ext.replace(ASCII_UNSAFE, '')
  return safeExt ? `${dir}${safeBase}.${safeExt}` : `${dir}${safeBase}`
}

/** 给 base64 猜一个扩展名（拿不到真实文件名时用） */
function extFromMime(mime: string): string {
  const m = mime.toLowerCase()
  if (m.includes('png')) return 'png'
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('gif')) return 'gif'
  if (m.includes('webp')) return 'webp'
  if (m.includes('svg')) return 'svg'
  if (m.includes('pdf')) return 'pdf'
  if (m.includes('json')) return 'json'
  if (m.includes('plain')) return 'txt'
  return 'bin'
}

// ===== markdown 渲染（人类可读的会话全文） =====

function fence(text: string, lang = ''): string {
  // 内容里若出现连续反引号，围栏加长一节，避免提前闭合
  let ticks = '```'
  while (text.includes(ticks)) ticks += '`'
  return `${ticks}${lang}\n${text}\n${ticks}`
}

/** 一行摘要：去掉换行、截断 */
function oneLine(text: string, limit: number): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > limit ? `${s.slice(0, limit)}…` : s
}

function summarizeArgs(args: Record<string, unknown>): string {
  try {
    return oneLine(JSON.stringify(args), ARG_PREVIEW)
  } catch {
    return '(参数无法序列化)'
  }
}

function renderToolCall(call: ToolCallInfo): string[] {
  const out: string[] = []
  out.push(`#### 工具调用 · ${call.toolName}`)
  out.push('')
  out.push(`- 状态: ${call.status}`)
  out.push(`- 参数: ${summarizeArgs(call.arguments)}`)
  if (call.progressLabel) out.push(`- 进度: ${call.progressLabel}`)
  if (call.error) out.push(`- 错误: ${oneLine(call.error, RESULT_PREVIEW)}`)
  if (call.result) {
    out.push('')
    out.push(`结果摘要：`)
    out.push('')
    out.push(fence(oneLine(call.result, RESULT_PREVIEW), 'text'))
  }
  out.push('')
  return out
}

/**
 * 渲染一条消息。
 *
 * 优先按 `parts` 的顺序渲染（思考/调用/说话按发生顺序交错）——
 * 这是新消息才有的字段；旧消息没有 parts 就退回「正文 + 思考 + 工具」三段式，
 * 和界面上的回退逻辑一致（见 agent-store 里 parts 的说明）。
 */
function renderMessage(msg: AgentMessage, index: number): string[] {
  const out: string[] = []
  const who = msg.role === 'user' ? '用户' : msg.role === 'assistant' ? '助手' : '系统'
  const callsById = new Map((msg.toolCalls ?? []).map((c) => [c.id, c]))
  const renderedTools = new Set<string>()

  out.push(`## [${index}] ${who}`)
  out.push('')
  out.push(`- 时间: ${formatLocal(new Date(msg.createdAt))}`)
  if (msg.turnUsage) {
    const u = msg.turnUsage
    out.push(`- 本轮用量: 输入 ${u.input}（缓存 ${u.cached}）/ 输出 ${u.output} / 首字 ${u.ttftMs}ms / 解码 ${u.decodeMs}ms`)
  }
  if (msg.compaction) {
    const c = msg.compaction
    const saved = c.beforeTokens != null && c.afterTokens != null
      ? `（${c.beforeTokens} → ${c.afterTokens} token）`
      : ''
    out.push(`- 上下文压缩: ${c.status}${saved}`)
  }
  out.push('')

  const parts: MessagePart[] | undefined = msg.parts
  if (parts && parts.length > 0) {
    let textNo = 0
    let thinkNo = 0
    for (const part of parts) {
      if (part.k === 'text') {
        if (!part.text.trim()) continue
        textNo++
        if (textNo > 1) out.push(`### 正文（第 ${textNo} 段）`, '')
        out.push(part.text, '')
      } else if (part.k === 'think') {
        if (!part.text.trim()) continue
        thinkNo++
        out.push(`### 思考${thinkNo > 1 ? `（第 ${thinkNo} 段）` : ''}`, '')
        out.push(part.text, '')
      } else {
        const call = callsById.get(part.id)
        renderedTools.add(part.id)
        if (call) out.push(...renderToolCall(call))
      }
    }
    if (msg.compaction?.summary) {
      out.push('### 压缩后的总结', '', msg.compaction.summary, '')
    }
    // parts 之外还可能有没被引用的工具调用（理论上不该有，兜一下）
    for (const call of msg.toolCalls ?? []) {
      if (!renderedTools.has(call.id)) out.push(...renderToolCall(call))
    }
  } else {
    if (msg.content.trim()) out.push(msg.content, '')
    if (msg.thinkingContent?.trim()) {
      out.push('### 思考', '', msg.thinkingContent, '')
    }
    for (const call of msg.toolCalls ?? []) out.push(...renderToolCall(call))
  }

  if (msg.attachments?.length) {
    out.push('### 附件', '')
    for (const a of msg.attachments) {
      out.push(`- ${a.name}（${a.kind}，${a.mime}，${a.size} 字节）`)
    }
    out.push('')
  }
  if (msg.artifacts?.length) {
    out.push('### 产物', '')
    for (const a of msg.artifacts) {
      out.push(`- ${a.type}: ${a.name}${a.path ? ` → ${a.path}` : ''}`)
    }
    out.push('')
  }
  return out
}

function renderConversationMarkdown(conv: AgentConversation, exportedAt: Date, attachmentNotes: string[]): string {
  const lines: string[] = []
  lines.push(`# ${conv.title || '未命名会话'}`)
  lines.push('')
  lines.push('> 无巧 agent 会话导出（人类可读版）。结构化原始数据见 `conversation.json`。')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push(`| 会话 ID | ${conv.id} |`)
  if (conv.wuqiaoSessionId) lines.push(`| 引擎会话 ID | ${conv.wuqiaoSessionId} |`)
  lines.push(`| 创建时间 | ${formatLocal(new Date(conv.createdAt))} |`)
  lines.push(`| 最后更新 | ${formatLocal(new Date(conv.updatedAt))} |`)
  lines.push(`| 导出时间 | ${formatLocal(exportedAt)} |`)
  lines.push(`| 无巧版本 | ${WUQIAO_VERSION} |`)
  lines.push(`| 模型 | ${conv.modelId ?? '（跟随默认）'} |`)
  lines.push(`| 消息数 | ${conv.messages.length} |`)
  if (conv.permissionMode) lines.push(`| 权限档位 | ${conv.permissionMode} |`)
  lines.push('')

  if (conv.goal) {
    const g = conv.goal
    lines.push('## 目标')
    lines.push('')
    lines.push(`- 状态: ${g.status}`)
    lines.push(`- 轮次: ${g.roundsRun} / ${g.maxRounds}`)
    if (g.blockedReason) lines.push(`- 被阻塞: ${g.blockedReason.code} — ${g.blockedReason.message}`)
    if (g.lastError) lines.push(`- 上次续轮失败: ${oneLine(g.lastError, RESULT_PREVIEW)}`)
    lines.push('')
    lines.push(g.text)
    lines.push('')
  }

  if (conv.todos?.length) {
    lines.push('## 任务清单')
    lines.push('')
    for (const t of conv.todos) lines.push(`- [${t.status}] ${t.content}`)
    lines.push('')
  }

  if (conv.stats) {
    const s = conv.stats
    lines.push('## 会话统计')
    lines.push('')
    lines.push(`- 轮次: ${s.rounds}，步数: ${s.steps}`)
    lines.push(`- 累计输入 token: ${s.inputTokens}（缓存命中 ${s.cachedTokens}）`)
    lines.push(`- 累计输出 token: ${s.decodeTokens}`)
    lines.push(`- 累计首字等待: ${s.ttftMs}ms（${s.ttftRounds} 轮有计时）`)
    if (s.totalMs != null) lines.push(`- 轮次总墙钟: ${s.totalMs}ms（其中工具 ${s.toolMs ?? 0}ms）`)
    lines.push('')
  }

  if (attachmentNotes.length) {
    lines.push('## 附件导出情况')
    lines.push('')
    for (const n of attachmentNotes) lines.push(`- ${n}`)
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  conv.messages.forEach((m, i) => { lines.push(...renderMessage(m, i)) })
  return lines.join('\n')
}

// ===== 导出主流程 =====

/** 收集附件 + 产物文件，尽力读成字节。读不到的一律记进 notes，不假装成功。 */
async function collectBinaries(conv: AgentConversation): Promise<{ entries: ZipEntry[]; notes: string[] }> {
  const notes: string[] = []
  const entries: ZipEntry[] = []
  const usedNames = new Set<string>()
  /** 包内 ASCII 名 → 原始文件名。**只有名字被改过时才记**（改名不说明白等于丢信息） */
  const nameMap: Array<{ zipped: string; original: string }> = []

  /** 保证包内路径不重名（重名时在最后一段名字后面加 _2、_3） */
  const uniquePath = (dir: string, leaf: string): string => {
    let candidate = `${dir}/${leaf}`
    let n = 2
    while (usedNames.has(candidate)) {
      candidate = `${dir}/${leaf.replace(/(\.[^.]*)?$/, `_${n}$1`)}`
      n++
    }
    usedNames.add(candidate)
    return candidate
  }

  const push = (dir: string, originalName: string, bytes: Uint8Array) => {
    let leaf = asciiEntryName(originalName)
    // 原始名是中文时，ASCII 化会把整段压成一串下划线（「截图 一张.png」→「_____.png」）——
    // 那是**名字丢了、还很难看**。这种就退成一个中性的英文名，并把它记进改名清单。
    const stem = leaf.slice(leaf.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')
    if (stem.replace(/[^A-Za-z0-9]/g, '').length < 2) {
      const ext = extOf(originalName)
      leaf = `file-${entries.length + 1}${ext ? `.${ext}` : ''}`
    }
    const full = uniquePath(dir, leaf)
    const finalLeaf = full.slice(full.lastIndexOf('/') + 1)
    if (finalLeaf !== originalName) nameMap.push({ zipped: full, original: originalName })
    entries.push({ name: full, bytes })
  }

  // 1) 消息里带的附件
  let attachTotal = 0
  let attachOk = 0
  for (let mi = 0; mi < conv.messages.length; mi++) {
    const msg = conv.messages[mi]
    const list = msg.attachments ?? []
    for (let ai = 0; ai < list.length; ai++) {
      const a = list[ai]
      attachTotal++
      const baseName = a.name || `attachment-${mi + 1}-${ai + 1}.${extFromMime(a.mime)}`
      if (a.url.startsWith('data:')) {
        const comma = a.url.indexOf(',')
        const meta = comma >= 0 ? a.url.slice(5, comma) : ''
        const payload = comma >= 0 ? a.url.slice(comma + 1) : ''
        if (!payload || /;base64/i.test(meta) === false) {
          notes.push(`附件「${baseName}」不是 base64 的 data URL，已跳过（对话正文里仍有它的记录）`)
          continue
        }
        const bytes = base64ToBytes(payload)
        if (bytes.length > MAX_BINARY_BYTES) {
          notes.push(`附件「${baseName}」${bytes.length} 字节，超过 ${MAX_BINARY_BYTES} 字节上限，已跳过`)
          continue
        }
        push('attachments', baseName, bytes)
        attachOk++
      } else if (a.url.startsWith('blob:')) {
        // blob: 地址是渲染进程内的临时对象 URL，主进程读不到，也没有对应的 IPC 通道
        notes.push(`附件「${baseName}」是 blob: 临时地址，agent 侧拿不到它的字节，已跳过`)
      } else if (a.url.startsWith('file:')) {
        const filePath = decodeURIComponent(a.url.replace(/^file:\/\/\/?/, ''))
        const r = await host.invoke('fs:read-file-base64', filePath).catch(() => null)
        if (r?.success && r.content) {
          const bytes = base64ToBytes(r.content)
          if (bytes.length > MAX_BINARY_BYTES) {
            notes.push(`附件「${baseName}」${bytes.length} 字节，超过上限，已跳过`)
          } else {
            push('attachments', baseName, bytes)
            attachOk++
          }
        } else {
          notes.push(`附件「${baseName}」读文件失败（${r?.error ?? '未知原因'}），已跳过`)
        }
      } else {
        notes.push(`附件「${baseName}」是 ${a.url.slice(0, 24)}… 形式的地址，本版本只支持 data:/file: 两类，已跳过`)
      }
    }
  }
  if (attachTotal > 0) notes.push(`附件合计 ${attachTotal} 个，成功导出 ${attachOk} 个。`)

  // 2) 会话中创建/修改过的文件（artifacts 里有绝对路径的那些）
  const seenPaths = new Set<string>()
  let artTotal = 0
  let artOk = 0
  for (const msg of conv.messages) {
    for (const art of msg.artifacts ?? []) {
      if (art.type !== 'file_created' && art.type !== 'file_modified') continue
      if (!art.path) continue
      const key = art.path.replace(/\\/g, '/').toLowerCase()
      if (seenPaths.has(key)) continue
      seenPaths.add(key)
      artTotal++
      const fileName = art.path.replace(/\\/g, '/').split('/').pop() || art.name || 'file'
      const r = await host.invoke('fs:read-file-base64', art.path).catch(() => null)
      if (r?.success && r.content) {
        const bytes = base64ToBytes(r.content)
        if (bytes.length > MAX_BINARY_BYTES) {
          notes.push(`产物「${art.path}」${bytes.length} 字节，超过上限，已跳过`)
        } else {
          push('files', fileName, bytes)
          artOk++
        }
      } else {
        notes.push(`产物「${art.path}」读不到（${r?.error ?? '文件可能已被移动或不属于当前项目'}），已跳过`)
      }
    }
  }
  if (artTotal > 0) notes.push(`产物文件合计 ${artTotal} 个，成功导出 ${artOk} 个。`)
  if (attachTotal === 0 && artTotal === 0) notes.push('这个会话没有可导出的附件或产物文件。')

  // 3) 名字被改过的，落一份对照表（本地名可能是中文，而包内名必须是 ASCII）
  if (nameMap.length > 0) {
    entries.push(textEntry('文件名对照.txt', [
      '包内某些文件的名字被改成了 ASCII —— 旧版 Windows 的 Expand-Archive 不认 zip 里的中文名。',
      '对应关系如下（左边是包内路径，右边是原始文件名）。',
      '',
      ...nameMap.map((m) => `${m.zipped}\t${m.original}`),
      '',
    ].join('\n')))
    notes.push(`有 ${nameMap.length} 个文件因为原名不是 ASCII 被改了名，见包内「文件名对照.txt」。`)
  }

  return { entries, notes }
}

function renderReadme(conv: AgentConversation, exportedAt: Date, notes: string[], binaryCount: number): string {
  const lines: string[] = []
  lines.push('无巧 agent 会话导出包')
  lines.push('========================')
  lines.push('')
  lines.push(`会话标题 : ${conv.title || '未命名会话'}`)
  lines.push(`会话 ID  : ${conv.id}`)
  if (conv.wuqiaoSessionId) lines.push(`引擎会话 : ${conv.wuqiaoSessionId}`)
  lines.push(`创建时间 : ${formatLocal(new Date(conv.createdAt))}`)
  lines.push(`最后更新 : ${formatLocal(new Date(conv.updatedAt))}`)
  lines.push(`导出时间 : ${formatLocal(exportedAt)}`)
  lines.push(`无巧版本: ${WUQIAO_VERSION}`)
  lines.push(`消息数   : ${conv.messages.length}`)
  if (conv.goal) lines.push(`目标状态 : ${conv.goal.status}（${conv.goal.roundsRun}/${conv.goal.maxRounds} 轮）`)
  lines.push('')
  lines.push('包内文件')
  lines.push('--------')
  lines.push('conversation.md    人类可读的会话全文：角色、正文、思考、工具调用名与参数摘要、结果摘要')
  lines.push('conversation.json  原始结构化数据：完整消息（含完整工具参数与返回值）+ goal + 元信息 + 统计')
  lines.push('attachments/       消息里带的附件（尽力导出，见下方说明）')
  lines.push('files/             会话中创建/修改过的文件（尽力导出，见下方说明）')
  lines.push('文件名对照.txt     仅当有文件名被改成 ASCII 时才有本文件（见下方说明）')
  lines.push('README.txt         本文件')
  lines.push('')
  lines.push('已知说明')
  lines.push('--------')
  lines.push(`· 本 ZIP 是 store 模式（不压缩）打包的，体积比压缩版大，但 CRC32 逐条校验过。`)
  lines.push(`· 二进制文件（附件、产物）共 ${binaryCount} 个。`)
  lines.push('· 会话正文里的文件内容本身不在这里 —— 这里放的是对话记录，加上能读到的那部分附件/产物。')
  lines.push('· 工具返回值在 conversation.md 里是摘要（正文一行的截断预览），完整值只在 conversation.json 里。')
  lines.push('· attachments/ 和 files/ 里的文件名一律是 ASCII：压缩包里虽然标了「文件名是 UTF-8」，')
  lines.push('  但旧版 Windows PowerShell 的 Expand-Archive 不认这个标记，中文名会解成乱码。')
  lines.push('  改了名的会列在「文件名对照.txt」里，原始名在 conversation.json 的附件字段里也有。')
  lines.push('')
  if (notes.length) {
    lines.push('附件与产物的具体处理结果')
    lines.push('------------------------')
    for (const n of notes) lines.push(`· ${n}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** 结构化原始数据 —— 直接放整条会话（含全部消息字段），再补一层导出元信息 */
function buildConversationJson(conv: AgentConversation, exportedAt: Date) {
  return {
    format: 'wuqiao-agent-session',
    formatVersion: 1,
    exportedAt: exportedAt.toISOString(),
    exportedAtLocal: formatLocal(exportedAt),
    wuqiaoVersion: WUQIAO_VERSION,
    conversation: conv,
  }
}

/**
 * 把一条会话导出成 ZIP。
 *
 * @param conv 会话（通常来自 `useAgentStore.getState().getActiveConversation()`）
 * @returns 用户在保存框里取消 → `{ ok: false }`（**不带 error**，取消不是失败）；
 *          写盘失败 → `{ ok: false, error }`；成功 → `{ ok: true, path }`
 */
export async function exportSessionZip(conv: AgentConversation): Promise<SessionExportResult> {
  if (!conv) return { ok: false, error: '没有可导出的会话' }

  try {
    const exportedAt = new Date()
    const { entries: binaries, notes } = await collectBinaries(conv)

    const zipEntries: ZipEntry[] = [
      textEntry('README.txt', renderReadme(conv, exportedAt, notes, binaries.length)),
      textEntry('conversation.md', renderConversationMarkdown(conv, exportedAt, notes)),
      textEntry('conversation.json', JSON.stringify(buildConversationJson(conv, exportedAt), null, 2)),
      ...binaries,
    ]

    const zipBytes = buildZip(zipEntries, exportedAt)

    // 预填的文件名。会话标题可能带 `/` 之类不合法的字符，主要交给主进程清（那边才是落盘方），
    // 这里先按同一套规则压一遍 —— 免得保存框里先看到一串奇怪的东西。
    const fileName = `无巧会话_${safeTitle(conv.title)}_${fileStamp(exportedAt)}.zip`

    // 改走 session:export-zip：主进程弹「保存文件」框 + 自己写盘。
    //   换掉「选目录 + fs:write-file-binary」那两步的原因写在文件头注释里
    //   （fs 那条通道受目录白名单约束，选到桌面/下载目录必被拒）。
    //   取消 → { ok:false, canceled:true }，这里照样只回 { ok:false } 不带 error。
    const res = await host.invoke('session:export-zip', {
      defaultFileName: fileName,
      base64: bytesToBase64(zipBytes),
    })
    if (!res?.ok) {
      if (res?.canceled) return { ok: false }
      return { ok: false, error: res?.error || '写入失败（主进程未给出原因）' }
    }
    return { ok: true, path: res.path }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}
