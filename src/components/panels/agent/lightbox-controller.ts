/**
 * lightbox 控制器 —— 让**任何地方**都能打开"同一个灯箱"
 *
 * 为什么要有这个：草稿附件、消息图片、工具卡片图库点开的必须是**同一个**
 * 文档级灯箱，不是各写一个。
 *
 * 而这三处的组件**在很深的层里**（消息在列表里、附件栏在输入框里），
 * 一路把 `onPreview` 透传下去会穿五六层 props，
 * 而且每加一处用灯箱的地方就要再穿一遍。
 *
 * → 用一个**模块级控制器**：调用方 `openLightbox(src, name)`，
 *   灯箱组件在**一个固定位置**挂载一次并 `bindLightbox`。
 *   （这个模式和 `message-feedback` 那次的订阅同一个思路 —— 但那次的教训是
 *     "没后端就别做"；**这次是纯前端交互，不依赖任何后端**，所以成立。）
 *
 * **只允许一个订阅者**。灯箱是单例 UI，绑两个就会出现两个灯箱叠在一起。
 *   新绑定**顶掉**旧的（而不是并存），并返回解绑函数。
 */
export interface LightboxTarget {
  src: string
  /** 仅用于可访问名称/alt（图片名只用于展示） */
  name?: string
}

let listener: ((t: LightboxTarget) => void) | null = null

/** 绑定灯箱（只有一个位置该调这个，通常在会话视图的顶层） */
export function bindLightbox(fn: (t: LightboxTarget) => void): () => void {
  listener = fn
  return () => { if (listener === fn) listener = null }
}

/**
 * 打开灯箱。
 * 没有绑定者时**静默不动** —— 不抛错。原因：消息列表可能在没有灯箱的视图里
 *   被渲染（比如导出/预览）。点一下没反应比崩掉好。
 */
export function openLightbox(src: string, name?: string): void {
  if (!src) return
  listener?.({ src, name })
}
