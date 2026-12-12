/**
 * 整书删除：把目标目录搬进回收站的纯逻辑（重试退避 + 逐项兜底 + 失败项收集）。
 *
 * 为什么抽成纯函数：
 *   books-controller 顶层 `import electron`，没法在 vitest 里直接单测。
 *   「重试节奏、整目录 rename 失败后逐项搬、哪些子项卡住」这些规则要能离线跑，
 *   控制器侧只接真实 fs / 真实 sleep，不在这里搭 Electron 环境。
 *
 * 回收站语义（沿用 books-controller 现有口径）：
 *   「删除」= 目录 rename 进 `<书库>/.wuqiao-trash/<时间戳>-<书名>`，不是真删。
 *   整目录 rename 是同卷原子操作；只有整目录搬不动时才退到逐项搬。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 注入测试用的目录条目；真 fs 下 Node 的 Dirent 天然满足这个形状 */
export interface TrashDirent {
  name: string
  isDirectory(): boolean
}

/** 被注入的文件系统接口；只覆盖这条流程真正用到的几个同步调用 */
export interface TrashFsImpl {
  renameSync(from: string, to: string): void
  mkdirSync(dir: string, opts?: { recursive?: boolean }): void
  rmdirSync(dir: string): void
  readdirSync(dir: string, opts: { withFileTypes: true }): TrashDirent[]
  chmodSync(p: string, mode: number): void
}

export type TrashMoveMode = 'rename' | 'per-item' | 'failed'

export interface MoveDirToTrashOptions {
  /** 要搬走的书目录（必须已在上游校验过属于书库） */
  target: string
  /** 回收站里的最终目录，形如 `.wuqiao-trash/12-19-00-空的` */
  trashTarget: string
  fsImpl?: TrashFsImpl
  sleep?: (ms: number) => Promise<void>
  /**
   * 每次重试前的退避毫秒数；数组长度 = 除首次尝试外的重试次数。
   * 默认 300 / 600 / 1200 / 2400 / 4000，含首次共 6 次，总等待约 8.5s。
   */
  retryDelays?: number[]
}

export interface MoveDirToTrashResult {
  ok: boolean
  /** rename：整目录一次搬走；per-item：整目录失败后逐项搬空；failed：仍有子项卡住 */
  mode: TrashMoveMode
  /** 没搬出去的子项名（只在 per-item 阶段收集） */
  failedItems: string[]
  lastError: string
}

/** 默认退避表：先短后长，给占用句柄（watcher / KB 连接 / 杀软扫描）留出释放窗口 */
const DEFAULT_DELAYS = [300, 600, 1200, 2400, 4000]

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 递归清只读位。
 *
 * 为什么用 chmod 而不是 attrib 子进程：
 *   Node 在 Windows 上会把 0o666 / 0o777 落到文件只读属性上；起 `attrib` 进程
 *   既多一层 shell 转义风险，退出码和中文输出也难解析。
 *
 * 为什么首次整树走、重试只补顶层：
 *   几百章的书整树遍历不便宜；只读位一般是整本书一起带上的（复制 / 解压来的），
 *   首遍清完后，重试卡住的多半是目录本身被占着，补清顶层目录即可。
 */
function chmodTree(fsImpl: TrashFsImpl, dir: string): void {
  let entries: TrashDirent[]
  try {
    entries = fsImpl.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  try { fsImpl.chmodSync(dir, 0o777) } catch { /* 单项清不动不阻断整流程 */ }
  for (const child of entries) {
    const childPath = path.join(dir, child.name)
    if (child.isDirectory()) {
      chmodTree(fsImpl, childPath)
    } else {
      try { fsImpl.chmodSync(childPath, 0o666) } catch { /* 同上 */ }
    }
  }
}

/**
 * 把目标目录搬进回收站。
 *
 * 步骤：整树清只读位 → 整目录 rename（带退避重试）→ 仍失败则逐项搬到回收站目录 →
 * 全搬空再 rmdir 空壳；有子项卡住就把目录留在原地，回传卡住的子项名。
 *
 * 为什么不直接逐项搬：
 *   整目录 rename 是同卷原子的，一次完成、不留「搬了一半」的中间态；
 *   逐项搬只是整目录被句柄卡住时的兜底，不是首选路径。
 */
export async function moveDirToTrash(
  opts: MoveDirToTrashOptions,
): Promise<MoveDirToTrashResult> {
  const { target, trashTarget } = opts
  const fsImpl: TrashFsImpl = opts.fsImpl ?? (fs as unknown as TrashFsImpl)
  const sleep = opts.sleep ?? defaultSleep
  const delays = opts.retryDelays ?? DEFAULT_DELAYS

  chmodTree(fsImpl, target)

  let lastError = ''
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      fsImpl.renameSync(target, trashTarget)
      return { ok: true, mode: 'rename', failedItems: [], lastError: '' }
    } catch (e: unknown) {
      lastError = e instanceof Error ? e.message : String(e)
      if (attempt < delays.length) {
        await sleep(delays[attempt])
        // 重试前补清顶层目录的只读位；具体卡住的子项名要到逐项阶段才拿得到
        try { fsImpl.chmodSync(target, 0o777) } catch { /* 忽略 */ }
      }
    }
  }

  // 整目录 rename 始终失败：逐项兜底。先建回收站目标目录，再按名字排序搬子项。
  const failedItems: string[] = []
  let children: TrashDirent[] = []
  try {
    fsImpl.mkdirSync(trashTarget, { recursive: true })
    children = fsImpl
      .readdirSync(target, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch (e: unknown) {
    return {
      ok: false,
      mode: 'failed',
      failedItems,
      lastError: e instanceof Error ? e.message : String(e),
    }
  }

  /** 已经搬进回收站的子项；失败时按逆序搬回去，保证书要么完整留着、要么完整进回收站 */
  const moved: Array<{ name: string; from: string; to: string }> = []
  for (const child of children) {
    const from = path.join(target, child.name)
    const to = path.join(trashTarget, child.name)
    try {
      fsImpl.renameSync(from, to)
      moved.push({ name: child.name, from, to })
    } catch (e: unknown) {
      // 一个子项卡住不阻断其余子项搬走；卡住的名字记下来回传给上层展示
      failedItems.push(child.name)
      lastError = e instanceof Error ? e.message : String(e)
    }
  }

  /**
   * 逐项搬失败时把已搬出的子项搬回原目录。
   *
   * 为什么不是「搬一半就报错」：书架上这本书还在，却少了几章——作者看到的是
   * 「删不掉，而且书坏了」。回滚把书恢复成完整状态，比保留一个半搬目录诚实；
   * 回滚本身再失败（极端情况）时，把回滚失败的名字也带回上层，至少能指出
   * 哪一项现在在 `.wuqiao-trash` 里。
   */
  const rollback = (): void => {
    for (const item of moved.reverse()) {
      try {
        fsImpl.renameSync(item.to, item.from)
      } catch {
        failedItems.push(`${item.name}（回滚失败，现位于回收站）`)
      }
    }
    moved.length = 0
  }

  if (failedItems.length > 0) {
    // 有子项卡住：把已搬走的搬回去，原目录保持完整；这里不能报「删掉了」
    rollback()
    return { ok: false, mode: 'failed', failedItems, lastError }
  }

  try {
    fsImpl.rmdirSync(target)
    return { ok: true, mode: 'per-item', failedItems: [], lastError: '' }
  } catch (e: unknown) {
    // 子项都搬走了但空壳删不掉（目录句柄仍被占）：同样回滚，别让书架看到一本空书
    lastError = e instanceof Error ? e.message : String(e)
    rollback()
    return {
      ok: false,
      mode: 'failed',
      failedItems,
      lastError,
    }
  }
}
