/**
 * 对话阶段机。
 *
 * 一轮对话从被接收到收尾，经过一组显式阶段；合法转移写在一张表里，
 * 其余转移由守卫拒绝。"能不能再发一条""界面是不是生成中"都从当前阶段推导，
 * 不再由几个布尔位和闭包标记互相拼凑。
 *
 * 阶段语义：
 *   idle       —— 没有在飞的轮次，可以接新提交
 *   preparing  —— 提交已受理，正在起 serve / 建会话 / 解析模型，尚无首个增量
 *   streaming  —— 事件流增量正在写进消息
 *   settling   —— POST 已返回，正在拿完整 parts 做收尾对齐
 *   failed     —— 上一轮以错误结束；重试或新提交先经过这里回到 preparing
 */

export type AgentStage = 'idle' | 'preparing' | 'streaming' | 'settling' | 'failed'

/** 阶段之间允许的转移；表外转移一律拒绝 */
const TRANSITIONS: Record<AgentStage, ReadonlySet<AgentStage>> = {
  idle: new Set<AgentStage>(['preparing']),
  preparing: new Set<AgentStage>(['streaming', 'settling', 'idle', 'failed']),
  streaming: new Set<AgentStage>(['settling', 'idle', 'failed']),
  settling: new Set<AgentStage>(['idle', 'failed']),
  failed: new Set<AgentStage>(['idle', 'preparing']),
}

export type StageTransition =
  | { ok: true; stage: AgentStage }
  | { ok: false; reason: string }

export function canTransition(from: AgentStage, to: AgentStage): boolean {
  return TRANSITIONS[from]?.has(to) ?? false
}

/** 尝试转移；非法转移返回失败原因，不改阶段 */
export function transition(from: AgentStage, to: AgentStage): StageTransition {
  if (!canTransition(from, to)) {
    return { ok: false, reason: `阶段 ${from} 不能转移到 ${to}` }
  }
  return { ok: true, stage: to }
}

/** 占据一轮的阶段：UI 的"生成中"读它，不另存一份布尔 */
export function stageIsBusy(stage: AgentStage): boolean {
  return stage === 'preparing' || stage === 'streaming' || stage === 'settling'
}
