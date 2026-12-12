/**
 * 整书导入：暂存目录 + 复制 + 原子 promote 的事务流程。
 *
 * 为什么不直接把 `cp` 复制到最终目录、失败再删：
 *   `books:list` 只按「目录 + 像一本书」上架，复制过程中书库根下已经有一个
 *   不完整目录，书架就会把半本书列出来；进程在复制中途被杀，半成品目录还会
 *   永久留在书库里。点目录（`.importing-*`）书架看不见，复制先落在暂存目录里，
 *   最后一步用同卷 `rename` 把书「出现」在最终位置——rename 是原子的，
 *   书架要么看不到这本书，要么看到完整的一本，不会看到中间态。
 *
 * 为什么不塞进 books-controller：
 *   控制器顶层 `import electron`，没法在 vitest 里单测；这里只依赖 node:fs 和
 *   config-utils 的路径判定，控制器侧做 IPC 校验与返回值包装。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isInsideDir } from './config-utils'

/** 暂存目录名前缀；点目录，`books:list` 只列非点目录，书架不可见 */
const STAGING_PREFIX = '.importing-'

/** 判断一个书库根下的条目名是不是本次崩溃可能留下的导入暂存目录 */
export function isImportStagingName(name: string): boolean {
  return name.startsWith(STAGING_PREFIX)
}

/**
 * 新目录落盘前的归属校验。
 *
 * 为什么不直接用 isInsideDir(child, booksRoot)：
 *   那个函数的 realpath 门要求子级真实存在；待创建的暂存目录 / 目标目录还不存在，
 *   realpath 只能上溯到书库根本身，会把「合法的新子级」误判成越界。
 *   这里改验父级归属（父级就是书库根，realpath 门照常走），再拒绝名字里的
 *   分隔符和 `..` 跳转——路径穿越能利用的只有名字本身。
 */
function assertInsideBooksRoot(booksRoot: string, childPath: string): void {
  const parent = path.dirname(childPath)
  if (!isInsideDir(parent, booksRoot, { allowSelf: true })) {
    throw new Error('路径越界，拒绝操作')
  }
  const base = path.basename(childPath)
  if (base === '..' || base === '.' || base.includes('\\') || base.includes('/')) {
    throw new Error('目录名不合法，拒绝操作')
  }
}

/**
 * 生成一个暂存目录路径（不创建）。
 *
 * 为什么带时间戳 + 随机串：两次导入撞名的概率压到最低；崩溃残留靠 sweep 收拾，
 * 不靠名字唯一来保证。
 */
export function importStagingDir(
  booksRoot: string,
  id?: string,
): { dir: string; name: string } {
  const stamp = Date.now().toString(36)
  const rand = id ?? randomUUID().slice(0, 8)
  const name = `${STAGING_PREFIX}${stamp}-${rand}`
  const dir = path.join(booksRoot, name)
  assertInsideBooksRoot(booksRoot, dir)
  return { dir, name }
}

export interface ImportBookDirOptions {
  /** 源书目录（上游已校验是目录、像一本书、不在书库根或其上级） */
  src: string
  /** 书库根目录 */
  booksRoot: string
  /** 落到书库后的目录名（= 源目录 basename，上游已判重） */
  name: string
  /** 控制器侧预先开好的暂存目录；不传则由本函数内部生成 */
  staging?: { dir: string; name: string }
  /** 复制完成、promote 之前的钩子：留给校验 / 清缓存，抛错会走回滚 */
  afterCopy?: (staging: string) => void | Promise<void>
}

export interface ImportBookDirResult {
  /** 最终书目录的绝对路径 */
  target: string
}

/**
 * 事务化导入一本书：建暂存 → 复制到暂存 → 可选 afterCopy → rename 到最终位置 →
 * 删空暂存目录。
 *
 * 回滚口径：
 *   任何一步失败，删掉整个暂存目录后把原始错误抛出去。最终目录 `target` 此时
 *   要么不存在，要么 rename 已经完成（rename 是最后一步且同卷原子，不会留下
 *   半截 target）；所以回滚只清暂存，绝不动 target。
 */
export async function importBookDir(
  opts: ImportBookDirOptions,
): Promise<ImportBookDirResult> {
  const { src, booksRoot, name, afterCopy } = opts
  const target = path.join(booksRoot, name)
  assertInsideBooksRoot(booksRoot, target)
  const staging = opts.staging ?? importStagingDir(booksRoot)
  assertInsideBooksRoot(booksRoot, staging.dir)
  const stagingChild = path.join(staging.dir, name)

  try {
    await fsp.mkdir(staging.dir, { recursive: true })
    /* 异步复制：整本书动辄几十上百 MB，同步 cpSync 会卡住主进程（界面冻结、
       期间所有 IPC 排队）。复制全程发生在书架不可见的点目录里。 */
    await fsp.cp(src, stagingChild, { recursive: true, errorOnExist: true, force: false })
    if (afterCopy) await afterCopy(staging.dir)
    // promote：同卷 rename 原子，书在这一刻才「出现」在书库根
    await fsp.rename(stagingChild, target)
    /* 空壳暂存目录删不掉不算导入失败：书已经原子地落在最终位置，
       这里报错只会让用户以为没导进去、再导一次撞「同名已存在」。 */
    await fsp.rmdir(staging.dir).catch(() => undefined)
    return { target }
  } catch (e: unknown) {
    // 回滚只清暂存；target 不在这里删（rename 完成后再失败属于另一类事故，
    // 由上层文档说明，不能把已经 promote 的书当半成品删掉）
    await fsp.rm(staging.dir, { recursive: true, force: true }).catch(() => undefined)
    throw e
  }
}

/**
 * 收拾上次崩溃留下的陈旧暂存目录。
 *
 * 为什么不挂到 `books:list`：书架首屏要快，每次列书都扫一遍点目录是纯负担；
 * 只在新一次导入开始前清一次就够。也不单独开 IPC 通道——这是导入流程的内部维护动作。
 *
 * 安全边界：只删 `.importing-*` 名字的目录；`active` 集合里本次运行正在导入的
 * 暂存目录跳过；普通书目录、`.wuqiao-trash` 等其它点目录一律不碰。
 */
export async function sweepStaleImportStaging(
  booksRoot: string,
  active?: Set<string>,
): Promise<number> {
  let entries: fs.Dirent[]
  try {
    entries = await fsp.readdir(booksRoot, { withFileTypes: true })
  } catch {
    // 书库还没建是常态，没有可收拾的残留
    return 0
  }

  let cleaned = 0
  for (const entry of entries) {
    if (!entry.isDirectory() || !isImportStagingName(entry.name)) continue
    if (active?.has(entry.name)) continue
    const stale = path.join(booksRoot, entry.name)
    if (!isInsideDir(stale, booksRoot)) continue
    try {
      await fsp.rm(stale, { recursive: true, force: true })
      cleaned++
    } catch {
      // 单个残留删不掉不影响其它暂存目录，也不阻断本次导入
    }
  }
  return cleaned
}
