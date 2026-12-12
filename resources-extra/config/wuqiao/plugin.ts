import { z } from 'zod'

/**
 * 写作工具定义的最小运行时。
 *
 * 工具作者写 `tool({ args: { ... } })` 时，args 既可能是 zod 字段表，
 * 也可能是直接写好的 JSON Schema；这里统一归一成引擎能读的 `args`。
 */
const toolFn = (def: any) => {
  const args = def?.args
  const values = args && typeof args === 'object' ? Object.values(args) : []
  const isZodFieldTable = values.length > 0 && values.every((v: any) => v && typeof v.safeParse === 'function')
  return { ...def, args: isZodFieldTable ? z.object(args) : args }
}

export const tool = Object.assign(toolFn, { schema: z })
export { z }
