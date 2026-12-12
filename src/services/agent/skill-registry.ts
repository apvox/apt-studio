/**
 * Skill 注册中心：内置技能、用户技能（~/.wuqiao/skills）、项目技能（<书>/.wuqiao/skills）。
 *
 * 三层来源的覆盖顺序是产品语义的一部分：内置 → 用户 → 项目，同名技能后者覆盖前者
 * （项目里放一份 SKILL.md 就能就地改掉内置行为，不必动安装目录）。
 * 技能同时要被模型当成工具调用，因此注册完写入工具表，工具名统一 `skill__<name>`。
 *
 * 解析只认 frontmatter 里最常见的四种写法（字符串、引号串、方括号数组、true/false），
 * 遇到更复杂的 YAML 不做猜测——猜错的成本是"技能静默不生效"，比直接不支持更难排查。
 */
import { BUILTIN_SKILLS } from './builtin-skills'
import { toolRegistry, type AgentTool } from './tool-registry'
import { host } from '../ipc-client'
import { useProjectStore } from '../../stores/project-store'

export type SkillSource = 'builtin' | 'user' | 'project'

/**
 * 技能的描述层。
 *
 * 展示名只留一个字段（label）：菜单、工具列表、上下文块都读它，
 * 不再保留"有 displayName 用 displayName、没有退回 name"的两级兜底——
 * 那种写法最后一定会出现"菜单里一个名字、模型那边另一个名字"。
 */
export interface SkillDescriptor {
  /** 稳定标识；斜杠命令名与工具名都从这里派生 */
  id: string
  /** 展示名 */
  label: string
  /** 一句话说明它做什么 */
  summary: string
  /** 什么时候该用它；拼在工具描述后半句 */
  guidance?: string
  version?: string
  /** 允许调用的工具名集合；缺省表示不限制 */
  capabilities?: string[]
  /** 调用时的参数提示 */
  argHint?: string
  /** 是否出现在斜杠菜单里；缺省视为可见 */
  userFacing?: boolean
}

/**
 * 加载完成的技能 = 描述 + 正文 + 出处。
 *
 * 出处分三个字段而不是塞进一个对象，是按使用者的取向拆的：
 * 菜单只看 origin，工具名派生用 root，出错定位要 sourceFile。
 */
export interface LoadedSkill {
  descriptor: SkillDescriptor
  /** SKILL.md 正文（frontmatter 之后的部分） */
  body: string
  origin: SkillSource
  /** 磁盘目录；内置技能为空串 */
  root: string
  /** SKILL.md 的完整路径；内置技能用伪协议表示"来自代码" */
  sourceFile: string
}

const SKILL_FILE = 'SKILL.md'
const FRONTMATTER = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/

type FrontmatterFields = Record<string, string | string[] | boolean>

/** frontmatter 里的字符串可带可不带引号，两种写法都当同一种值处理 */
function stripQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && (trimmed.startsWith('"') || trimmed.startsWith("'")) && trimmed.endsWith(trimmed[0])) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseFrontmatter(text: string): FrontmatterFields {
  const fields: FrontmatterFields = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    // 空行与 # 注释不参与；没有冒号或冒号打头（其实是续行）一律跳过
    if (!trimmed || trimmed.startsWith('#')) continue
    const colon = trimmed.indexOf(':')
    if (colon <= 0) continue

    const key = trimmed.slice(0, colon).trim()
    const raw = trimmed.slice(colon + 1).trim()

    if (raw.startsWith('[') && raw.endsWith(']')) {
      fields[key] = raw
        .slice(1, -1)
        .split(',')
        .map((item) => stripQuotes(item))
        .filter(Boolean)
      continue
    }
    if (raw === 'true' || raw === 'false') {
      fields[key] = raw === 'true'
      continue
    }
    fields[key] = stripQuotes(raw)
  }
  return fields
}

/** 只读字符串字段：数组或布尔值不能当字符串用，宁可当作没写 */
function textField(fields: FrontmatterFields, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = fields[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

function listField(fields: FrontmatterFields, key: string): string[] | undefined {
  const value = fields[key]
  return Array.isArray(value) ? value : undefined
}

/** 把一份 SKILL.md 解析成技能；没有 frontmatter 时整篇都是正文 */
export function parseSkillMd(
  raw: string,
  fallbackId: string,
  origin: SkillSource,
  root: string,
  sourceFile: string,
): LoadedSkill {
  const matched = raw.match(FRONTMATTER)
  const fields: FrontmatterFields = matched ? parseFrontmatter(matched[1]) : {}
  const body = matched ? raw.slice(matched[0].length) : raw
  const id = textField(fields, 'name') || fallbackId
  const label = textField(fields, 'display_name', 'displayName') || id

  return {
    descriptor: {
      id,
      label,
      summary: textField(fields, 'description') || `技能：${id}`,
      guidance: textField(fields, 'when_to_use', 'whenToUse'),
      version: textField(fields, 'version'),
      capabilities: listField(fields, 'allowed-tools'),
      argHint: textField(fields, 'argument-hint', 'argumentHint'),
      // 只有显式写 false 才从菜单里隐藏：缺省表示"允许用户直接调用"
      userFacing: fields['user-invocable'] !== false,
    },
    body: body.trim(),
    origin,
    root,
    sourceFile,
  }
}

/** 技能在工具表里的统一前缀：模型看到的名字必须与菜单里展示的名字能对上 */
const TOOL_PREFIX = 'skill__'

class SkillRegistry {
  private skills = new Map<string, LoadedSkill>()

  /** 同名覆盖：覆盖顺序由调用方决定（内置 → 用户 → 项目） */
  register(skill: LoadedSkill): void {
    this.skills.set(skill.descriptor.id, skill)
  }

  get(id: string): LoadedSkill | undefined {
    return this.skills.get(id)
  }

  listAll(): LoadedSkill[] {
    return [...this.skills.values()]
  }

  listBySource(origin: SkillSource): LoadedSkill[] {
    return this.listAll().filter((skill) => skill.origin === origin)
  }

  /**
   * 重载前清空。
   *
   * 直接换一张新表而不是就地 clear()：换项目时别处可能正攥着 listAll() 拿到的数组，
   * 就地清空会让那些引用指向一张"突然变空"的表，排查起来极难。
   */
  reset(): void {
    this.skills = new Map()
  }

  /**
   * 扫一个目录：每个子目录里找 SKILL.md。
   * 单个技能坏了就跳过——一个 SKILL.md 写坏不该让整批技能都消失；
   * 目录不存在直接返回 0。
   */
  async loadFromDirectory(dir: string, origin: SkillSource): Promise<number> {
    const entries = await host.invoke('fs:list-dir', dir).catch(() => [])
    const candidates = entries.filter((entry) => entry.isDir)

    const loaded = await Promise.all(
      candidates.map(async (entry): Promise<LoadedSkill | null> => {
        const sourceFile = `${entry.path}/${SKILL_FILE}`
        try {
          const exists = await host.invoke('fs:check-exists', sourceFile)
          if (!exists) return null
          const read = await host.invoke('fs:read-file', sourceFile)
          if (!read.success) return null
          return parseSkillMd(read.content, entry.name, origin, entry.path, sourceFile)
        } catch {
          return null
        }
      }),
    )

    let count = 0
    for (const skill of loaded) {
      if (!skill) continue
      this.register(skill)
      count += 1
    }
    return count
  }

  /** 三层来源依次加载，最后把技能写进工具表 */
  async loadAll(): Promise<void> {
    this.reset()

    for (const skill of BUILTIN_SKILLS) {
      this.register({
        descriptor: skill.descriptor,
        body: skill.content,
        origin: 'builtin',
        // 内置技能没有磁盘位置：root 留空，sourceFile 用伪协议表示"来自代码"
        root: '',
        sourceFile: `builtin://${skill.descriptor.id}`,
      })
    }

    const home = await host.invoke('config:get-wuqiao-home').catch(() => '')
    if (home) await this.loadFromDirectory(`${home}/skills`, 'user')

    const project = useProjectStore.getState().currentProject
    if (project) await this.loadFromDirectory(`${project.path}/.wuqiao/skills`, 'project')

    this.registerTools()
  }

  /**
   * 每个技能一个工具，执行时把正文回灌给模型：
   * 技能不是可执行代码，它的"执行"就是"把这段说明交给模型照着做"。
   */
  private registerTools(): void {
    // 先清掉上一次注册的技能工具：技能目录变了，工具表必须跟着变
    toolRegistry.unregisterBySource('skill')

    for (const skill of this.listAll()) {
      const { descriptor, body, root } = skill
      const tool: AgentTool = {
        name: `${TOOL_PREFIX}${descriptor.id}`,
        description: descriptor.guidance ? `${descriptor.summary} — ${descriptor.guidance}` : descriptor.summary,
        source: 'skill',
        argsSpec: {
          params: {
            args: { kind: 'string', doc: descriptor.argHint ?? '可选：调用参数' },
          },
        },
        // 读一份说明给模型看，不改任何东西：不需要确认，也不算写操作
        requiresConfirmation: false,
        isReadOnly: true,
        userFacingName: descriptor.label,
        execute: async (toolArgs) => {
          const args = typeof toolArgs.args === 'string' ? toolArgs.args : ''
          let text = body.replaceAll('${SKILL_DIR}', root)
          // 参数只在真的传了的时候才替换：没参数时留着占位符，模型能看到"这里本该有个参数"
          if (args) text = text.replaceAll('${args}', args).replaceAll('$1', args)
          return { status: 'ok', output: `[Skill: ${descriptor.label}]\n\n${text}` }
        },
      }
      toolRegistry.register(tool)
    }
  }
}

export const skillRegistry = new SkillRegistry()
