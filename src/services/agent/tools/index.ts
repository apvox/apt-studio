/**
 * 内置工具注册入口。
 *
 * 当前没有内置工具：模型侧能力来自引擎自带的写章/检索工具与 Skill，
 * 旧的那套 ReAct 工具集已整体下线。这个函数保留为空实现，是因为
 * 启动流程需要一个"注册内置能力"的固定步骤——将来真有内置工具时，
 * 加在这里即可，调用方不必改。
 */
import { toolRegistry } from '../tool-registry'

export function registerBuiltinTools(): void {
  toolRegistry.registerAll([])
}

