/**
 * 轮次导轨（TurnRail）定位用的纯函数：锚点 id 与"当前看的是第几轮"。
 *
 * 从 AgentConversation 抽出的原因：这段位置判断不碰 React 状态，
 * 只是把滚动容器 + 用户消息列表映射成一个轮次号，纯函数更好核对。
 */

/** 贴底判定阈值（px）：离底部小于这个距离就算"已经滚到底" */
const BOTTOM_NEAR_THRESHOLD = 60
/** 视口顶部对齐容差（px）：顶边在容差内仍算未进入视口 */
const ANCHOR_TOP_TOLERANCE = 4

/** 每条用户消息挂的锚点 id，导轨 scrollIntoView 与这里都用它 */
export function turnAnchorId(id: string): string {
  return `turn-anchor-${id}`
}

/**
 * 计算当前视口最靠上的轮次号（1 起）；空列表返回 undefined。
 *
 * 两个分支分开判，不能合成一个"找第一个进入视口的"：
 *   · 已经滚到底 → 当前就是最后一轮（贴底时"最靠上"会指到很旧的一轮）；
 *   · 还在中间 → 取顶边刚越过视口顶部的那条用户消息。
 */
export function computeActiveTurn(
  el: HTMLElement,
  userMsgIds: string[],
): number | undefined {
  if (userMsgIds.length === 0) return undefined

  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  if (distanceFromBottom < BOTTOM_NEAR_THRESHOLD) return userMsgIds.length

  const top = el.getBoundingClientRect().top
  let best: number | undefined
  for (let i = 0; i < userMsgIds.length; i++) {
    const node = document.getElementById(turnAnchorId(userMsgIds[i]))
    if (!node) continue
    // 第一个"顶边已经在视口顶部之下"的轮次；一个都没有就取最后一轮
    if (node.getBoundingClientRect().top >= top - ANCHOR_TOP_TOLERANCE) {
      best = i + 1
      break
    }
  }
  return best ?? userMsgIds.length
}
