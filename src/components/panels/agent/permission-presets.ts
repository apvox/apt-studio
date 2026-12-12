/**
 * permission-presets.ts — 权限三档。
 *
 * 三档定义（字面值保留，便于对接 CLI/协议）：
 *   preset.readOnly        key: read-only          仅可查看
 *   preset.workspaceWrite  key: workspace-write    工作区内修改
 *   preset.fullAccess      key: danger-full-access 完全权限  ← 选它要确认
 *   设置里的标签只影响之后新建的会话；composer 控件管当前会话。
 *
 * 键名 `danger-full-access` 与系统提示用语一致，不是本项目自造。
 */

/** 三档。键名固定，别改——将来对接 CLI/协议时能直接对上 */
export type PermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface PermissionRule {
  /** 工具名，或特殊键（`*` 兜底 / external_directory / doom_loop / question / plan_enter / plan_exit） */
  permission: string
  action: 'allow' | 'ask' | 'deny'
  pattern: string
}

interface PermissionPreset {
  key: PermissionMode
  /** 界面文案 */
  label: string
  /** 输入框那一行太窄时用的短名。全称留给 tooltip 和下拉菜单。
   *  用户报"模型选择和权限挤在一起"——侧栏 320px 里
   *    「工作区内修改」占 6 个字，把模型名挤成 `deepsee…`。） */
  shortLabel?: string
  /** 一句话说明它到底是什么意思 */
  description: string
  /** 选中时的风险确认文案；没有就不用确认 */
  confirm?: string
  rules: PermissionRule[]
}

/**
 * wuqiao 认识的工具名（从二进制里挖出来的完整列表）。
 * 规则表按这个列表逐条生成——这样改 wuqiao 版本加了新工具时，
 *   只要往这里加一个名字，三档的规则就都跟上了，不会漏掉某个工具让它回落到旧的 `*` 规则。
 */
const WUQIAO_TOOLS = ['bash', 'read', 'edit', 'glob', 'grep', 'webfetch', 'task', 'todowrite', 'websearch', 'lsp', 'skill'] as const

/** 只读类工具：三档里都允许（读、搜、看网页都不改变任何东西） */
const READ_ONLY_TOOLS = new Set<string>(['read', 'glob', 'grep', 'webfetch', 'websearch', 'lsp', 'skill', 'todowrite'])

/**
 * 生成某一档的**完整**规则表。
 *
 * 为什么必须整份而不是只发差异：wuqiao 的 `PATCH /session/{id}` 是 **merge 不是 replace**
 *   （源码：`_m.merge(existing, payload)`），旧规则会留着。
 *   实测过优先级：先设 `{"*":"allow"}` 再设 `{bash:"deny"}` → 金丝雀文件确实没写成，
 *   说明**后设的规则赢**。
 *   推论：把目标档的规则追加在末尾就能覆盖旧的——但前提是**每个工具都要列到**，
 *   漏掉的那个会回落到更早的 `*` 规则上，于是"切了档但没生效"。
 *
 * 数组会随切换次数增长（每次追加一组）。会话级的、量级很小，
 *   而且行为始终由最后一组决定，所以不影响正确性。
 */
function buildRules(mode: PermissionMode): PermissionRule[] {
  const actionFor = (tool: string): 'allow' | 'ask' | 'deny' => {
    if (mode === 'danger-full-access') return 'allow'
    if (READ_ONLY_TOOLS.has(tool)) return 'allow'
    if (mode === 'read-only') return 'deny'
    // workspace-write 这一档的语义就是「**工作区内**随便改」——所以 edit 必须 allow，
    // 边界由 external_directory 那条守住（工作区外一律 deny）。
    // edit 必须在上面的分支里被处理掉：落到最后的 `return 'ask'` 会让改文件仍然每次弹确认——
    //   那正是这个档位要解决的问题，等于这档白设。单元测试会抓这个。
    //   （"工作区内修改：edit 放行 → 实际 edit=ask"）。
    if (tool === 'edit') return 'allow'
    // bash / task 有副作用（装依赖、删东西、派子代理）：这一档下先问一声
    return 'ask'
  }
  const fallback: 'allow' | 'ask' | 'deny' =
    mode === 'danger-full-access' ? 'allow' : mode === 'read-only' ? 'deny' : 'ask'

  return [
    ...WUQIAO_TOOLS.map(t => ({ permission: t, action: actionFor(t), pattern: '*' })),
    // 工作区外的目录：只有完全权限才放开（read-only 和 workspace-write 都挡）
    { permission: 'external_directory', action: mode === 'danger-full-access' ? 'allow' : 'deny', pattern: '*' },
    // question：模型向你提问本身不是危险操作，三档一律放行。
    // 不加这条，wuqiao 建会话时给的是 `question: deny` ——
    // 模型问了、卡片也到不了界面，看起来就是「卡住、不出询问卡」。
    { permission: 'question', action: 'allow', pattern: '*' },
    // 兜底：以后新增的工具按这一档的松紧走，不会默认放行
    { permission: '*', action: fallback, pattern: '*' },
  ]
}

export const PERMISSION_PRESETS: Record<PermissionMode, PermissionPreset> = {
  'read-only': {
    key: 'read-only',
    label: '仅可查看',
    description: '只能读文件和搜索，不能改任何东西',
    rules: buildRules('read-only'),
  },
  'workspace-write': {
    key: 'workspace-write',
    label: '工作区内修改',
    shortLabel: '工作区',
    description: '可以在本书目录里改文件；执行命令前会问你',
    rules: buildRules('workspace-write'),
  },
  'danger-full-access': {
    key: 'danger-full-access',
    label: '完全权限',
    description: '不再询问，任何操作直接执行（含工作区外的目录）',
    // 确认档位切换的提示文案
    confirm: '确认启用完全权限？',
    rules: buildRules('danger-full-access'),
  },
}

export const PERMISSION_ORDER: PermissionMode[] = ['read-only', 'workspace-write', 'danger-full-access']

export function getPreset(mode: PermissionMode | undefined): PermissionPreset {
  return PERMISSION_PRESETS[mode ?? 'workspace-write'] ?? PERMISSION_PRESETS['workspace-write']
}

/** 给界面用：判断是不是已知的三档之一（存量会话可能没有这个字段） */
export function isPermissionMode(v: unknown): v is PermissionMode {
  return v === 'read-only' || v === 'workspace-write' || v === 'danger-full-access'
}
