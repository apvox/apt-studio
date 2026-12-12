/**
 * 待答卡（提问 / 权限）的归属判断。
 *
 * 引擎的 question/permission 事件是「某一轮」的，必须只显示在**它所属的那个会话**上。
 * 它们曾经是全局单例、切会话不清：于是 A 会话的提问卡会挂在 B 会话界面上，
 * 在 B 里作答把答案回给了 A 的引擎轮次审计 P1-1 ②）。
 *
 * 为什么用引擎会话 id 比对而不是本地会话 id：卡片上的 sessionID 来自引擎事件，
 * 与 `conv.wuqiaoSessionId` 同源；本地会话 id 是渲染层自己的账本号，两边对不上。
 *
 * 为什么活跃会话没有引擎 id 时返回 false：能发出提问的轮次一定已经有引擎会话，
 * 拿不到 id 只可能是卡片成了孤儿（会话被删、引擎重启换了 id）。
 * 这种卡片显示出来也点不动（回执会 404），不如不显示。
 */
export function pendingMatchesSession(
  pendingSessionID: string | undefined,
  activeSessionID: string | null | undefined,
): boolean {
  return !!pendingSessionID && pendingSessionID === activeSessionID
}
