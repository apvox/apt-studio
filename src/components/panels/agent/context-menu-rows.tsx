/**
 * 加号上下文菜单的行定义（数据驱动）。
 *
 * 从 AgentInputBox 抽出：菜单有 8 行，每行的图标/文案/禁用条件/动作
 * 都在这里收口；组件只负责按 leadingOnly 过滤和键盘导航。
 *
 * 项数会随"光标是否在开头"过滤变化，所以键盘导航的取模必须用 visible 的长度，
 * 不能写死常量 —— 写死的话过滤一次，高亮就落到看不见的项上。
 */
import type { ReactNode } from 'react'
import {
  ClipboardCheck, PenLine, Stethoscope, BookOpen, TrendingUp,
  Paperclip, Minimize2, Download,
} from 'lucide-react'
import { QUICK_PROMPTS } from '../../../services/agent/quick-actions'

/** 书源选择器的两类来源 */
export type SrcKind = 'book' | 'rank'

interface MenuRow {
  key: string
  section: 'add' | 'cmd'
  label: string
  desc?: string
  icon: ReactNode
  /** 带说明的项只在"光标在开头"时出现 —— 项数会变，所以索引必须算出来 */
  leadingOnly: boolean
  /** 现在做不了（例如会话没连上）：行显示为不可点，并把原因写在 hint 里 */
  disabled?: boolean
  hint?: string
  run: () => void
}

/** 菜单行动作需要的外部能力，由输入框组件注入 */
interface ContextMenuDeps {
  /** 把提示词填进草稿并回到编辑器 */
  fillDraft: (text: string) => void
  pickFiles: () => void
  compactSession: () => void
  exportCurrent: () => void
  openSourcePicker: (kind: SrcKind) => void
  compacting: boolean
  hasSession: boolean
  hasSessionId: boolean
}

export function buildContextMenuRows(deps: ContextMenuDeps): MenuRow[] {
  const { fillDraft, pickFiles, compactSession, exportCurrent, openSourcePicker, compacting, hasSession, hasSessionId } = deps
  return [
    { key: 'check', section: 'cmd', label: '开工检查', desc: '读状态与细纲', icon: <ClipboardCheck size={14} />, leadingOnly: true,
      run: () => fillDraft(QUICK_PROMPTS.check) },
    { key: 'next', section: 'cmd', label: '写下一章', desc: '按细纲落盘', icon: <PenLine size={14} />, leadingOnly: true,
      run: () => fillDraft(QUICK_PROMPTS.next) },
    { key: 'audit', section: 'cmd', label: '体检本章', desc: '断档/腔调/重复', icon: <Stethoscope size={14} />, leadingOnly: true,
      run: () => fillDraft(QUICK_PROMPTS.audit) },
    { key: 'deconstruct', section: 'cmd', label: '拆书', desc: '从书源库选一本', icon: <BookOpen size={14} />, leadingOnly: true,
      run: () => openSourcePicker('book') },
    { key: 'scanrank', section: 'cmd', label: '扫榜', desc: '从书源库选榜单', icon: <TrendingUp size={14} />, leadingOnly: true,
      run: () => openSourcePicker('rank') },
    { key: 'file', section: 'add', label: '文件', icon: <Paperclip size={14} />, leadingOnly: false,
      run: () => void pickFiles() },
    { key: 'compact', section: 'cmd', label: '压缩', desc: '压缩对话', icon: <Minimize2 size={14} />, leadingOnly: false,
      /* 会话没连上时按钮点不出结果，把原因写在行里（而不是点了再弹一条） */
      disabled: compacting || !hasSessionId,
      hint: compacting ? '压缩中…' : '会话未连接',
      run: compactSession },
    { key: 'export', section: 'cmd', label: '下载日志', desc: '导出 ZIP', icon: <Download size={14} />, leadingOnly: false,
      disabled: !hasSession,
      hint: '没有会话',
      run: exportCurrent },
  ]
}
