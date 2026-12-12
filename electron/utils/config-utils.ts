/**
 * 主进程侧的路径与配置文件读写底座。
 *
 * 组织上分四层：
 *   1. 路径常量：用户目录、配置文件位置、书库候选目录，集中在一处给出；
 *   2. 路径安全判定：目录归属校验，realpath 消解联接后再比较；
 *   3. 目录准备：确保用户目录下的固定子目录存在；
 *   4. 文件读写：JSON 与文本的容错读取、原子写入。
 *
 * 书库根目录的解析（含自定义位置与目录归并）单独放在最后一节，
 * 因为它依赖配置文件读取，不属于纯路径常量。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { app } from 'electron'
import type { GlobalConfig } from '../../src/shared/ipc-channels'
import { writeFileAtomicSync } from './atomic-write'

// ─── 1. 路径常量 ───────────────────────────────────────────────────────────

/** 用户数据目录（配置、模型清单、最近项目、日志都挂在它下面） */
export const WUQIAO_HOME = path.join(os.homedir(), '.wuqiao')

export const GLOBAL_CONFIG_PATH = path.join(WUQIAO_HOME, 'config.json')
export const MODELS_CONFIG_PATH = path.join(WUQIAO_HOME, 'models.json')
export const RECENT_PROJECTS_PATH = path.join(WUQIAO_HOME, 'recent-projects.json')

// ─── 启动期目录归并 ─────────────────────────────────────────────────────────

// 本版只读 ~/.wuqiao；不做任何旧目录迁移，避免把旧产品数据带进新安装。

// ─── 2. 路径安全判定 ─────────────────────────────────────────────────────────

interface InsideOptions {
  /** 目标与目录为同一路径时是否放行；默认必须是目录的子级 */
  allowSelf?: boolean
  /** 传 false 时只做字符串层级比较，不解析联接 */
  followLinks?: boolean
}

/** 字符串层级比较：补上下属分隔符，避免同前缀兄弟目录被误判为子级 */
function startsWithDir(target: string, dir: string, allowSelf: boolean): boolean {
  if (allowSelf && target.toLowerCase() === dir.toLowerCase()) return true
  const withSep = dir.endsWith(path.sep) ? dir : dir + path.sep
  return target.toLowerCase().startsWith(withSep.toLowerCase())
}

/** realpath 包装：目标不存在时 realpathSync 抛 ENOENT，这里统一返回 null */
function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return null
  }
}

/** 末级尚不存在时沿父链上溯到最近一个存在的祖先，再做 realpath */
function realpathNearest(p: string): string | null {
  let cur = p
  for (let i = 0; i < 64; i++) {
    const real = safeRealpath(cur)
    if (real) return real
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
  return null
}

/**
 * 判断 target 是否落在 dir 之内。
 *
 * 安全边界分两道：
 *   1. 字符串比较补分隔符，挡住「小说」与「小说_backup」这类同前缀兄弟目录；
 *   2. 两道都 realpath 后再比，挡住目录联接（junction）把目录内路径指到盘外。
 *      解析不出来就拒绝放行——判断不了归属的路径不能进入删除 / 写入流程。
 */
export function isInsideDir(target: string, dir: string, opts?: InsideOptions): boolean {
  const t0 = path.resolve(target)
  const d0 = path.resolve(dir)
  if (!startsWithDir(t0, d0, opts?.allowSelf === true)) return false

  if (opts?.followLinks === false) return true

  const realT = realpathNearest(t0)
  const realD = safeRealpath(d0)
  if (realT && realD) return startsWithDir(realT, realD, opts?.allowSelf === true)
  return false
}

// ─── 3. 目录准备 ────────────────────────────────────────────────────────────

/** 单目录落盘：已存在直接返回，缺失才递归创建父级 */
function ensureDir(dir: string): void {
  if (fs.existsSync(dir)) return
  fs.mkdirSync(dir, { recursive: true })
}

/** 确保用户目录及固定子目录存在；子目录清单是主进程启动时就要写日志、读提示词的位置 */
export function ensureWuQiaoHome(): void {
  const dirs = [
    WUQIAO_HOME,
    path.join(WUQIAO_HOME, 'prompts'),
    path.join(WUQIAO_HOME, 'logs'),
  ]
  for (const dir of dirs) ensureDir(dir)
}

// ─── 4. 文件读写 ────────────────────────────────────────────────────────────

/** 解析已有 JSON 文件；文件缺失返回 undefined，读取/解析异常原样抛出交给上层兜底 */
function readExistingJson(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
}

/**
 * 读取 JSON。文件不存在、读文件或解析 JSON 抛错（损坏 / 被占用）都回退 fallback；
 * 解析失败只记警告，不把异常抛给调用方——配置类文件缺一份默认值即可继续。
 */
export function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    const parsed = readExistingJson(filePath)
    return parsed === undefined ? fallback : (parsed as T)
  } catch (error) {
    console.warn(`[WuQiao] 读取 ${filePath} 失败:`, error)
  }
  return fallback
}

/**
 * 原子写文本（同步）：内部走共享助手 `writeFileAtomicSync`——同目录 tmp + rename 覆盖，
 * 写中途被杀不会留下半截 JSON / 半截卷纲。
 *
 * 这里保留同步签名：调用方在启动迁移、书架回写等同步上下文里，拿不到 async 函数，
 * 不能为了复用异步助手把整条链路改成 await。
 */
export function writeTextFile(filePath: string, content: string): void {
  writeFileAtomicSync(filePath, content)
}

/** 写 JSON：固定两格缩进，走同一套同步原子落盘流程 */
export function writeJsonFile(filePath: string, data: unknown): void {
  writeTextFile(filePath, JSON.stringify(data, null, 2))
}

// ─── 5. 书库根目录解析 ───────────────────────────────────────────────────────

/** 平台文档目录：优先取 Electron 已知文件夹（跟随 OneDrive 重定向 / 盘符改动），取不到再退到字面量 */
function resolveDocumentsDir(): string {
  let docsDir = ''
  try {
    docsDir = app.getPath('documents') || ''
  } catch { /* app 未 ready / 非 Electron 环境 */ }
  if (!docsDir) {
    const home = process.env.USERPROFILE || process.env.HOME || os.homedir()
    docsDir = path.join(home, 'Documents')
  }
  return docsDir
}

/**
 * 书库根目录，全仓唯一来源：引擎工作目录、导入归属校验、书架列表都从这里取。
 *
 * 优先级：
 *   1. 用户在设置里指定过 booksRoot —— 原样尊重，不做搬迁；
 *   2. 默认 `<文档>/WuQiao/小说`；旧中文名 / 旧英文名目录只在新目录不存在时归并一次，
 *      归并失败就继续用旧目录，宁可名字旧也不把书弄丢。
 */
export function getBooksRoot(): string {
  const docsDir = resolveDocumentsDir()

  const cfg = readJsonFile<Partial<GlobalConfig>>(GLOBAL_CONFIG_PATH, {})
  const custom = (cfg.booksRoot || '').trim()
  if (custom) return custom

  const nextDir = path.join(docsDir, 'WuQiao', '小说')
  const legacyDirs = [path.join(docsDir, '无巧', '小说')]

  if (!fs.existsSync(nextDir)) {
    for (const prev of legacyDirs) {
      if (!fs.existsSync(prev)) continue
      try {
        fs.mkdirSync(path.dirname(nextDir), { recursive: true })
        fs.renameSync(prev, nextDir)
        console.log(`[WuQiao] 书库已迁到 ${nextDir}`)
        break
      } catch (e) {
        console.warn('[WuQiao] 书库目录搬迁失败，继续用旧目录:', e)
        return prev
      }
    }
  }

  return nextDir
}

// ─── 6. 默认配置 ────────────────────────────────────────────────────────────

/**
 * config.json 的缺省值。
 * 这份文件只收纳主进程直接读取的字段；外观、字号等偏好由渲染层自持，
 * 不在此重复存一份。
 */
/** 代理协议骨架：默认关闭，代理类型取 HTTP */
const PROXY_SKELETON = {
  enabled: false,
  type: 'http',
} as const

/** 代理连接缺省：本机常见 HTTP 代理端口，主机留空由设置页填写 */
const DEFAULT_PROXY: NonNullable<GlobalConfig['proxy']> = {
  ...PROXY_SKELETON,
  host: '',
  port: 7890,
}

export const DEFAULT_GLOBAL_CONFIG: GlobalConfig = {
  defaultModelId: null,
  booksRoot: null,
  proxy: DEFAULT_PROXY,
  /* 默认不自动清理：删章对写作者是可逆的救命稻草，磁盘占用却微不足道。
     要按天数清理必须由用户在回收站面板里明确选过一次。 */
  chapterTrashRetentionDays: 0,
}
