/**
 * node_modules 自愈：项目目录被移动/改名后，把 pnpm 的链接重新指向当前路径。
 *
 * 背景：pnpm 在 Windows 上用 junction，目标是**绝对路径**。整个仓库移动/改名后，
 * 已装好的 node_modules 里几千个链接仍指向旧位置：`electron`、`vite` 之类的包
 * 直接解析不到，而重装一遍依赖既慢又可能改动 lockfile。这里按「当前 node_modules
 * 根 + 原链接里的 .pnpm/... 后缀」重算目标，不下载任何东西。
 *
 * 设计取舍：
 *   · 先做一次很轻的判断（.modules.yaml 的 virtualStoreDir + 哨兵包能否解析），
 *     一致就静默返回 —— 每次 `npm run dev` 都全量扫几千个链接是不可接受的；
 *   · 只有不一致/哨兵失效才全量扫描重建，并同步 .modules.yaml（否则下一次
 *     pnpm install 还按旧路径算，装出来的目录和链接对不上）；
 *   · 幂等：能解析的链接一律不动；修完再验一次哨兵，验不过就报可执行的诊断。
 *
 * 只碰 node_modules，不碰书库、lockfile 或 package.json。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

/** 用来判断链接是否真的可用：这几个包是 dev/build 的必经路径 */
export const SENTINELS = ['electron', 'vite', 'typescript']

const sep = path.sep

function normalize(p) {
  const abs = path.resolve(p)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function samePath(a, b) {
  return normalize(a) === normalize(b)
}

/** 读 .modules.yaml 里 pnpm 声明的 virtualStoreDir；读不到返回 '' */
export function readVirtualStoreDir(metaPath) {
  let text
  try {
    text = fs.readFileSync(metaPath, 'utf-8')
  } catch {
    return ''
  }
  const quoted = /^[ \t]*"virtualStoreDir"\s*:\s*"((?:[^"\\]|\\.)*)"/m.exec(text)
  if (quoted) {
    try {
      return JSON.parse(`"${quoted[1]}"`)
    } catch {
      return quoted[1]
    }
  }
  const plain = /^[ \t]*virtualStoreDir\s*:\s*(.+)$/m.exec(text)
  return plain ? plain[1].trim().replace(/^['"]|['"]$/g, '') : ''
}

/** 哨兵包能不能真的读到 package.json（broken junction 会返回 false） */
export function sentinelStatus(nm) {
  const broken = []
  const ok = []
  for (const name of SENTINELS) {
    const pkg = path.join(nm, name, 'package.json')
    let readable = false
    try {
      readable = fs.statSync(pkg).isFile()
    } catch {
      readable = false
    }
    ;(readable ? ok : broken).push(name)
  }
  return { ok, broken }
}

/**
 * 轻量体检。不扫描全量链接。
 * @returns {{ state:'ok'|'relink'|'incomplete', reason:string, declared:string, actual:string, broken:string[] }}
 */
export function inspectNodeModules(root) {
  const nm = path.join(root, 'node_modules')
  const pnpmDir = path.join(nm, '.pnpm')
  if (!fs.existsSync(nm)) {
    return { state: 'incomplete', reason: '没有 node_modules，先跑 pnpm install', declared: '', actual: pnpmDir, broken: [] }
  }
  if (!fs.existsSync(pnpmDir)) {
    return { state: 'incomplete', reason: 'node_modules/.pnpm 不存在（安装不完整），先跑 pnpm install', declared: '', actual: pnpmDir, broken: [] }
  }
  const declared = readVirtualStoreDir(path.join(nm, '.modules.yaml'))
  const { broken } = sentinelStatus(nm)
  const reasons = []
  if (declared && !samePath(declared, pnpmDir)) reasons.push(`.modules.yaml 里的 virtualStoreDir 指向旧路径：${declared}`)
  if (!declared) reasons.push('读不到 .modules.yaml 的 virtualStoreDir')
  if (broken.length) reasons.push(`这些包解析不到：${broken.join('、')}`)
  if (!reasons.length) return { state: 'ok', reason: '', declared, actual: pnpmDir, broken }
  return { state: 'relink', reason: reasons.join('；'), declared, actual: pnpmDir, broken }
}

function collectLinks(nm) {
  const links = []
  function walk(dir) {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isSymbolicLink()) {
        let target = ''
        try {
          target = fs.readlinkSync(p)
        } catch {
          continue
        }
        links.push({ p, target })
        continue
      }
      if (e.isDirectory()) walk(p)
    }
  }
  walk(nm)
  return links
}

/** 把任意旧绝对目标折算成「当前 nm + 从 node_modules 起的后缀」 */
function rebase(target, nm) {
  const s = target.replace(/[\\/]+/g, sep)
  const marker = sep + 'node_modules' + sep
  const at = s.indexOf(marker)
  if (at < 0) return ''
  return path.join(nm, s.slice(at + marker.length))
}

function syncPnpmMeta(nm, log) {
  const metaPath = path.join(nm, '.modules.yaml')
  if (!fs.existsSync(metaPath)) return false
  const store = path.join(nm, '.pnpm').replace(/\\/g, '/')
  const text = fs.readFileSync(metaPath, 'utf-8')
  const next = text
    .replace(/^(\s*)"virtualStoreDir":\s*"[^"]*"/m, (_m, indent) => `${indent}"virtualStoreDir": ${JSON.stringify(path.join(nm, '.pnpm'))}`)
    .replace(/^(\s*)virtualStoreDir:.*$/m, (_m, indent) => `${indent}virtualStoreDir: ${store}`)
  if (next === text) return false
  fs.writeFileSync(metaPath, next, 'utf-8')
  log?.('已更新 .modules.yaml 的 virtualStoreDir')
  return true
}

function rebuildLinks(todo, log) {
  if (process.platform !== 'win32') {
    for (const { p, t } of todo) {
      fs.unlinkSync(p)
      fs.symlinkSync(t, p, 'dir')
    }
    return
  }

  /* Windows 沿用批量 mklink /J：一次 cmd 比几千次 CreateProcess 快得多。
   * 加 chcp 65001 + 写 UTF-8，项目路径里有中文时不会把路径解析成乱码。 */
  const sb = ['@echo off', 'chcp 65001 >nul']
  for (const { p, t } of todo) {
    sb.push(`rmdir "${p}"`)
    sb.push(`mklink /J "${p}" "${t}"`)
  }
  const file = path.join(os.tmpdir(), 'wuqiao-relink-' + process.pid + '.cmd')
  fs.writeFileSync(file, sb.join('\r\n'), 'utf8')
  try {
    execFileSync('cmd', ['/c', file], { stdio: 'inherit' })
  } finally {
    try {
      fs.unlinkSync(file)
    } catch { /* 临时文件删不掉不影响结果 */ }
  }
}

/**
 * 确保 node_modules 可用；需要时才修复。
 *
 * @param {string} root 仓库根
 * @param {{ log?: (msg:string)=>void, dryRun?: boolean }} [opts]
 * @returns {{ status:'ok'|'relinked'|'would-relink', repaired:number, skipped:number, message:string }}
 */
export function ensureNodeModules(root, opts = {}) {
  const log = opts.log || (() => {})
  const nm = path.join(root, 'node_modules')
  const first = inspectNodeModules(root)
  if (first.state === 'ok') {
    return { status: 'ok', repaired: 0, skipped: 0, message: '' }
  }
  if (first.state === 'incomplete') {
    const error = new Error(first.reason)
    error.code = 'WUQIAO_NM_INCOMPLETE'
    error.hint = '先跑 pnpm install；如果依赖刚装过，检查是不是整个 node_modules 被删了。'
    throw error
  }

  const links = collectLinks(nm)
  const todo = []
  let skipped = 0
  for (const { p, target } of links) {
    const abs = path.isAbsolute(target) ? target : path.resolve(path.dirname(p), target)
    if (fs.existsSync(abs)) {
      skipped++
      continue
    }
    const t = rebase(target, nm)
    if (!t || !fs.existsSync(t)) {
      // 指向 pnpm 全局 store 或仓库外的东西：不在自愈范围，留给 pnpm install
      log(`  无法定位（跳过）：${p} -> ${target}`)
      continue
    }
    todo.push({ p, t })
  }

  if (opts.dryRun) {
    return { status: 'would-relink', repaired: todo.length, skipped, message: first.reason }
  }

  if (todo.length) {
    try {
      rebuildLinks(todo, log)
    } catch (error) {
      const err = new Error(`重建 node_modules 链接失败：${error instanceof Error ? error.message : String(error)}`)
      err.code = 'WUQIAO_NM_RELINK_FAILED'
      err.hint = '常见原因：项目父目录没有写权限、杀软锁住了 node_modules、或路径里含 cmd 处理不了的字符。\n'
        + '可手动跑 npm run relink 看具体哪一条失败；仍不行就删掉 node_modules 重跑 pnpm install。'
      throw err
    }
  }

  syncPnpmMeta(nm, log)

  const after = sentinelStatus(nm)
  if (after.broken.length) {
    const err = new Error(`重连后仍有包解析不到：${after.broken.join('、')}`)
    err.code = 'WUQIAO_NM_RELINK_FAILED'
    err.hint = '跑 npm run relink 查看无法定位的链接；若 .pnpm 里确实缺这个包，pnpm install 补齐。'
    throw err
  }

  return {
    status: 'relinked',
    repaired: todo.length,
    skipped,
    message: first.reason,
  }
}
