/**
 * 验证脚本的「交换目录」唯一真源。
 *
 * 为什么要有：`verify-zip-writer.mts` 把包写进 **%TEMP%**，
 * 而 `verify-zip-expand.ps1` 去 **<repo>/Temp/** 里找 —— 两条路径从来没对上过，
 * 于是"解一遍再对账"这个独立验证永远是 `NO ZIP FOUND`。
 * 更糟的是它不报错就退出 0 以外的地方没人看：验证脚本自己烂着，
 * 谁也不会发现它其实没验。
 *
 * 现在两边都从这里算目录：`<repo>/Temp/<name>`。
 * 放仓库里（不是系统临时目录）是有意的：
 *   · PowerShell 侧只用 `$PSScriptRoot` 就能算出来，不用和 Node 约定环境变量
 *   · 出问题能直接打开看，不用去翻 %TEMP%
 * Temp/ 已在 .gitignore 与 eslint/prettier 忽略里。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根目录（scripts/ 的上一层） */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 某个验证脚本的交换目录：`<repo>/Temp/<name>`
 * @param {string} name 形如 `zip-verify` / `session-export`
 */
export function verifyTempDir(name) {
  return path.join(REPO_ROOT, 'Temp', name)
}
