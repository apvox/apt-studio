/**
 * 从草稿文本推断 / 命令菜单与 @ 提及菜单的可见性和查询词。
 * 纯函数：不碰 React 状态，输入文本、输出菜单状态。
 */

interface InputMenuState {
  showSlash: boolean
  slashQuery: string
  showMention: boolean
  mentionQuery: string
}

/** 空菜单状态（两个菜单都关） */
const CLOSED: InputMenuState = {
  showSlash: false,
  slashQuery: '',
  showMention: false,
  mentionQuery: '',
}

/**
 * 识别当前正在敲哪种菜单：
 *   · 开头是 `/` → 命令菜单，查询词是 `/` 后到空格前的部分；
 *   · 否则取最后一个 `@` 之后的文本，不含空格才算在敲提及。
 * 两种菜单互斥：命中命令就关提及，命中提及就关命令。
 */
export function detectInputMenu(value: string): InputMenuState {
  if (value.startsWith('/')) {
    return {
      showSlash: true,
      slashQuery: value.slice(1).split(' ')[0] ?? '',
      showMention: false,
      mentionQuery: '',
    }
  }

  const at = value.lastIndexOf('@')
  const afterAt = at >= 0 ? value.slice(at + 1) : ''
  const typingMention = at >= 0 && !afterAt.includes(' ')
  if (!typingMention) return CLOSED

  return {
    showSlash: false,
    slashQuery: '',
    showMention: true,
    mentionQuery: afterAt,
  }
}
