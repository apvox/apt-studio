/**
 * tool-labels.ts —— 「工作步骤」的词表与纯函数单一真源。
 *
 * 这一层只做字符串 / 结构映射，不碰 React、不碰状态：
 *   · 状态 → 文案 / 色调（一张表，JSX 里不再散 if）
 *   · 工具名 → 类别 / 名词（读 / 检索 / 写 …）
 *   · 工具名 + 参数 → 一行动作短语（读取 第3章.md / 检索「伏笔」 / 运行 pnpm test）
 *   · 运行中直接把当前动作拼进状态行（正在处理 · 读取 第3章.md）
 *   · 失败原因 / 详情段落 的格式化
 *
 * **这里不产生任何耗时文案**：工作步骤上不显示秒数（用户明确否掉）。
 * 计时戳与格式化函数已随 v3 一起删除，不要再加回来。
 *
 * 为什么状态映射、名词表、动作短语都收在这一个文件里：
 *   此前同一套规则散在 tool-display.ts、tool-summary.ts、ToolCallBlock.tsx 和
 *   read/search/terminal/diff 四张卡里各写一份，改一处漏三处。现在渲染组件
 *   一律调这里；要加新工具或改措辞，只动这一个文件。
 *
 * 为什么不在这里做视觉：纯函数才能用 vitest 钉住口径，不测渲染；
 *   颜色、字号、折叠动效属于组件与 CSS 层，不在本模块。
 */
import { useProjectStore } from '../../../stores/project-store'
import type { ToolCallInfo } from '../../../services/agent/tool-registry'

/* ─────────────────────────────────────────────────────────────
 * 状态映射（唯一一处）
 *
 * 为什么用一张表而不是 switch / JSX 里的三元：
 *   六个状态 × 三种表现（key / label / tone），散在组件里就是十几处 if，
 *   加状态时容易漏掉某一处（旧代码 waiting_confirm 的文案就和 running 混过）。
 *   表是声明式的，新增状态只能在这张表里加一行。
 *
 * waiting_confirm 归到 running 档而不是 ok：
 *   它确实还卡在等用户操作，不是完成——只是文案换成「等你确认」，
 *   色调仍用强调色提示"这里需要你"。
 * ───────────────────────────────────────────────────────────── */

type StepTone = 'accent' | 'muted' | 'danger'

interface StepStatusMeta {
  key: 'waiting' | 'running' | 'ok' | 'failed' | 'interrupted'
  label: string
  tone: StepTone
}

const STATUS_TABLE: Record<ToolCallInfo['status'], StepStatusMeta> = {
  pending: { key: 'waiting', label: '等待中', tone: 'muted' },
  running: { key: 'running', label: '进行中', tone: 'accent' },
  waiting_confirm: { key: 'running', label: '等你确认', tone: 'accent' },
  completed: { key: 'ok', label: '完成', tone: 'muted' },
  /* 没跑完，但也不是"跑错了"：使用中性色 + 明确文案，不用红字 */
  interrupted: { key: 'interrupted', label: '已中断', tone: 'muted' },
  failed: { key: 'failed', label: '失败', tone: 'danger' },
}

export function stepStatus(status: ToolCallInfo['status']): StepStatusMeta {
  return STATUS_TABLE[status]
}

/* ─────────────────────────────────────────────────────────────
 * 工具分类（从 tool-display.ts 原样搬入，签名不变）
 *
 * event-handlers.ts 仍 import classifyTool / pickToolPath，所以这两个函数
 * 必须保持原签名与原判定顺序，渲染组之后再把引用改到本模块。
 * ───────────────────────────────────────────────────────────── */

type ToolVariant = 'bash' | 'read' | 'search' | 'write' | 'web' | 'todo' | 'task' | 'other'

/**
 * 工具名 → 分类。名字不完全可控（MCP/自定义工具也在里面），所以用包含匹配而不是等号。
 *
 * 加了 `web` 档，修一个**真 bug**：
 *   原来 `if (/read|fetch|view|cat|open/)` 把 **`fetch` 也归成了 `read`**，
 *   而分类里根本没有 web 这一档。后果是 ReadCard 会把网页内容当成"文件内容"渲染。
 *
 * **`web` 必须判在 `read` 之前** —— 否则 `fetch` 还是会被 `read` 那条吃掉。
 *   顺序在这个函数里是有语义的。
 */
export function classifyTool(name: string): ToolVariant {
  const n = (name || '').toLowerCase()
  if (/bash|shell|exec|command|run|pwsh|powershell|cmd/.test(n)) return 'bash'
  // web 先于 read（见上面注释：fetch 不能再被 read 吃掉）
  if (/fetch|web|http|url|websearch|web_search|browse/.test(n)) return 'web'
  // 这里**不能加 `file`** —— 加了之后 `write_file` / `edit_file` 会被
  //    `file` 先匹配走、归成 `read`（测试当场抓到的，光读正则看不出来）。
  //    原因：`file` 是**名词**，而这一层要判的是**动作**。动作词才该出现在这些正则里。
  if (/read|view|cat|open/.test(n)) return 'read'
  if (/grep|glob|search|find|list/.test(n)) return 'search'
  // 专用工具名必须先于通用动作词判断：`todowrite` 会被 `/write/` 先吃掉，
  // 明明是任务清单却显示「修改」。用 `^todo` 锚定开头，不会误吃别的名字。
  if (/^todo/.test(n)) return 'todo'
  if (/write|edit|create|update|patch|replace/.test(n)) return 'write'
  // `task` 起子代理（参数是 description/prompt），不是任务清单。
  // 放在最后判：`task` 词太短，放前面怕误吃 xxx_task_runner 这种名字。
  if (n === 'task' || /^task[_-]/.test(n) || /subagent|sub_agent/.test(n)) return 'task'
  return 'other'
}

/**
 * 工具参数里的**路径键** —— 集中在这里一份（原 diff/read/agent-store 三处共用）。
 *
 * 键的顺序是有意义的：**前面的优先**。`path` 最常见，`file` 最泛（放最后）。
 */
export const TOOL_PATH_KEYS: readonly string[] = ['path', 'file_path', 'filePath', 'filename', 'file']
/* 为测试导出：pickToolPath 是产品里唯一的取路径入口，这张键表导出只为钉住"顺序即优先级"。 */

/** 从工具参数里取路径（取不到返回 undefined）—— 这是**唯一**的取路径入口 */
export function pickToolPath(args: Record<string, unknown> | undefined): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  for (const k of TOOL_PATH_KEYS) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

/* ─────────────────────────────────────────────────────────────
 * 步骤类别与名词（摘要里计数用）
 * ───────────────────────────────────────────────────────────── */

type StepKind = 'read' | 'search' | 'write' | 'command' | 'web' | 'todo' | 'task' | 'skill' | 'other'

interface StepCategory {
  kind: StepKind
  noun: string
}

/**
 * 本项目一步写一章正文的工具。
 * 摘要里不再单列「写章」——摘要行压到单字「写」；具体是写第几章看展开后的行动作。
 */
function isSkillTool(name: string, source?: string): boolean {
  const n = (name || '').toLowerCase()
  return source === 'skill' || n === 'skill' || /^skill[-_]/.test(n)
}

/**
 * 工具名 → { 类别, 名词 }。
 * 产品代码里由 ToolCallBlock 选图标；导出同时给单测逐类钉口径。
 */
export function stepCategory(toolName: string, source?: string): StepCategory {
  if (isSkillTool(toolName, source)) return { kind: 'skill', noun: '技能' }

  switch (classifyTool(toolName)) {
    case 'bash': return { kind: 'command', noun: '命令' }
    case 'web': return { kind: 'web', noun: '网页' }
    case 'read': return { kind: 'read', noun: '读' }
    case 'search': return { kind: 'search', noun: '检索' }
    case 'todo': return { kind: 'todo', noun: '清单' }
    case 'write': return { kind: 'write', noun: '写' }
    case 'task': return { kind: 'task', noun: '子任务' }
    default: return { kind: 'other', noun: '工具' }
  }
}

/* ─────────────────────────────────────────────────────────────
 * 路径 / 文本小工具（内部用，不导出）
 * ───────────────────────────────────────────────────────────── */

/** 路径相对化 —— 规则从 tool-display.ts 原样搬入（注释一并保留）。
 *
 *   路径摘要**先相对会话 cwd 缩短**，再把剩余的 POSIX Host home 写成 `~`；
 *   但 `filePath` 与 Host 打开仍使用作者给出的文件系统路径。
 *
 * 我原来只取**最后两段**（`…/deep/path`）—— 那样信息丢得太多：
 *   本书里的 `章节内容/第1章.md` 本来是能读懂的相对路径，被我截成了
 *   `…/章节内容/第1章.md`；而更深的目录会把有意义的中段整个切掉。
 *
 * 现在的顺序：
 *   ① 在会话 cwd（= 当前书目录）下 → **显示相对路径**，一个字都不省
 *   ② 在 home 下 → 写成 `~/...`
 *   ③ 都不匹配 → 才退到"最后两段 + …"
 *
 * 只影响**显示**；打开文件用的仍是原始路径（调用方拿的是别处的原值）。
 *
 * 测试抓到的 bug 仍保留防护：URL 会被当路径截断——
 *   `https://example.com/some/deep/path` 变成 `…/deep/path`，域名都没了。URL 一律原样返回。
 *
 * 为什么这里还允许读 store（纯函数的既有例外）：
 *   相对化必须知道当前书目录；这是迁移前就有的依赖，try/catch 兜底，
 *   拿不到 cwd 就跳过第①步，不抛错。渲染组件不新增对 store 的读取。
 */
function relativize(p: string): string {
  if (typeof p !== 'string' || !p) return p
  // URL 不碰（含协议头）
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return p
  // 只处理看起来像路径的
  if (!/[/\\]/.test(p)) return p
  const norm = p.replace(/\\/g, '/')

  // ① 相对会话 cwd（当前书目录）
  // 用静态 import 的 useProjectStore —— 渲染进程是 ESM，**不能用 require**（会直接报错）
  let cwd = ''
  try {
    cwd = useProjectStore.getState().currentProject?.path || ''
  } catch { /* 拿不到就跳过这一步 */ }

  if (cwd) {
    const c = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    if (c && norm.startsWith(c + '/')) return norm.slice(c.length + 1)
    if (c && norm === c) return '.'
  }

  // ② home 写成 ~（从路径自身推断，不额外依赖 Electron 的 app.getPath）
  //    只认 `C:/Users/<名>` 或 `/home/<名>` 或 `/Users/<名>` 这种标准形态，认不出就不动
  const m = norm.match(/^([A-Za-z]:\/Users\/[^/]+|\/home\/[^/]+|\/Users\/[^/]+)(\/.*)?$/)
  if (m) return '~' + (m[2] || '')

  // ③ 都不匹配 → 保留最后两段
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 2) return norm
  return '…/' + parts.slice(-2).join('/')
}

/** 取路径末段（基名），相对化之后再取，避免把 `~/` 留在基名里 */
function basename(p: string): string {
  const parts = p.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] || p
}

/** 从文本里抠「第 N 章」的章号；抠不到返回 undefined */
function chapterFromText(text: string): string | undefined {
  const m = text.match(/第(\d+)章/)
  return m ? m[1] : undefined
}

/** 章节号优先取参数字段，取不到再从 requirement 文案里抠 */
function chapterFromArgs(args: Record<string, unknown>): string | undefined {
  const cn = args.chapterNumber
  if (typeof cn === 'number' && Number.isFinite(cn)) return String(cn)
  if (typeof cn === 'string' && /^\d+$/.test(cn.trim())) return cn.trim()
  const req = args.requirement
  if (typeof req === 'string') return chapterFromText(req)
  return undefined
}

/** 按优先级取参数里第一个非空字符串；取不到返回 undefined */
function firstString(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = args[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

/** 技能名：不同实现字段名不一样，多认几个；取不到返回 undefined */
function skillName(args: Record<string, unknown>): string | undefined {
  return firstString(args, ['name', 'skill', 'skillName', 'command'])
}

function truncate(s: string, limit: number): string {
  return s.length > limit ? s.slice(0, limit) + '…' : s
}

/* ─────────────────────────────────────────────────────────────
 * 一行动作短语
 *
 * 优先级自上而下，顺序即语义：**专用工具名先于通用分类**。
 * 这条顺序是测试抓 bug 抓出来的：`novel_write_chapter` 里含 "write"，
 * 若先走通用分类会被判成"修改文件"，而它一步就是一章正文。
 * 通用动作（读 / 检索 / 写 / 命令…）只在专用名都不命中时才落地。
 * ───────────────────────────────────────────────────────────── */

/**
 * 一行 = 一个动作，短语是「动词 + 具体对象」。
 *
 * 例：读取 第3章.md / 写入 第12章.md / 修改 世界观.md / 检索「伏笔」 / 运行 pnpm test
 *
 * 不写「读第 3 章」这种半截话：动词与对象揉在一起，分不清是读还是写。
 * 拆成「动词 + 对象」后，`写入 第12章.md` 与 `读取 第12章.md` 一眼可辨；
 * 对象部分用等宽字体，路径感也出来了。
 *
 * 返回结构而不是拼好的字符串：对象部分要用等宽字体渲染（见 ToolCallBlock），
 * 渲染层要知道哪一截是路径/命令。`stepAction` 只是把它拼回一行给测试与导出用。
 */
export interface StepActionParts {
  verb: string
  object?: string
  /** 对象是否按等宽字体渲染（路径 / 命令 / 域名 / 代码片段） */
  mono?: boolean
}

/**
 * 本项目 novel_* 工具 → 一行人话动作。
 *
 * 为什么集中一张表：这些名字是给模型看的内部分发名（`novel_preflight`），
 * 直接显示在步骤行上，用户会以为"程序在调用一个我不认识的东西"。
 * 写章单独处理（要带章号），其余都在这里。以后新增工具必须在这里补一行；
 * 漏了也只落到"去下划线"的兜底，不会再出现原始名。
 */
const NOVEL_TOOL_VERBS: Record<string, string> = {
  novel_batch_write: '连续写章',
  novel_read_state: '读全书状态',
  novel_update_state: '更新状态',
  novel_search_knowledge: '检索前文',
  novel_foreshadow: '查伏笔',
  novel_plan: '看细纲',
  novel_preflight: '开写前检查',
  novel_review: '评审',
  novel_board: '看任务板',
  novel_name: '起名',
  novel_pacing: '测节奏',
  novel_consistency: '一致性检查',
  novel_humanize: '真人味检查',
  novel_restore: '恢复章节',
  novel_deconstruct: '拆书',
  novel_scan_rank: '扫榜',
  novel_voice_profile: '声音画像',
  novel_context_slim: '精简上下文',
  novel_create_project: '建书',
  novel_delete_chapter: '删章节',
  novel_get_style_rules: '取文风规则',
  novel_list_anchors: '看锚点',
  novel_set_anchor: '记锚点',
  novel_update_style: '更新文风规则',
}

export function stepActionParts(
  toolName: string,
  args: Record<string, unknown>,
  source?: string,
): StepActionParts {
  const name = toolName || ''
  const n = name.toLowerCase()

  // ① 技能：行短语是「加载技能 <名>」，命令正文不在行里（在详情段）
  if (isSkillTool(name, source)) {
    const sn = skillName(args)
    return sn ? { verb: '加载技能', object: sn } : { verb: '加载技能' }
  }

  // ② 本项目专用 novel_* 工具（专用名优先，见本文件顶部说明）
  //    这些工具是**用户看不见的内部名**，绝不能把 `novel_preflight` 直接甩到行上。
  //    每个都给一句人话动作；写章仍单独取章号拼成「写第 N 章」。
  if (name === 'novel_write_chapter') {
    const ch = chapterFromArgs(args)
    return { verb: ch ? `写第 ${ch} 章` : '写章节' }
  }
  const novelVerb = NOVEL_TOOL_VERBS[name]
  if (novelVerb) return { verb: novelVerb }
  // 兜底：以后新加 novel_* 没来得及登记时，至少把下划线拆成人话，不再出现原始工具名
  if (name.startsWith('novel_')) {
    return { verb: name.replace(/^novel_/, '').replace(/_/g, ' ') }
  }

  const variant = classifyTool(name)

  // ③ 读：对象恒是文件名（含扩展名），不再把「第 N 章」当成另一种短语
  if (variant === 'read') {
    const raw = pickToolPath(args)
    if (!raw) return { verb: '读取' }
    return { verb: '读取', object: basename(relativize(raw)), mono: true }
  }

  // ④ 检索：关键词加直角引号，避免和前后文黏在一起
  if (variant === 'search') {
    const q = firstString(args, ['pattern', 'query'])
    if (!q) return { verb: '检索' }
    return { verb: '检索', object: `「${truncate(q.split('\n')[0], 40)}」` }
  }

  // ⑤ 写：write/create 是「写入」，edit/patch 是「修改」——两者在书稿里后果完全不同
  if (variant === 'write') {
    const verb = /edit|patch|replace/.test(n) ? '修改' : '写入'
    const raw = pickToolPath(args)
    if (!raw) return { verb }
    return { verb, object: basename(relativize(raw)), mono: true }
  }

  // ⑥ 命令：对象是命令首行（截 40 字）；整条命令去详情段看
  if (variant === 'bash') {
    const cmd = firstString(args, ['command', 'cmd'])
    if (!cmd) return { verb: '运行命令' }
    return { verb: '运行', object: truncate(cmd.split('\n')[0].trim(), 40), mono: true }
  }

  // ⑦ 网页：对象是域名，不是整条 URL（URL 太长，行里只留出处）
  if (variant === 'web') {
    const raw = firstString(args, ['url'])
    const host = raw ? hostnameOf(raw) : ''
    if (host) return { verb: '访问', object: host, mono: true }
    const q = firstString(args, ['query'])
    return q ? { verb: '搜索网页', object: `「${truncate(q, 40)}」` } : { verb: '访问网页' }
  }

  if (variant === 'todo') return { verb: '更新清单' }
  if (variant === 'task') return { verb: '派子任务' }
  if (/question|ask|confirm/i.test(n)) return { verb: '等你确认' }

  // ⑧ 其它：调用 <工具名>（参数摘要在详情里，不占行）
  return { verb: '调用', object: name || '工具' }
}

/** 拼回一行（导出给测试与日志；渲染用 stepActionParts 拿分片） */
export function stepAction(
  toolName: string,
  args: Record<string, unknown>,
  source?: string,
): string {
  const { verb, object } = stepActionParts(toolName, args, source)
  if (!object) return verb
  // 直角引号关键词不加空格：`检索「伏笔」` 读起来是一个词，
  // 中间插空格会变成"检索 「伏笔」"，像两个东西。
  return object.startsWith('「') ? `${verb}${object}` : `${verb} ${object}`
}

/** 从 URL 取域名；URL 不合法就退回原文（截 40 字） */
function hostnameOf(raw: string): string {
  try {
    const u = new URL(raw)
    return u.host || raw
  } catch {
    return truncate(raw.trim(), 40)
  }
}

/* ─────────────────────────────────────────────────────────────
 * 失败计数
 * ───────────────────────────────────────────────────────────── */

/** 失败步数（摘要行末尾要单独上一段红字） */
export function countFailed(calls: Array<{ status?: string }>): number {
  return calls.filter(c => c.status === 'failed').length
}

/**
 * 详情预览截断：只留前 `limit` 行，返回省掉的行数。
 *
 * 为什么不在这里加「还有 N 行」这句话：文案由渲染层决定要不要放按钮，
 * 这里只给数字，保持纯函数可测。
 */
export function previewLines(text: string, limit = 8): { text: string; hidden: number } {
  const lines = String(text ?? '').split('\n')
  if (lines.length <= limit) return { text: String(text ?? ''), hidden: 0 }
  return { text: lines.slice(0, limit).join('\n'), hidden: lines.length - limit }
}

/* ─────────────────────────────────────────────────────────────
 * 失败原因格式化
 *
 * 这里**没有耗时格式化**了：v3 起步骤行与思考行都不显示秒数，
 * 计时戳、每秒定时器、formatElapsed 一并删掉。要恢复先问用户。
 * ───────────────────────────────────────────────────────────── */

/**
 * 失败原因：取首行、去空白、超长截断加 …（默认 160 字）。
 * 多行报错只露第一行——整段堆栈在详情段里，行上只留最有信息量的一句。
 */
export function failureLine(error: string | undefined, limit = 160): string {
  if (!error) return ''
  const first = String(error).split('\n')[0].trim()
  if (!first) return ''
  return first.length > limit ? first.slice(0, limit) + '…' : first
}

/* ─────────────────────────────────────────────────────────────
 * 详情段落（替代 io-card 与四张专用卡）
 *
 * 统一成一块等宽文本：命令 / 输入 / 输出 / 结果 / 错误。
 * **不解析 diff、不做行号、不做文件分组**——旧四张卡各自的摘要与容错不再保留：
 *   拿不到内容就不出段，不硬造一段"看起来有东西"的 diff。
 * ───────────────────────────────────────────────────────────── */

interface StepDetailSection {
  label: string
  text: string
  kind: 'code' | 'text' | 'error'
}

export function stepDetails(call: {
  toolName: string
  arguments: Record<string, unknown>
  result?: string
  error?: string
  progressOutput?: string
}): StepDetailSection[] {
  const sections: StepDetailSection[] = []
  const variant = classifyTool(call.toolName)

  // 命令类：第一段给命令本身；命令类的产出已经在「输出」语义里，
  // 下面不再重复放「结果」段。
  if (variant === 'bash') {
    const cmd = firstString(call.arguments, ['command', 'cmd'])
    if (cmd) sections.push({ label: '命令', text: cmd, kind: 'code' })
  }

  if (call.arguments && Object.keys(call.arguments).length > 0) {
    sections.push({ label: '输入', text: JSON.stringify(call.arguments, null, 2), kind: 'code' })
  }

  if (call.progressOutput && call.progressOutput.trim()) {
    sections.push({ label: '输出', text: call.progressOutput, kind: 'text' })
  }

  if (call.result && variant !== 'bash') {
    sections.push({ label: '结果', text: call.result, kind: 'text' })
  }

  // 错误永远放最后：先看输入产出，最后才是出错原因。
  if (call.error && call.error.trim()) {
    sections.push({ label: '错误', text: call.error, kind: 'error' })
  }

  return sections
}
