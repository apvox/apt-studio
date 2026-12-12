/**
 * 快捷键的「事实层」：一张表 + 匹配 / 格式化 / 冲突判定，纯函数，不读 DOM、不碰 store。
 *
 * 为什么要单独一层：
 *   · 全局监听（useGlobalShortcuts）、编辑器（CodeMirrorEditor）、设置页（ShortcutsSection）
 *     三处都要认同一套组合键；各写一份 if 链，改键之后必有一处漏改。
 *   · 键位要能存、要能校验。把「什么算合法」写在这里，设置页只负责显示错误。
 *
 * 约定（Windows 桌面）：
 *   · 一律要求 Ctrl（mac 上 meta 也认，但界面文案统一写 Ctrl）。
 *   · 复制 / 粘贴 / 新建 / 打开 / 关闭页签 / 缩放这些**内置键**不可被抢占，
 *     占了会和系统或既有功能双触发，所以登记为保留组合。
 */

export type ShortcutId =
  | 'toggleAgent'
  | 'toggleSidebar'
  | 'toggleTerminal'
  | 'focusMode'
  | 'lockScreen'
  | 'findInDoc'
  | 'saveDoc'

/** 一个组合键：不含 Meta —— 应用只面向 Windows，事件里的 meta 统一折算成 Ctrl */
export interface KeyBinding {
  key: string
  ctrl: boolean
  shift: boolean
  alt: boolean
}

export interface ShortcutDef {
  id: ShortcutId
  label: string
  description: string
  /** window = 窗级动作（全局监听）；editor = 只在编辑区生效 */
  scope: 'window' | 'editor'
  default: KeyBinding
}

/** 顺序即设置页顺序。默认值与旧版 useGlobalShortcuts / CodeMirror 里的硬编码一致。 */
export const SHORTCUTS: ShortcutDef[] = [
  {
    id: 'toggleAgent', label: '写作助手', scope: 'window',
    description: '展开 / 收起右侧对话面板',
    default: { key: 'j', ctrl: true, shift: false, alt: false },
  },
  {
    id: 'toggleSidebar', label: '左栏', scope: 'window',
    description: '展开 / 收起左侧书库与目录',
    default: { key: 'b', ctrl: true, shift: false, alt: false },
  },
  {
    id: 'toggleTerminal', label: '底部终端', scope: 'window',
    description: '打开 / 收起命令面板',
    default: { key: '`', ctrl: true, shift: false, alt: false },
  },
  {
    id: 'focusMode', label: '专注模式', scope: 'window',
    description: '隐藏两侧面板，只留正文',
    default: { key: 'f', ctrl: true, shift: true, alt: false },
  },
  {
    id: 'lockScreen', label: '锁定屏幕', scope: 'window',
    description: '需要先在「安全」里设过密码',
    default: { key: 'l', ctrl: true, shift: false, alt: false },
  },
  {
    id: 'findInDoc', label: '文内查找 / 替换', scope: 'editor',
    description: '在当前文稿里打开查找面板',
    default: { key: 'f', ctrl: true, shift: false, alt: false },
  },
  {
    id: 'saveDoc', label: '立即保存', scope: 'editor',
    description: '跳过自动保存的防抖，马上写盘',
    default: { key: 's', ctrl: true, shift: false, alt: false },
  },
]

export const SHORTCUT_BY_ID = Object.fromEntries(
  SHORTCUTS.map((s) => [s.id, s])
) as Record<ShortcutId, ShortcutDef>

/** 裸 Ctrl 组合里被系统或既有功能占用的键（带 Shift / Alt 的另算） */
const RESERVED_BARE = new Set([
  'c', 'v', 'x', 'a', 'z', 'y', // 编辑
  'n', 'o', 'w', 'k', // 新建 / 打开 / 关页签 / 主页搜索
  '0', '=', '-', '+', // 缩放
  'space', 'tab', 'enter', 'escape',
])

/** 把 KeyboardEvent.key 归一成稳定的小写标识：字母 `j`、符号 `` ` ``、功能键 `f5` */
export function normalizeKey(key: string): string {
  if (key === ' ') return 'space'
  if (key.length === 1) return key.toLowerCase()
  return key.toLowerCase()
}

/**
 * 从键盘事件里取组合键。返回 null 表示「还不足以成为一个快捷键」：
 * 只有修饰键、没有 Ctrl。
 */
export function eventToBinding(e: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}): KeyBinding | null {
  const key = normalizeKey(e.key)
  if (!key) return null
  if (key === 'control' || key === 'shift' || key === 'alt' || key === 'meta') return null
  if (!(e.ctrlKey || e.metaKey)) return null
  return { key, ctrl: true, shift: e.shiftKey, alt: e.altKey }
}

/** 事件是否命中某个绑定（修饰键必须完全一致，不做「多按一个 Shift 也算」的放宽） */
export function matchesBinding(
  e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
  b: KeyBinding
): boolean {
  return (
    (e.ctrlKey || e.metaKey) === b.ctrl &&
    e.shiftKey === b.shift &&
    e.altKey === b.alt &&
    normalizeKey(e.key) === b.key
  )
}

/** 展示用：Ctrl+Shift+F；符号键原样，字母与功能键大写 */
export function formatKeys(b: KeyBinding): string {
  const parts: string[] = []
  if (b.ctrl) parts.push('Ctrl')
  if (b.alt) parts.push('Alt')
  if (b.shift) parts.push('Shift')
  parts.push(displayKey(b.key))
  return parts.join('+')
}

function displayKey(key: string): string {
  if (key === '`') return '`'
  if (key === 'space') return 'Space'
  if (/^f\d{1,2}$/.test(key)) return key.toUpperCase()
  if (key.length === 1) return key.toUpperCase()
  return key.charAt(0).toUpperCase() + key.slice(1)
}

/**
 * 合法性检查。返回人话错误，null = 可用。
 * 重点不是「技术能不能绑」，而是「绑了会不会把别的操作弄坏」。
 */
export function bindingError(b: KeyBinding): string | null {
  if (!b.ctrl) return '必须包含 Ctrl'
  if (b.key === 'escape' || b.key === 'enter' || b.key === 'tab') return '不能用 Esc / Enter / Tab'
  if (b.key === 'space') return 'Ctrl+空格通常被输入法占用，换一个'
  if (!b.shift && !b.alt && RESERVED_BARE.has(b.key)) {
    return '这个组合被系统编辑或内置操作占用，换一个'
  }
  return null
}

/** 与其它动作重复时返回那个动作（用于提示），不重复返回 null */
export function findConflict(
  bindings: Record<ShortcutId, KeyBinding>,
  next: KeyBinding,
  exceptId: ShortcutId
): ShortcutId | null {
  for (const def of SHORTCUTS) {
    if (def.id === exceptId) continue
    const b = bindings[def.id]
    if (b && b.key === next.key && b.ctrl === next.ctrl && b.shift === next.shift && b.alt === next.alt) {
      return def.id
    }
  }
  return null
}

export function labelOf(id: ShortcutId): string {
  return SHORTCUT_BY_ID[id].label
}

export function defaultBindings(): Record<ShortcutId, KeyBinding> {
  const out = {} as Record<ShortcutId, KeyBinding>
  for (const def of SHORTCUTS) out[def.id] = { ...def.default }
  return out
}

export function isDefaultBinding(id: ShortcutId, b: KeyBinding): boolean {
  const d = SHORTCUT_BY_ID[id].default
  return b.key === d.key && b.ctrl === d.ctrl && b.shift === d.shift && b.alt === d.alt
}

/** 读盘 / 迁移用：形状不对、非法、与另一条自定义重复的条目退回默认。
 *
 *  两段式而不是边读边比：先把所有自定义收集起来，只和**已接受的自定义**比重复。
 *  否则「先把左栏改成 Ctrl+Shift+B，再把助手改成 Ctrl+B」这组合法数据，
 *  读盘时按目录顺序先读到助手，会撞上左栏还没被替换的默认值而被误退回。 */
export function sanitizeBindings(input: unknown): Record<ShortcutId, KeyBinding> {
  const out = defaultBindings()
  if (!input || typeof input !== 'object') return out
  const raw = input as Record<string, unknown>
  const pending = new Map<ShortcutId, KeyBinding>()
  for (const def of SHORTCUTS) {
    const v = raw[def.id]
    if (!v || typeof v !== 'object') continue
    const b = v as Partial<KeyBinding>
    if (
      typeof b.key !== 'string' || !b.key ||
      typeof b.ctrl !== 'boolean' || typeof b.shift !== 'boolean' || typeof b.alt !== 'boolean' ||
      !b.ctrl
    ) continue
    const candidate: KeyBinding = { key: normalizeKey(b.key), ctrl: b.ctrl, shift: b.shift, alt: b.alt }
    if (bindingError(candidate) || isDefaultBinding(def.id, candidate)) continue
    pending.set(def.id, candidate)
  }
  const applied = new Map<ShortcutId, KeyBinding>()
  for (const def of SHORTCUTS) {
    const candidate = pending.get(def.id)
    if (!candidate) continue
    let clash = false
    for (const other of applied.values()) {
      if (other.key === candidate.key && other.ctrl === candidate.ctrl &&
          other.shift === candidate.shift && other.alt === candidate.alt) { clash = true; break }
    }
    if (clash) continue
    applied.set(def.id, candidate)
    out[def.id] = candidate
  }
  return out
}
