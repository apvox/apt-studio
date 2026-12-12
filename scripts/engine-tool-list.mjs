/**
 * 原生引擎工具名单：构建与测试共用同一份定义。
 */
import { readdirSync } from 'node:fs'

/** 不进入原生引擎的工具。novel_name 尚未验证；web 类能力由运行时提供。 */
export const TOOL_SKIP = new Set(['novel_name'])

/** 需要进 engine-tools 的工具名单：tools/ 下所有 .ts，去掉 TOOL_SKIP。 */
export function listEngineTools(toolsDir) {
  return readdirSync(toolsDir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => f.replace(/\.ts$/, ''))
    .filter((n) => !TOOL_SKIP.has(n))
}
