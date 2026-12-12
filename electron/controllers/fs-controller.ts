import { app } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { FileNode } from '../../src/shared/ipc-channels'
import { factoryTemplateDir, projectRoot as repoRoot } from '../paths'
import { isInsideDir, WUQIAO_HOME } from '../utils/config-utils'
import { writeFileAtomic } from '../utils/atomic-write'
import type { HandlerTable } from '../ipc/route'

/** 当前打开的书；只用于路径白名单，不做业务判断 */
let projectRoot: string | null = null
export function setProjectRoot(root: string | null): void {
  projectRoot = root
}

const CONFIG_HOME = path.join(os.homedir(), '.config', 'wuqiao')

/** 提示词仓库真源的两个允许目录（开发态；打包态改读安装目录的出厂模板）。
 *  必须懒算：主进程的 APP_ROOT 在 main.ts 模块体里才设置，本模块的顶层常量
 *  会在它之前执行，拿到的会是错误的 cwd。 */
const promptRepoDirs = (): { prompts: string; wuqiao: string } => ({
  prompts: path.join(repoRoot(), 'prompts'),
  wuqiao: path.join(repoRoot(), 'resources-extra', 'config', 'wuqiao'),
})

/**
 * 提示词相对路径 → 仓库（或安装目录出厂模板）里的绝对路径。
 *
 * 约定：`prompts/…` 指向仓库根下的 `prompts/`；其余（`AGENTS.md`、`skills/…`）
 * 指向 `resources-extra/config/wuqiao/`。打包后整体换成 `wuqiao-default/`，
 * 目录结构一致，所以同一份相对路径两边都能算出来。
 * 路径形状不合法时返回 null，由调用方报错。
 */
function promptRepoPath(rel: string): string | null {
  if (typeof rel !== 'string' || !rel || rel.includes('..') || path.isAbsolute(rel)) return null
  const dirs = promptRepoDirs()
  const base = app.isPackaged ? factoryTemplateDir() : null
  if (rel === 'AGENTS.md' || !rel.startsWith('prompts/')) {
    return base ? path.join(base, rel) : path.join(dirs.wuqiao, rel)
  }
  return base ? path.join(base, rel) : path.join(dirs.prompts, rel.replace(/^prompts\//, ''))
}

/**
 * 用户在系统保存框里自己点选过的目录（本次运行有效）。
 *
 * 为什么要它：导出（Markdown / TXT / EPUB）和「保存到某处」的路径都来自
 * `dialog:select-folder`，用户点确定这个动作本身就是授权；但写盘走的是
 * `validateWritablePath()` 白名单，桌面/下载目录不在名单里 → 导出直接失败。
 * 把选过的目录记下来放行，比把整个 homedir 放开安全得多。
 */
const userApprovedDirs = new Set<string>()
export function rememberUserApprovedDir(dir: string): void {
  if (dir) userApprovedDirs.add(path.resolve(dir))
}
export function isUserApprovedPath(target: string): boolean {
  const resolved = path.resolve(target)
  for (const dir of userApprovedDirs) {
    if (isInsideDir(resolved, dir, { allowSelf: true })) return true
  }
  return false
}

/**
 * 渲染进程能碰的目录白名单。注意 .wuqiao 取的是 homedir 下的，不是 %APPDATA%。
 *
 * 这是渲染侧可写目录的唯一来源：导出等其它控制器只能引用这个函数，
 * 不许各自再复制一份白名单（历史上 export-controller 就分叉出第二份，
 * 两边放行范围不一致，程序自选路径时会出现一边放行一边拒绝）。
 *
 * 放行范围本身不改：需要新增目录要先评估风险，再回到这一处统一加。
 */
export function validateWritablePath(target: string): string | null {
  const resolved = path.resolve(target)
  if (isInsideDir(resolved, WUQIAO_HOME)) return null
  if (isInsideDir(resolved, CONFIG_HOME)) return null
  if (isInsideDir(resolved, os.tmpdir())) return null
  if (projectRoot && isInsideDir(resolved, projectRoot, { allowSelf: true })) return null
  if (isUserApprovedPath(resolved)) return null
  return `Access denied: ${target} is outside allowed directories`
}

const queueByPath = new Map<string, Promise<void>>()
const noop = () => {}

/** 同一个文件上的读写排成一条链，避免读到写了一半的内容 */
async function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = queueByPath.get(key) ?? Promise.resolve()
  const run = prev.then(() => task(), () => task())
  const tail = run.then(noop, noop)
  queueByPath.set(key, tail)
  try {
    return await run
  } finally {
    if (queueByPath.get(key) === tail) queueByPath.delete(key)
  }
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

async function listTree(dir: string, depth: number): Promise<FileNode[]> {
  if (depth > 10) return []
  let entries: fs.Dirent[]
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }

  const nodes: FileNode[] = []
  for (const entry of entries.sort((a, b) => {
    const aDir = a.isDirectory()
    const bDir = b.isDirectory()
    if (aDir !== bDir) return aDir ? -1 : 1
    return collator.compare(a.name, b.name)
  })) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      nodes.push({ name: entry.name, path: full, isDir: true, children: await listTree(full, depth + 1) })
      continue
    }
    // 写作统计要按修改时间归档，拿不到就当没有
    let mtimeMs: number | undefined
    try {
      mtimeMs = (await fsp.stat(full)).mtimeMs
    } catch {
      mtimeMs = undefined
    }
    nodes.push({ name: entry.name, path: full, isDir: false, mtimeMs })
  }
  return nodes
}

const ok = () => ({ success: true as const })
const fail = (error: unknown) => ({ success: false as const, error: error instanceof Error ? error.message : String(error) })

/**
 * 章节文件不使用只读锁；但用户书里可能残留只读位。原子写要先写临时文件再 rename
 * 覆盖，目标是只读时 Windows 会直接 EPERM，作者只会看到「保存失败」却找不到原因。
 * 写盘前把残留的只读位清掉（不存在就跳过），保证旧书也能正常改稿。
 */
export async function clearReadonlyTarget(filePath: string): Promise<void> {
  try {
    const info = await fsp.stat(filePath)
    if ((info.mode & 0o222) === 0) await fsp.chmod(filePath, 0o644)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export const fsRoutes: HandlerTable = {
  'fs:read-file': async ([filePath]) => {
    const denied = validateWritablePath(filePath)
    if (denied) return { success: false, content: '', error: denied }
    try {
      const content = await serialized(path.resolve(filePath), () => fsp.readFile(filePath, 'utf8'))
      return { success: true, content }
    } catch (error) {
      return { success: false, content: '', error: error instanceof Error ? error.message : String(error) }
    }
  },

  'fs:read-file-base64': async ([filePath]) => {
    const denied = validateWritablePath(filePath)
    if (denied) return { success: false, content: '', error: denied }
    try {
      const buffer = await serialized(path.resolve(filePath), () => fsp.readFile(filePath))
      return { success: true, content: buffer.toString('base64') }
    } catch (error) {
      return { success: false, content: '', error: error instanceof Error ? error.message : String(error) }
    }
  },

  'fs:write-file': async ([filePath, content]) => {
    const denied = validateWritablePath(filePath)
    if (denied) return fail(denied)
    try {
      // 自动保存的热路径：不做 fsync（理由见 utils/atomic-write.ts 的 durable 取舍注释）
      await serialized(path.resolve(filePath), async () => {
        await clearReadonlyTarget(filePath)
        await writeFileAtomic(filePath, content, { durable: false })
      })
      return ok()
    } catch (error) {
      return fail(error)
    }
  },

  /** 二进制落盘。utf-8 通道会把 0x80 以上的字节改坏，这类内容只能走 base64 */
  'fs:write-file-binary': async ([filePath, base64]) => {
    const denied = validateWritablePath(filePath)
    if (denied) return fail(denied)
    try {
      const buffer = Buffer.from(base64, 'base64')
      await serialized(path.resolve(filePath), async () => {
        await clearReadonlyTarget(filePath)
        await writeFileAtomic(filePath, buffer, { durable: true })
      })
      return { success: true, bytes: buffer.length }
    } catch (error) {
      return fail(error)
    }
  },

  'fs:list-dir': async ([dirPath]): Promise<FileNode[]> => {
    const denied = validateWritablePath(dirPath)
    /* 目录读不出来时必须抛出去：返回空数组会被上层当成「这个目录是空的」，
       导出会安静地导出一本空书。调用方本来都带 .catch 兜底。 */
    if (denied) throw new Error(denied)
    await fsp.readdir(dirPath)
    return listTree(dirPath, 0)
  },

  'fs:mkdir': async ([dirPath]) => {
    const denied = validateWritablePath(dirPath)
    if (denied) return fail(denied)
    try {
      await fsp.mkdir(dirPath, { recursive: true })
      return ok()
    } catch (error) {
      return fail(error)
    }
  },

  'fs:check-exists': async ([filePath]) => {
    if (validateWritablePath(filePath)) return false
    try {
      await fsp.access(filePath)
      return true
    } catch {
      return false
    }
  },

  /**
   * 把改过的提示词写回仓库真源。
   * 仓库根不在白名单里（否则渲染进程能改任意源码），所以只收相对路径，且限定两个目录。
   */
  'prompt:write-repo': async ([rel, content]) => {
    /* 打包后没有「仓库」：出厂模板在安装目录（resources/app/wuqiao-default），
       只读且随版本更新。用户改提示词的真源是 ~/.config/wuqiao（LIVE，已在上面写成功），
       再往安装目录写只会得到 EPERM，然后界面弹一句「仓库那份没写进去」——
       对最终用户来说"仓库"根本不存在，这是一句无意义的报错。 */
    if (app.isPackaged) return { success: true }
    const target = promptRepoPath(rel)
    if (!target) return { success: false, error: '路径不合法' }
    const dirs = promptRepoDirs()
    if (!isInsideDir(target, dirs.prompts) && !isInsideDir(target, dirs.wuqiao)) {
      return { success: false, error: '路径不在仓库的提示词目录里' }
    }
    try {
      await writeFileAtomic(target, content, { durable: true })
      return { success: true, path: target }
    } catch (error) {
      return fail(error)
    }
  },

  /**
   * 读仓库里那份提示词真源（「恢复默认」用）。
   *
   * 为什么不在渲染层读：仓库路径不在 `validateWritablePath` 白名单里。
   * 打包后没有仓库，读安装目录里的出厂模板（只读，随版本更新）。
   */
  'prompt:read-repo': async ([rel]) => {
    const target = promptRepoPath(rel)
    if (!target) return { success: false, content: '', error: '路径不合法' }
    try {
      return { success: true, content: await fsp.readFile(target, 'utf8') }
    } catch (error) {
      return { success: false, content: '', error: error instanceof Error ? error.message : String(error) }
    }
  },

  /**
   * 删除一个技能目录。三道闸：名字形状、resolved 后仍在 skills 根内、目录里有 SKILL.md。
   * Windows 上句柄占用会让 rm 失败，错误必须如实往上抛。
   */
  'skill:delete': async ([name]) => {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) {
      return { success: false, error: '技能名只能用小写英文、数字和连字符，2-31 个字符' }
    }
    const skillsRoot = path.join(CONFIG_HOME, 'skills')
    const target = path.join(skillsRoot, name)
    if (!isInsideDir(target, skillsRoot)) return { success: false, error: '路径不在技能目录里' }
    try {
      await fsp.access(path.join(target, 'SKILL.md'))
    } catch {
      return { success: false, error: '这不是技能目录（里面没有 SKILL.md）' }
    }
    try {
      await fsp.rm(target, { recursive: true, force: true })
      return ok()
    } catch (error) {
      return fail(error)
    }
  },
}
