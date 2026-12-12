import { toast } from '../../ui/feedback'
import { useAgentStore } from '../../../stores/agent-store'
import type { GoalState } from '../../../stores/agent-store'
import type { Attachment } from './attachment'

/**
 * `/goal` 命令的解析与执行。
 *
 * 从输入框组件里搬出来的原因：这条命令有 6 个分支 + 3 条"不许动草稿"的约束，
 * 塞在 onKeyDown 的回调里既没法单测，也容易被下一次改动踩坏。
 * 现在这里是**纯解析**（`parseGoalInput`）+ **一次执行**（`runGoalCommand`），
 * 组件只负责"把草稿和附件递进来、按返回的 consumed 决定清不清"。
 *
 * 语义来自产品规格，三条最容易做错的：
 *   ① 控制词必须**全等**（`/goal pause after verification` 是目标，不是暂停）
 *   ② 裸 `edit` 无效
 *   ③ 被拒绝的命令、纯查询、子命令，**都不消费草稿和附件** —— 只有 create/edit 成功才清
 */

/** `/goal` + 可选参数；`[1]` 是后缀原文（可能为空） */
const GOAL_SYNTAX = /^\/goal(?:[ \t]+([\s\S]*))?$/

type GoalIntent =
  /** 不是 /goal，交回调用方继续走发送逻辑 */
  | { type: 'none' }
  /** 裸 /goal：只报状态 */
  | { type: 'report' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'clear' }
  /** 单独的 edit：只提示用法 */
  | { type: 'edit-usage' }
  | { type: 'edit'; text: string }
  /** 建新目标（或被拒的替换尝试，两者都走 create，由执行阶段判断） */
  | { type: 'create'; text: string }

export function parseGoalInput(raw: string): GoalIntent {
  const m = raw.trim().match(GOAL_SYNTAX)
  if (!m) return { type: 'none' }
  const rest = (m[1] ?? '').trim()
  if (!rest) return { type: 'report' }
  if (rest === 'pause') return { type: 'pause' }
  if (rest === 'resume') return { type: 'resume' }
  if (rest === 'clear') return { type: 'clear' }
  if (rest === 'edit') return { type: 'edit-usage' }
  if (rest.startsWith('edit ')) {
    const text = rest.slice(5).trim()
    return text ? { type: 'edit', text } : { type: 'edit-usage' }
  }
  return { type: 'create', text: rest }
}

/**
 * 目标状态的中文标签。加状态只改这一处，穷举由 TS 兜住。
 * 为测试导出：产品代码里只经 goalStatusLine 间接用到，导出是为了让测试直接钉这张表。
 */
export function goalPhaseLabel(goal: Pick<GoalState, 'status' | 'blockedReason'>): string {
  switch (goal.status) {
    case 'active': return '进行中'
    case 'paused': return '已暂停'
    case 'blocked': return `已阻塞（${goal.blockedReason?.code || '未知原因'}）`
    case 'completed': return '已完成'
  }
}

/** 裸 `/goal` 报状态时补的那句"你现在能做什么" */
function nextStepOf(goal: GoalState): string {
  switch (goal.status) {
    case 'active': return '会自动续轮；想停就发 /goal pause'
    case 'paused': return '发 /goal resume 继续'
    case 'blocked': return `发 /goal resume 继续（${goal.blockedReason?.message || '被策略挡住'}）`
    case 'completed': return '已完成（发新的 /goal 会用全新身份替换它）'
  }
}

interface GoalRunResult {
  /** 这条输入被 /goal 吃掉了，调用方不要再当消息发出去 */
  handled: boolean
  /** 草稿和附件是否已被这次命令消费（true 才清空） */
  consumed: boolean
}

/**
 * 执行解析结果。所有提示走 toast —— 会话记录是"模型说过什么"的账本，
 * 往里塞运维提示，下次翻历史会以为模型真说过。
 */
export function runGoalCommand(intent: GoalIntent, attachments: Attachment[] = []): GoalRunResult {
  if (intent.type === 'none') return { handled: false, consumed: false }

  const store = useAgentStore.getState()
  const activeConv = store.getActiveConversation()
  const current = activeConv?.goal
  const convId = activeConv?.id ?? ''

  switch (intent.type) {
    case 'report': {
      if (!current) {
        toast.info('用法：/goal <目标内容>　例：/goal 把第三章重写一遍')
        return { handled: true, consumed: false }
      }
      toast.info(
        `目标：${current.text}\n状态：${goalPhaseLabel(current)} 轮数：${current.roundsRun} / ${current.maxRounds}\n` +
        `下一步：${nextStepOf(current)}`,
      )
      return { handled: true, consumed: false }
    }

    case 'pause': {
      if (!current) {
        toast.info('当前没有目标')
        return { handled: true, consumed: false }
      }
      if (current.status !== 'active') {
        toast.info(`目标当前是「${goalPhaseLabel(current)}」，不需要暂停`)
        return { handled: true, consumed: false }
      }
      store.suspendGoal(convId)
      toast.success('目标已暂停（正在跑的那一轮也停下了）')
      return { handled: true, consumed: false }
    }

    case 'resume': {
      if (!current) {
        toast.info('当前没有目标')
        return { handled: true, consumed: false }
      }
      if (current.status === 'active') {
        toast.info('目标已经在进行中')
        return { handled: true, consumed: false }
      }
      if (current.status === 'completed') {
        toast.info('这个目标已完成；发一个新的 /goal 会替换它')
        return { handled: true, consumed: false }
      }
      store.reactivateGoal(convId)
      toast.success('目标已恢复（轮数接着数，仍受上限约束）')
      return { handled: true, consumed: false }
    }

    case 'clear': {
      if (!current) {
        toast.info('当前没有目标')
        return { handled: true, consumed: false }
      }
      store.dropGoal(convId)
      toast.success('目标已清除（会话记录保留）')
      return { handled: true, consumed: false }
    }

    case 'edit-usage': {
      toast.info('用法：/goal edit <新的目标内容>')
      return { handled: true, consumed: false }
    }

    case 'edit': {
      if (!current) {
        toast.info('当前没有目标可以编辑；直接发 /goal <目标内容> 建一个')
        return { handled: true, consumed: false }
      }
      store.reviseGoal(convId, intent.text)
      toast.success('目标内容已改（状态和轮数不变）')
      return { handled: true, consumed: true }
    }

    case 'create': {
      /* 不许静默替换没做完的目标：手滑多发一句就把跑了十几轮的目标废掉，
         而且原来连提示都没有。非完成态一律要求显式 edit 或先 clear。 */
      if (current && current.status !== 'completed') {
        toast.info(
          `当前目标还没结束（${goalPhaseLabel(current)}），不会直接替换它。\n` +
          `· 改内容：/goal edit <新的目标内容>\n` +
          `· 换目标：先 /goal clear，再发 /goal <新目标>`,
        )
        return { handled: true, consumed: false }
      }
      /* 目标的后续轮次不存附件，但**目标本身的首轮**照常把当前附件带出去：
         用户粘一张参考图再写 /goal，期待的就是模型第一轮能看到它。 */
      store.armGoal(convId, intent.text, attachments)
      return { handled: true, consumed: true }
    }
  }
}
