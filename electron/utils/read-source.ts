/**
 * 统一「读结果」类型：把「文件本来就不在」和「读出错」分开。
 *
 * 以前读失败一律静默当 0 / 空，missing 和 error 混在一起——
 * 文件被占用、权限出错、内容损坏，和「这一章本来就是空的」在调用方看来一模一样，
 * 出问题时无从分辨。这里三态分开，调用方按需取用：
 *
 *   · ok      — 读到了，text 是正文；
 *   · missing — 文件不存在（ENOENT），text 为空；这是常态，不是故障；
 *   · error   — 文件在但读失败（占用 / 损坏 / 权限），text 为空，error 带原因。
 *
 * 注意：本助手只负责「读出来是什么状态」，不替调用方把 error 降级成 missing。
 */
import fsp from 'node:fs/promises'

export type ReadSourceStatus = 'ok' | 'missing' | 'error'

export type ReadSourceResult =
  | { status: 'ok'; text: string }
  | { status: 'missing'; text: '' }
  | { status: 'error'; text: ''; error: string }

/** 读一个 UTF-8 文本文件，返回三态结果；任何读异常都不向外抛 */
export async function readSource(filePath: string): Promise<ReadSourceResult> {
  try {
    const text = await fsp.readFile(filePath, 'utf8')
    return { status: 'ok', text }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') return { status: 'missing', text: '' }
    return { status: 'error', text: '', error: error instanceof Error ? error.message : String(error) }
  }
}
