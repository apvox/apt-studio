/**
 * 编辑器面（章节 / 资料文档 / CodeMirror 壳 / 气泡）与容器 EditorArea 之间的契约。
 *
 * 这里只放类型，运行时零字节、可被擦除：面组件不直接 import store，
 * 需要读的事实由容器下传，需要写的状态走回调回到容器，再由容器落 store。
 */

/** 选中气泡的三个动作：容器分别接到 llm / layout / agent 三个 store */
export interface BubbleActions {
  /**
   * 流式生成。system + user 消息仍由气泡组件组装，这里只提供裸的 complete；
   * 进度回调回灌气泡预览，失败回调把预览换成「生成失败」。
   */
  complete(
    messages: { role: 'system' | 'user'; content: string }[],
    handlers: { onChunk: (chunk: string) => void; onError: () => void },
  ): Promise<void>
  /** 右栏没开就开，并切到 agent 视图 */
  revealAgentPanel(): void
  /** 把引用文本（含需求）送进助手对话 */
  submitToAgent(text: string): Promise<void>
}

/** 编辑器面统一外壳：状态订阅与 store 写点全部收在容器层 */
export interface EditorSurface {
  /** 专注模式：正文铺满、去掉 680px 限宽 */
  focusMode: boolean
  /** 打字：同步 tab 内容 + 标脏 */
  onEdit(tabId: string, text: string): void
  /** 非用户来源（重新读盘 / AI 回填）：只换内容，不动 dirty */
  onSyncContent(tabId: string, text: string): void
  /** 写盘成功：清 dirty */
  onWritten(tabId: string): void
  /** 保存态 → editor-status。error 不是"还没存"，是"存不进去"，必须分开显示 */
  onSavedChange(state: 'saved' | 'editing' | 'error'): void
  /** 换文件 / 换章：光标复位到 0,0 */
  onResetCaret(): void
  /** 字数 → editor-status */
  onWordsChange(words: number): void
  /** 光标 → editor-status */
  onCaretChange(line: number, column: number): void
  /** 选中气泡的三个动作 */
  bubble: BubbleActions
}
