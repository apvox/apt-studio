/**
 * Agent 工具注册表。
 *
 * 内置工具、MCP 工具、技能工具都实现同一个 AgentTool 接口：引擎只认这一个接口，
 * 界面靠 `source` 决定怎么标注来源。注册表本身不做任何业务判断——它只回答
 * "有哪些工具、按名字取到哪一个、按来源整批摘掉哪些"。
 *
 * 摘除操作按"来源"和"名字前缀"两种粒度存在，因为它们对应两种真实事件：
 * MCP 服务器断开（整类摘）、单个服务器重连（按 `mcp__<server>__` 前缀摘）。
 */

/**
 * 一个参数的说明。
 *
 * 名字不再叫 type：这里的 kind 是给模型看的类型词（string / number / …），
 * 和 JSON Schema 里那个约束对象结构的 `type: 'object'` 不是一回事，混用会读错。
 */
export interface ToolParamSpec {
  /** 类型词，例如 string / number / boolean */
  kind: string
  /** 这个参数是什么、能吃哪些值 */
  doc: string
  /** 枚举候选；有它时提示词里会把可选值单列一行 */
  choices?: string[]
  /** 缺省值；undefined 表示没有默认值 */
  fallback?: unknown
}

/**
 * 一个工具的参数表：字段名 → 说明。
 * 必填项单独成行（`required`），不要求每个字段再自带一个 isRequired 标记——
 * 那种写法会让"两个地方都说是必填、其中一处忘了改"变成可能。
 */
export interface ToolArgsSpec {
  params: Record<string, ToolParamSpec>
  required?: string[]
}

export interface ToolArtifact {
  type: 'file_created' | 'file_modified' | 'workflow_started' | 'tab_opened'
  path?: string
  name: string
  /** 落在项目外（比如临时目录）：文件可能已被清理，卡片要标出来 */
  outsideProject?: boolean
}

export interface ToolCallInfo {
  id: string
  toolName: string
  arguments: Record<string, unknown>
  /**
   * `interrupted` = 这一行开始时在跑，但那一轮没有正常收尾（用户停止 / 应用重启）。
   * 不并进 `failed`：没跑完和跑错了是两回事，失败要红字报原因，中断只需要如实说"没跑完"。
   */
  status: 'pending' | 'running' | 'completed' | 'failed' | 'waiting_confirm' | 'interrupted'
  result?: string
  error?: string
  source?: string
  /** 长任务的进度文案，例如「正在写章… 已写 800 字」 */
  progressLabel?: string
  /** 流式输出（bash 这类运行中的实时内容） */
  progressOutput?: string
}

/**
 * 工具执行结果。
 *
 * 判别联合：成功一定带回灌正文，失败一定带原因。调用方只需判 `status` 一下，
 * 不必再靠"success 为真但 content 是空串"这种半成功状态去猜。
 */
export type ToolOutcome =
  | { status: 'ok'; output: string; artifacts?: ToolArtifact[] }
  | { status: 'failed'; failure: string; artifacts?: ToolArtifact[] }

export type ToolSource = 'builtin' | 'mcp' | 'skill'

export interface AgentTool {
  name: string
  description: string
  source: ToolSource
  argsSpec: ToolArgsSpec
  /** 写入型操作要用户点确认 */
  requiresConfirmation: boolean
  isReadOnly: boolean
  execute: (args: Record<string, unknown>) => Promise<ToolOutcome>
  userFacingName?: string
}

/** 提示词里给来源标一个短标签，让模型知道这个能力是谁提供的 */
const SOURCE_TAG: Record<ToolSource, string> = {
  builtin: '',
  mcp: ' [MCP]',
  skill: ' [Skill]',
}

const CALL_PROTOCOL = `## 工具系统

你可以通过调用工具来获取项目数据或执行操作。

### 调用格式

使用以下 XML 格式调用工具：

<tool_call>
{"name": "工具名称", "arguments": {"参数名": "参数值"}}
</tool_call>

### 重要规则

1. **每次回复最多放一个** <tool_call> 标签。
2. 调用工具后，系统会自动执行并返回 <tool_result> 结果。
3. **收到 <tool_result> 后你必须继续推理**，根据工具返回的数据回答用户问题。不要就此停止。
4. 如果一个工具的结果不够，你可以在下一轮继续调用另一个工具。
5. 不要在正文中引用或复述 <tool_call> 标签的内容。
6. 只读工具自动执行。写入型工具（标记 ⚠️）需要用户确认。

### 示例交互

用户：帮我分析第一章
助手：好的，我先获取第一章的内容。
<tool_call>
{"name": "read_drafts", "arguments": {"chapter_number": 1}}
</tool_call>

（系统返回 tool_result 后，助手根据结果继续分析）

### 可用工具列表

`

/** 一个工具的参数小节：必填与否、可选值、默认值都写在同一行，模型不必再回看参数表 */
function describeParams(spec: ToolArgsSpec): string {
  const required = new Set(spec.required ?? [])
  const lines: string[] = []
  for (const [name, param] of Object.entries(spec.params)) {
    const parts = [`- ${name} (${param.kind}，${required.has(name) ? '必填' : '可选'}): ${param.doc}`]
    if (param.choices?.length) parts.push(`[可选值: ${param.choices.join(', ')}]`)
    if (param.fallback !== undefined) parts.push(`(默认: ${JSON.stringify(param.fallback)})`)
    lines.push(parts.join(' '))
  }
  return lines.length > 0 ? `参数：\n${lines.join('\n')}` : ''
}

/** 一个工具在提示词里的整段：标题（含来源与确认标记）、说明、参数 */
function describeTool(tool: AgentTool): string {
  const confirm = tool.requiresConfirmation ? ' ⚠️需确认' : ''
  const head = `#### ${tool.userFacingName ?? tool.name}${SOURCE_TAG[tool.source]}${confirm}`
  const params = describeParams(tool.argsSpec)
  return params ? `${head}\n${tool.description}\n${params}\n` : `${head}\n${tool.description}\n`
}

class ToolRegistry {
  private tools = new Map<string, AgentTool>()

  /** 同名注册会被覆盖；记一条警告，因为覆盖通常是"两份定义漂移了"的信号 */
  register(tool: AgentTool): void {
    if (this.tools.has(tool.name)) console.warn(`[ToolRegistry] "${tool.name}" 被覆盖注册`)
    this.tools.set(tool.name, tool)
  }

  registerAll(tools: AgentTool[]): void {
    for (const tool of tools) this.register(tool)
  }

  unregister(name: string): boolean {
    return this.tools.delete(name)
  }

  /** 批量摘除的唯一实现：按来源摘、按前缀摘都走它，省得两处各写一遍遍历 */
  private removeWhere(matches: (tool: AgentTool, name: string) => boolean): number {
    let removed = 0
    for (const [name, tool] of this.tools) {
      if (!matches(tool, name)) continue
      this.tools.delete(name)
      removed += 1
    }
    return removed
  }

  /** 某一类来源整体下线（例如 MCP 连接断开） */
  unregisterBySource(source: ToolSource): number {
    return this.removeWhere((tool) => tool.source === source)
  }

  /** 单个 MCP 服务器断开：名字都带 mcp__<server>__ 前缀 */
  unregisterByPrefix(prefix: string): number {
    return this.removeWhere((_tool, name) => name.startsWith(prefix))
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name)
  }

  listAll(): AgentTool[] {
    return [...this.tools.values()]
  }

  listBySource(source: ToolSource): AgentTool[] {
    return this.listAll().filter((tool) => tool.source === source)
  }

  get size(): number {
    return this.tools.size
  }

  /**
   * 拼出系统提示里的工具清单。没有可用工具时返回空串——
   * 一段只有"怎么调工具"却没有工具可调的说明，只会诱导模型编造工具名。
   */
  generateToolPrompt(filter?: (tool: AgentTool) => boolean): string {
    const tools = this.listAll().filter((tool) => !filter || filter(tool))
    if (tools.length === 0) return ''
    return CALL_PROTOCOL + tools.map(describeTool).join('\n')
  }

  clear(): void {
    this.tools.clear()
  }
}

export const toolRegistry = new ToolRegistry()
