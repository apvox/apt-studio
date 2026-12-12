import type { GoalState } from './types'
import { needsAutoCompact } from '../../shared/model-utils'

/**
 * 目标（Goal）领域的纯规则。
 *
 * 提示词拼装、完成标记识别、一轮结束后的去向判定都在这里；
 * 是否调引擎压缩、是否发下一轮，由轮次收尾按判定结果执行。
 */

/** 自动续轮的提示词：只说继续推进、要求模型自判完成、标明当前轮次 */
export function goalContinuationPrompt(goal: GoalState, round: number): string {
  return `【继续推进目标】第 ${round} 轮

目标：${goal.text}

要求：
1. 只推进**这一步能做完**的部分，不要试图一次做完整个目标
2. 做完了就在回复最后**单独一行**输出 [GOAL_DONE]，不要输出别的
3. 还没做完就直接继续做，不用问我`
}

/** 从一段回复里判断模型有没有宣布目标完成 */
export function goalDoneMarkerSeen(text: string): boolean {
  return /\[GOAL_DONE\]/.test(text)
}

export type GoalOutcome =
  | { kind: 'idle' }
  | { kind: 'complete' }
  | { kind: 'blocked'; reason: { code: string; message: string } }
  | { kind: 'continue'; nextRound: number; needCompact: boolean }

/**
 * 一轮结束后目标该往哪走。
 *
 * 三条护栏：轮数硬上限先于续轮；上下文超阈值先压缩、本轮不续；
 * 目标不是 active 就一律不动（暂停是真暂停）。
 */
export function decideGoalAfterRound(
  goal: GoalState | undefined,
  acc: string,
  usedTokens: number,
  capacity: number | undefined,
): GoalOutcome {
  if (!goal || goal.status !== 'active') return { kind: 'idle' }

  if (goalDoneMarkerSeen(acc)) return { kind: 'complete' }

  if (goal.roundsRun >= goal.maxRounds) {
    return {
      kind: 'blocked',
      reason: {
        code: 'round-limit',
        message: `已达轮数上限 ${goal.maxRounds} 轮。这是防止无人值守一直烧的护栏 —— 要继续就发 /goal resume，轮数接着数。`,
      },
    }
  }

  return {
    kind: 'continue',
    nextRound: goal.roundsRun + 1,
    needCompact: needsAutoCompact(usedTokens, capacity),
  }
}
