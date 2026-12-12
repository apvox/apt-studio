/**
 * 主进程唯一写盘助手：同目录临时文件 + rename 覆盖 + 失败清理临时文件。
 *
 * 与 fs-controller、config-utils、各导出/导入控制器共用同一套口径：
 *   · 同卷 rename 是原子的——读者要么看到旧内容，要么看到完整新内容；
 *   · 进程在写临时文件中途被杀，目标文件仍是旧的，不会留下半截文件；
 *   · 临时文件写坏或 rename 失败时，删掉自己的 tmp 再抛错，不留残片；
 *   · 目标所在目录不存在会一并创建。
 *
 * 覆盖的写盘场景：章节自动保存、封面、当前书指针、导出 ZIP / EPUB、
 * 新建书骨架、配置与 JSON 指针（最近项目 / 字数统计 / 模型清单等）。
 *
 * durable 取舍（fsync 与否）：
 *   · 默认 durable=false，不做物理落盘刷写。自动保存每停几百毫秒就写一次整章，
 *     每次 fsync 都是一次强制页缓存落盘，写放大和盘寿命代价明显；而自动保存
 *     本来就不需要「断电也不丢」这一档（真断电，最后几百毫秒的字在内存里也一起没了）。
 *   · 配置、导出成品、二进制封面 / ZIP、不能丢的指针这类低频写，调用方可传
 *     durable=true：写完先 fsync 再 rename，保证改名那一刻内容已落物理盘。
 *
 * 为什么同时提供同步版 `writeFileAtomicSync`：
 *   现有一批调用方处在启动迁移、书架回写、章名表落盘等同步上下文里，拿不到
 *   async 函数也无法 await。同步版复用同一份 tmp 命名、rename 与失败清理口径，
 *   只是把 Node 异步 API 换成同步对应物——不是为了再维护一套独立实现。
 *   新代码能走异步上下文的，优先用 `writeFileAtomic`。
 */
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export interface AtomicWriteOptions {
  /** 写完是否先 fsync 再 rename。默认 false：不强制物理落盘；true 时先落盘再改名 */
  durable?: boolean
}

/** 同目录 tmp 路径：隐藏前缀 + 随机后缀，避免两次写入撞到同一个临时文件 */
function tmpPath(target: string): string {
  return path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.tmp`,
  )
}

/** 字符串按 UTF-8 写入；二进制不传编码，原样落盘 */
function writeEncoding(data: string | Uint8Array): BufferEncoding | undefined {
  return typeof data === 'string' ? 'utf8' : undefined
}

/**
 * 原子写一个文件（异步）。
 *
 * @param target   最终落盘路径；所在目录不存在会一并创建
 * @param data     字符串按 UTF-8 写入；二进制传 Uint8Array / Buffer
 * @param options  durable=true 时写完先 fsync 再 rename；默认 false
 */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const durable = options.durable === true
  await fsp.mkdir(path.dirname(target), { recursive: true })
  const tmp = tmpPath(target)
  try {
    if (durable) {
      const handle = await fsp.open(tmp, 'w')
      try {
        await handle.writeFile(data, writeEncoding(data))
        await handle.sync()
      } finally {
        await handle.close()
      }
    } else {
      await fsp.writeFile(tmp, data, writeEncoding(data))
    }
    await fsp.rename(tmp, target)
  } catch (error) {
    // 清理失败不掩盖原始错误：临时文件残片顶多占一点空间，写失败的原因必须抛出去
    await fsp.rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * 原子写一个文件（同步版）。口径与异步版一致：同目录 tmp + rename + 失败清理 +
 * 自动建父目录；durable 默认 false，true 时先 fsyncSync 再 rename。
 *
 * 只给确实处在同步上下文、无法 await 的调用方使用，不要在异步链路里反向调用。
 */
export function writeFileAtomicSync(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  const durable = options.durable === true
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = tmpPath(target)
  try {
    if (durable) {
      const handle = fs.openSync(tmp, 'w')
      try {
        if (typeof data === 'string') {
          fs.writeFileSync(handle, data, 'utf8')
        } else {
          fs.writeFileSync(handle, data)
        }
        fs.fsyncSync(handle)
      } finally {
        fs.closeSync(handle)
      }
    } else {
      fs.writeFileSync(tmp, data, writeEncoding(data))
    }
    fs.renameSync(tmp, target)
  } catch (error) {
    // 清理失败不掩盖原始错误，理由同异步版
    try { fs.rmSync(tmp, { force: true }) } catch { /* 临时文件清理失败不抛出 */ }
    throw error
  }
}
