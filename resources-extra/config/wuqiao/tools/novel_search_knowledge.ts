/**
 * novel_search_knowledge — 检索项目知识库（LanceDB：FTS 全文 + 向量混合检索）
 *
 * 经 WuQiao Agent API 桥接（GET /api/kb/search 已存在，x-agent-token 鉴权）。
 * 用法：写章前查相关设定/前文/资料；核对历史内容；世界观细节回忆。
 * 返回 Top-K 文本块（来源文件 + 内容 + 相关度分）。
 * 注意力稀释护栏：调用方应只注入 ≤3 块、≤800 字；本工具默认 topK=3。
 */
import { tool } from '../plugin'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import * as core from './novel-core.js'

/** 端口由主进程注入（18080 被占用时会换空闲端口）；手动启动的旧场景退回 18080 */
function apiBase(): string {
  const fromEnv = Number(process.env.WUQIAO_API_PORT)
  return `http://127.0.0.1:${Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : 18080}`
}

/**
 * 修 P1 级 bug（助手体检发现）：「知识库检索串书」
 *
 * 问题：`/api/kb/search` 是**全书架**索引，不校验当前是哪本书。
 *   实测：在某本书目录下查「金手指的获得条件与限制」，
 *   返回的是另一本书第 1 章正文（人物、地名都对不上，相关度 0.016）。
 *   写章时会把别的书的内容当参考 —— 而且没有任何提示。
 *
 * 我试过给 API 传 book / project / project_path / path 四个参数，
 *   **全被忽略**（返回完全一样）。所以只能在工具层兜。
 *
 * 兜法：拿**当前书的人物库名字**去比对返回的文本。
 *   · 一条结果里出现 ≥1 个当前书角色名 → 判「本书」
 *   · 一条都没出现 → 判「可疑（可能串书）」，显式标注
 *   · 当前书没有人物库（新书）→ 不判，但标注「无法校验」
 *
 * 这不是完美方案（配角/地名不会出现在人物库里），
 *   但它能挡住最坏的情况：整段都是别的书的内容。
 */
function readCurrentBookNames(): string[] {
  try {
    // 从**当前书的目录**往上找 小说资料/人物库.md。
    // 原本是 process.cwd() —— 但 serve 的 cwd 现在固定成书库根，
    //   书库根下面没有 小说资料/，往上找也找不到，等于这个校验一直失效。
    //   改用 core.projectDir()（它优先读 ~/.wuqiao/current-book.json）。
    let dir: string
    try {
      dir = core.projectDir()
    } catch {
      dir = process.cwd()
    }
    for (let i = 0; i < 4; i++) {
      const f = path.join(dir, '小说资料', '人物库.md')
      if (fs.existsSync(f)) {
        const txt = fs.readFileSync(f, 'utf-8')
        return [...txt.matchAll(/^##\s+(.+)$/gm)]
          .map((m) => m[1].split(/[（(]/)[0].trim())
          .filter((n) => n && n.length >= 2)
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    /* 读不到就当没有 */
  }
  return []
}

/** 读 WuQiao Agent API token——根治（与 novel-core 同步：env 优先——electron spawn serve 时传 WUQIAO_API_TOKEN；文件候选仅兼容旧版/手动启动） */
function readToken(): string | null {
  if (process.env.WUQIAO_API_TOKEN) return process.env.WUQIAO_API_TOKEN
  const candidates = [
    path.join(os.homedir(), 'AppData', 'Roaming', 'wuqiao', 'vcache', 'wuqiao', 'wuqiao-api-token.json'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'wuqiao', 'wuqiao-api-token.json'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'WuQiao', 'wuqiao-api-token.json'),
  ]
  for (const f of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (data.token) return data.token
    } catch { /* 继续找 */ }
  }
  return null
}

export default tool({
  description: '检索项目知识库（设定/资料/参考/前文，FTS+向量混合）。写章查设定时用。',
  args: {
    query: tool.schema.string().describe('检索词（自然语言，如"金手指的获得条件与限制"）'),
    topK: tool.schema.number().optional().describe('返回条数（默认 3，最多 5）'),
  },
  async execute(args: { query: string; topK?: number }) {
    const query = String(args.query || '').trim()
    if (!query) return '请提供检索词 query'
    const topK = Math.min(Number(args.topK) || 3, 5)

    const token = readToken()
    if (!token) return '知识库不可用：找不到 WuQiao API token（请确认 WuQiao 已启动）'

    try {
      const url = `${apiBase()}/api/kb/search?q=${encodeURIComponent(query)}&top_k=${topK}`
      const res = await fetch(url, {
        headers: { 'x-agent-token': token },
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return `知识库检索失败: HTTP ${res.status} ${body.slice(0, 120)}`
      }
      const data = await res.json() as { success?: boolean; data?: unknown; error?: string }
      if (!data.success) return `知识库检索失败: ${data.error || '未知错误'}`
      // 容错：索引损坏时 API 返回 success=true 但 data={error:"lance error..."}——按空结果处理并透出原因，不让 map 崩
      const results = Array.isArray(data.data)
        ? data.data as Array<{ text: string; score: number; fileName: string }>
        : []
      if (results.length === 0) {
        const innerErr = (data.data && typeof data.data === 'object' && 'error' in data.data)
          ? `（索引异常: ${String((data.data as { error: string }).error).slice(0, 150)}——需在 .wuqiao/lancedb 删除后重新导入资料）`
          : ''
        return `（知识库无相关内容${innerErr}——可尝试换检索词，或先导入设定文档）`
      }

      // 串书防护：拿当前书的人物名去比对每一条结果
      const myNames = readCurrentBookNames()
      const judge = (text: string): { ok: boolean; hits: string[] } => {
        if (!myNames.length) return { ok: true, hits: [] } // 没人物库 → 不判
        const hits = myNames.filter((n) => text.includes(n))
        return { ok: hits.length > 0, hits }
      }

      const blocks = results.map((r, i) => {
        const score = typeof r.score === 'number' ? r.score.toFixed(3) : '?'
        const j = judge(String(r.text || ''))
        const tag = myNames.length === 0 ? '·未校验' : j.ok ? `·本书(${j.hits.slice(0, 3).join('/')})` : '·⚠可能不是本书'
        return `【块${i + 1}·来源:${r.fileName}·相关度:${score}${tag}】\n${r.text}`
      })

      // 汇总提示：如果有可疑块，明确说出来——不让模型以为这些都是本书的
      const suspicious = results.filter((r) => myNames.length > 0 && !judge(String(r.text || '')).ok).length
      let head = ''
      if (myNames.length === 0) {
        head =
          '⚠️ 知识库是**全书架**索引，不按当前书过滤，而且这个项目还没有人物库可供比对——\n' +
          '   下面这些结果**可能来自别的书**。用之前先看内容里的人物/设定对不对得上。\n\n'
      } else if (suspicious > 0) {
        head =
          `⚠️ ${suspicious}/${results.length} 条结果里**没有出现本书任何角色名**——很可能来自别的书。\n` +
          '   知识库是全书架索引（API 不支持按书过滤）。**标了「⚠可能不是本书」的别当参考。**\n\n'
      }

      return head + blocks.join('\n\n---\n\n')
    } catch (e) {
      return `知识库检索失败: ${e instanceof Error ? e.message : String(e)}（确认 WuQiao 已启动；端口见 wuqiao-api-port.json）`
    }
  },
})
