/**
 * 原生引擎的工具运行时。
 *
 * 工具在发布构建时由 `scripts/build-engine-tools.mjs` 预编译成 CJS
 * （工具定义来自 `resources-extra/config/wuqiao/plugin.ts`），这里只负责加载和包一层
 * pi 的 AgentTool。运行时不依赖 esbuild —— 打包后不需要额外二进制，
 * 启动也不会花 1~2 秒编译。
 */
import { createRequire } from 'node:module'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { z } from 'zod'
import { Type } from 'typebox'
import type { AgentTool } from '@mariozechner/pi-agent-core'
import { factoryTemplateDir, projectRoot } from '../../paths'

const requireFromMain = createRequire(__filename)

export interface ToolRuntime {
  tools: AgentTool<any>[]
  byName: Map<string, AgentTool<any>>
  missing: string[]
}

/** 预编译工具目录：开发态在 resources-extra/config/wuqiao/engine-tools，打包态在 app/wuqiao-default/engine-tools。 */
function engineToolsDir(): string {
  return path.join(factoryTemplateDir(), 'engine-tools')
}

/**
 * 开发态的「两份不同步」守卫。
 *
 * 工具的真源是 `tools/*.ts` + `tools/novel-core.js`，但运行时加载的是
 * `engine-tools/*.cjs`（预编译、把 novel-core 打进每个包里）。
 * 于是**改了源文件不重编译，运行时用的还是旧代码，而且一声不响**——
 * 实测就是这样：模型解析链在 novel-core.js 里改过之后，打包进 cjs 的仍是旧链。
 *
 * 修在根上：加载前比 mtime，源比包新就当场重建一次（只在开发态、只在必要时）。
 * 打包态没有 tools/ 源目录，这个函数直接返回。
 */
function ensureEngineToolsFresh(dir: string): void {
  if (process.env.WUQIAO_SKIP_TOOL_BUILD === '1') return
  const srcDir = path.join(path.dirname(dir), 'tools')
  if (!existsSync(srcDir) || !existsSync(dir)) return

  let newestSrc = 0
  for (const f of readdirSync(srcDir)) {
    if (!/\.(ts|js)$/.test(f) || f.endsWith('.d.ts')) continue
    try { const m = statSync(path.join(srcDir, f)).mtimeMs; if (m > newestSrc) newestSrc = m } catch { /* 忽略单个文件 */ }
  }
  let oldestBundle = Infinity
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.cjs')) continue
    try { const m = statSync(path.join(dir, f)).mtimeMs; if (m < oldestBundle) oldestBundle = m } catch { /* 同上 */ }
  }
  if (!newestSrc || !Number.isFinite(oldestBundle) || oldestBundle >= newestSrc) return

  const script = path.join(projectRoot(), 'scripts', 'build-engine-tools.mjs')
  if (!existsSync(script)) return
  console.log('[engine] 工具源码比预编译包新，重建 engine-tools …')
  try {
    execFileSync(process.execPath, [script], {
      cwd: projectRoot(),
      // dev 下 process.execPath 是 electron.exe：这个变量让它按 node 跑
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'pipe',
      timeout: 180_000,
    })
    console.log('[engine] engine-tools 已重建')
  } catch (err) {
    console.warn(`[engine] engine-tools 重建失败（继续用旧包）：${String(err)}`)
  }
}

/** 把 zod schema 转成 pi/TypeBox 能接受的 JSON Schema。 */
function parametersOf(toolDef: any): any {
  const schema = toolDef?.args
  if (!schema || typeof schema !== 'object') {
    return Type.Unsafe({ type: 'object', properties: {}, additionalProperties: false })
  }
  // 极少数组件直接写 JSON Schema 字段表（novel_deconstruct / novel_scan_rank），
  // 不是 zod 实例；不能丢给 z.toJSONSchema，否则会在 zod 内部读 .def 崩掉。
  if (typeof schema.safeParse !== 'function' && !(schema as { _zod?: unknown })._zod) {
    return Type.Unsafe({ type: 'object', properties: schema, additionalProperties: false })
  }
  try {
    const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
    delete json.$schema
    json.additionalProperties = false
    return Type.Unsafe(json)
  } catch (err) {
    console.warn(`[engine] 工具参数 schema 转换失败：${String(err)}`)
    return Type.Unsafe({ type: 'object', properties: {}, additionalProperties: false })
  }
}

/** 把工具返回值统一成 pi 的 AgentToolResult。 */
function toToolResult(raw: unknown): { content: Array<{ type: 'text'; text: string }>; details: unknown } {
  let text: string
  let details: unknown = undefined
  if (typeof raw === 'string') {
    text = raw
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    if (typeof obj.output === 'string') {
      text = obj.output
      details = obj.metadata ?? obj
    } else {
      text = JSON.stringify(raw, null, 2)
      details = raw
    }
  } else {
    text = String(raw ?? '')
  }
  if (!text) text = '（工具执行完成，无文本输出）'
  return { content: [{ type: 'text', text }], details }
}

/**
 * 加载一个项目可用的全部工具。
 * 执行时把 WUQIAO_BOOK_DIR 指到项目目录——这是 novel-core 里最高优先级的定位方式。
 */
export function loadToolRuntime(projectPath: string): ToolRuntime {
  const dir = engineToolsDir()
  ensureEngineToolsFresh(dir)
  /* 书的身份用环境变量传给 novel-core（它的 projectDir() 里优先级最高的一条）。
   *
   * 以前是在**每次工具执行**时 set，执行完再还原。那是异步期间改全局状态：
   * 两个工具（或两轮对话）交叠时，后一个把值改掉，前一个 await 回来再读就是别人的书。
   * 引擎是**一个进程只服务一本书**（manager 保证），所以这件事本来就该在装载时定一次。 */
  process.env.WUQIAO_BOOK_DIR = projectPath
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.cjs'))
        .map((f) => f.replace(/\.cjs$/, ''))
    : []

  const tools: AgentTool<any>[] = []
  const byName = new Map<string, AgentTool<any>>()
  const missing: string[] = []

  for (const name of names) {
    let def: any
    try {
      const mod = requireFromMain(path.join(dir, `${name}.cjs`))
      // 大多数工具是 default 导出，novel_review 是命名导出；两种都收。
      def = mod?.default
      if (!def || typeof def.execute !== 'function') {
        def = Object.values(mod || {}).find((v: any) => v && typeof v.execute === 'function')
      }
    } catch (err) {
      console.warn(`[engine] 工具 ${name} 加载失败：${String(err)}`)
      missing.push(name)
      continue
    }
    if (!def || typeof def.execute !== 'function') {
      missing.push(name)
      continue
    }
    const agentTool: AgentTool<any> = {
      name,
      label: name,
      description: String(def.description || name),
      parameters: parametersOf(def),
      execute: async (_toolCallId, params, signal) => {
        if (signal?.aborted) throw new Error('已取消')
        return toToolResult(await def.execute(params))
      },
    }
    tools.push(agentTool)
    byName.set(name, agentTool)
  }

  if (missing.length) console.warn(`[engine] 以下工具未加载：${missing.join(', ')}`)
  return { tools, byName, missing }
}
