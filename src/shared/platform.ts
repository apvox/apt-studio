/**
 * 平台判断：只用来决定「快捷键提示写什么」，不参与任何行为分支。
 *
 * 以前页签菜单写死 `⌘W`——在 Windows 上既按不出来，也认不出。提示跟着平台走：
 * mac 用 ⌘，Windows / Linux 用 Ctrl+。
 */
export const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

/** 修饰键提示串：mac `⌘`，其他 `Ctrl+` */
export const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl+'

/** 拼一条快捷键提示：`W` → `⌘W` / `Ctrl+W` */
export function shortcutLabel(key: string): string {
  return `${MOD_LABEL}${key}`
}
