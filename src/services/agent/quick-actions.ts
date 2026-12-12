/**
 * 常用动作的指令文案 —— `+` 菜单和 `/` 命令共用这一份，避免两处各写一句、改一处忘一处。
 * 只写“让助手做什么”，工具怎么挑由它按 AGENTS.md 决定。
 */
export const QUICK_PROMPTS = {
  check: '开工前检查：先读这本书的当前状态和本章细纲（novel_read_state、novel_plan），列出这章要发生什么、还缺哪些前提。不动正文。',
  next: '写下一章：按细纲和本书已有声线写完这一章并落盘（novel_write_chapter），先核本章事实。写完只回报字数、本章事件和结尾钩子。',
  audit: '体检本章：读本章定稿，按三类问题列具体位置和改法——① 断档/节奏塌 ② 模板腔与机械对白 ③ 重复解释。先只列问题，不动正文。',
} as const

export type QuickActionKey = keyof typeof QUICK_PROMPTS
