/**
 * 主进程自带的文件日志。
 *
 * 日志必须由应用自己写，不能依赖"启动脚本把控制台输出重定向到文件"：
 * 那种做法一旦外部的窗口/管道被关掉，日志立刻停摆，而 Electron 进程还在跑——
 * 之后所有报错都进不了文件，恰好在最需要日志的时候什么都没有。
 *
 * 三条取舍：
 *   · 写 userData 目录：开发与打包形态都存在且可写，也不会污染要发给别人的源码目录；
 *   · 同步追加（appendFileSync）：崩溃前最后几条必须落盘，异步写会被强杀吃掉，
 *     而最后几条恰恰是最有用的；
 *   · 自身错误全部吞掉：日志机制绝不能反过来把应用弄崩。
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'

/** 单份日志上限。超了就留一代 .1，够看最近几次启动 */
const MAX_BYTES = 4 * 1024 * 1024
/** 每写这么多条检查一次体积，避免每条日志都 stat 一次 */
const CHECK_EVERY = 200

type Level = 'log' | 'warn' | 'error'

function formatArgs(args: unknown[]): string {
  return args
    .map((value) => {
      if (typeof value === 'string') return value
      if (value instanceof Error) return value.stack || value.message || String(value)
      try {
        return JSON.stringify(value)
      } catch {
        return String(value)
      }
    })
    .join(' ')
}

/** 日志里出现密钥是最不该留的东西：用户如果把 log 贴出来求助，key 就一起泄了。
 *  只抹掉「像密钥」的值，正文维护不动。 */
const SECRET_RULES: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-***'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1***'],
  [/(["']?(?:api[_-]?key|apikey|authorization|access[_-]?token|password|secret)["']?\s*[:=]\s*["']?)([^"'\s,}]{6,})/gi, '$1***'],
]

function redact(line: string): string {
  return SECRET_RULES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), line)
}

/** 接管 console.log/warn/error：既原样输出，也追加进文件。返回日志路径 */
export function installFileLogger(logPath: string): string {
  let bytes = 0
  let writes = 0

  const openBanner = `\n==================== 启动于 ${new Date().toLocaleString()} ====================\n`
  try {
    mkdirSync(path.dirname(logPath), { recursive: true })
    bytes = statSync(logPath).size
  } catch {
    bytes = 0
  }
  try {
    appendFileSync(logPath, openBanner, 'utf-8')
  } catch {
    // 连抬头都写不进去就整个放弃：没有日志也比让应用起不来强
    return logPath
  }

  const rotate = (): void => {
    if (bytes < MAX_BYTES) return
    try {
      rmSync(`${logPath}.1`, { force: true })
      renameSync(logPath, `${logPath}.1`)
      bytes = 0
    } catch {
      // 转不动就继续追加，别让日志把应用弄崩
    }
  }

  const append = (line: string): void => {
    const safeLine = redact(line)
    try {
      appendFileSync(logPath, safeLine, 'utf-8')
      bytes += Buffer.byteLength(safeLine)
      writes += 1
      if (writes % CHECK_EVERY === 0) rotate()
    } catch {
      // 写不进去就算了
    }
  }

  const originals: Record<Level, (...args: unknown[]) => void> = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  }

  const wrap = (level: Level) => {
    console[level] = ((...args: unknown[]) => {
      originals[level](...args)
      append(`[${level}] ${formatArgs(args)}\n`)
    }) as typeof console.log
  }

  wrap('log')
  wrap('warn')
  wrap('error')

  originals.log(`[WuQiao] 应用日志: ${logPath}`)
  return logPath
}
