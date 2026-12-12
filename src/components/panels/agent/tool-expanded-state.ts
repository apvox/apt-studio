/**
 * 过程总组 / 单步展开态的模块级账本。
 *
 * 为什么不能留在组件里：`AgentMessage` 在流式重渲染、历史/实时切换时都会重建子树，
 * 组件 state 会丢。用户点开一个步骤看详情，父组件一刷新又缩回去，等于白点。
 *
 * 两种 key 空间：
 *   · 单步 / 思考段：`<step id>` 与 `think:<key>`
 *   · 一轮过程总组：`group:<message id>`
 *
 * 外层总组收起时，由 `ProcessGroup` 调 forgetExpanded() 清掉内层展开态，
 * 再把"什么时候该忘"变成一个显式动作，而不是靠组件卸载自然丢失。
 */
const expandedByCall = new Map<string, boolean>()

/** 读展开态（没有就 false） */
export function getExpanded(id: string): boolean {
  return expandedByCall.get(id) === true
}

/** 写展开态 */
export function setExpandedInMap(id: string, v: boolean): void {
  if (v) expandedByCall.set(id, true)
  else expandedByCall.delete(id)   // 收起 = 不占位（Map 不会无限长）
}

/**
 * 忘掉这些步骤的展开态 —— 由 ProcessGroup 在总组收起时调用。
 * 对应"外层收起时内层也收"的既有语义。
 */
export function forgetExpanded(ids: Array<string | undefined>): void {
  for (const id of ids) if (id) expandedByCall.delete(id)
}

/* ─────────────────────────────────────────────────────────────
 * 过程总组（ProcessGroup）展开态，同一套模块级账本的第二条 key 空间。
 *
 * key 用 `group:<消息 id>`：一轮 assistant 回复对应一个总组，
 * 消息 id 在整轮内稳定，不随中间步骤增删漂移。
 * ───────────────────────────────────────────────────────────── */
const groupExpanded = new Map<string, boolean>()

const groupKey = (firstId: string): string => `group:${firstId}`

/**
 * 读总组展开态。
 *
 * 三态：`undefined` = 用户从没点过这组总头；true / false = 用户点过。
 * 缺省收起（运行中也收起，只露一行），由 ProcessGroup 决定；
 * 用户手动展开后必须原样尊重，否则下次重渲染又被默认值顶回来。
 * 条目数上界是一轮一组，不会长。
 */
export function getGroupExpanded(firstId: string): boolean | undefined {
  return groupExpanded.get(groupKey(firstId))
}

/** 写总组展开态（true/false 都落账：用户意图要保留） */
export function setGroupExpanded(firstId: string, v: boolean): void {
  groupExpanded.set(groupKey(firstId), v)
}

/* ─────────────────────────────────────────────────────────────
 * 详情「看全文」态，第三条 key 空间（`full:<id>`）。
 *
 * 一步的详情默认只显示 8 行；点「还有 N 行」后摊开整段。这个选择也要跨重挂载保留，
 * 否则刚点开全文、父组件一重渲染又缩回去，等于白点。
 * ───────────────────────────────────────────────────────────── */
const fullDetail = new Map<string, boolean>()

/** 读「看全文」态（没点过就是 false → 走 8 行预览） */
export function getFullExpanded(id: string): boolean {
  return fullDetail.get(`full:${id}`) === true
}

/** 写「看全文」态；收回预览 = 不占位 */
export function setFullExpanded(id: string, v: boolean): void {
  if (v) fullDetail.set(`full:${id}`, true)
  else fullDetail.delete(`full:${id}`)
}
