/**
 * 渲染层内部的事件：几个模块需要"广播一件事，别的模块自己反应"，
 * 而它们之间没有直接的调用关系（甚至互相不该 import，否则形成环）。
 *
 * 这个模块只提供机制，不持有业务：
 *   · `createEventHub<载荷表>()` 造一个带类型的集线器，事件名和载荷都从表里推；
 *   · `appEvents` 是应用级的那个实例，事件表现只有一件事真实在传（见 `AppEventMap`）。
 *
 * 为什么不用 EventTarget / CustomEvent：那套每次派发都要构造 DOM 事件对象，
 * 纯逻辑测试跑起来还得垫一层 window，成本和收益不成比例。
 * 这里的实现是 Map<事件名, 订阅集合>：派发同步遍历，订阅退订 O(1)，零 DOM 依赖。
 *
 * 两条派发语义（有测试守着）：
 *   · 派发时先复制订阅集合——回调里退订不会让本轮少喊其他订阅者；
 *   · 单个回调抛错只记日志，不打断其余订阅者。集线器不该被一个监听者搞瘫。
 */

export interface AppEventMap {
  /** 选中正文 → 引用到输入框 */
  'AGENT_QUOTE': { text: string }
  /** 点自己的消息 → 原样填回输入框，改完重发（发送时截断这条及之后） */
  'AGENT_EDIT_MESSAGE': { id: string; text: string }
  /** 当前项目换过了。订阅方按"项目已变"清掉自己的缓存，不要轮询 project-store */
  'PROJECT_CHANGED': { projectPath: string }
}

export type AppEventName = keyof AppEventMap

export interface EventHub<PayloadMap> {
  publish<Name extends keyof PayloadMap>(name: Name, payload: PayloadMap[Name]): void
  subscribe<Name extends keyof PayloadMap>(name: Name, receive: (payload: PayloadMap[Name]) => void): () => void
  /** 当前有几个订阅者。给测试和排查用，业务代码不要据此分支 */
  subscriberCount<Name extends keyof PayloadMap>(name: Name): number
}

/** 监听器在内部统一按 unknown 收口，出口处才按事件名归一类型 */
type RawListener = (payload: unknown) => void

export function createEventHub<PayloadMap extends object>(label: string): EventHub<PayloadMap> {
  const listeners = new Map<keyof PayloadMap, Set<RawListener>>()

  return {
    publish(name, payload) {
      const group = listeners.get(name)
      if (!group?.size) return
      for (const receive of Array.from(group)) {
        try {
          receive(payload)
        } catch (error) {
          console.error(`[${label}] ${String(name)} 的订阅者抛错`, error)
        }
      }
    },

    subscribe(name, receive) {
      let group = listeners.get(name)
      if (!group) {
        group = new Set()
        listeners.set(name, group)
      }
      const raw = receive as RawListener
      group.add(raw)
      return () => {
        const current = listeners.get(name)
        if (!current) return
        current.delete(raw)
        if (!current.size) listeners.delete(name)
      }
    },

    subscriberCount(name) {
      return listeners.get(name)?.size ?? 0
    },
  }
}

export const appEvents = createEventHub<AppEventMap>('appEvents')

