/**
 * 开发模式启动器。
 *
 * 为什么需要这个文件：
 * 把 main / preload 从 vite-plugin-electron 拆到 esbuild 之后，
 * `npx vite` 只起 renderer 的 dev server，**不再自动拉起 electron**。
 * 双击「启动无巧.bat」时窗口一直不出来，就是这个原因。
 *
 * 这里做三件事：
 *   ① 起 vite（renderer dev server）
 *   ② 等端口真的能连上（不是 sleep 一个固定秒数）
 *   ③ 带 VITE_DEV_SERVER_URL 起 electron —— main.ts:112 读这个变量决定 loadURL 还是 loadFile
 *
 * 任一方退出就收掉另一方，不留孤儿进程。
 */
import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { ensureNodeModules } from './lib/node-modules-relink.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 用 localhost 而不是 127.0.0.1：vite 默认监听 localhost（可能是 ::1），
//   写死 127.0.0.1 时 fetch 连不上，waitForServer 会一直等到超时。
const url = 'http://localhost:5173'

// 先确保 main/preload 是最新的（esbuild 很快，几十毫秒）
function runBuild(script) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(root, 'scripts', script)], { cwd: root, stdio: 'inherit' })
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${script} exited with ${code}`))))
  })
}

async function waitForServer(timeoutMs = 30_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url, { method: 'HEAD' })
      if (res.ok || res.status === 404) return true
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

function findElectron() {
  const local = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
  if (fs.existsSync(local)) return local
  // 退回 node_modules/.bin 里的 electron 入口（非 Windows 或裁剪安装）
  return path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron')
}

const children = []
function spawnChild(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { cwd: root, stdio: 'inherit', ...opts })
  children.push(p)
  return p
}

let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const c of children) {
    if (c.killed || !c.pid) continue
    try {
      // Windows 上必须杀进程树：vite 下面还会拉 esbuild 等子进程，
      //   只 kill 最外层会留下一个占着 5173 的孤儿 node，下次启动必报端口占用。
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        c.kill()
      }
    } catch { /* ignore */ }
  }
  process.exit(code)
}

/** 端口有没有人在听（用来在起 vite 之前把「上次没关干净」说清楚） */
function portInUse(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host: '127.0.0.1' })
    const done = (v) => {
      try { sock.destroy() } catch { /* ignore */ }
      resolve(v)
    }
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
    sock.setTimeout(800, () => done(false))
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

/* 项目目录被移动/改名后，pnpm 的 junction 还指着旧绝对路径，electron/build 脚本
   会在半路报「找不到模块」。启动前做一次很轻的体检，只有真的失效才重连；
   正常情况这里静默跳过，不拖慢每次 dev。 */
try {
  const relink = ensureNodeModules(root)
  if (relink.status === 'relinked') {
    console.log(`  · 项目目录移动过，已自动重连 node_modules（${relink.repaired} 个链接）`)
  }
} catch (error) {
  console.error('  [错误] node_modules 自愈失败：' + (error instanceof Error ? error.message : String(error)))
  if (error instanceof Error && error.hint) {
    console.error('         ' + error.hint.replace(/\n/g, '\n         '))
  }
  console.error('         手动排查：npm run relink')
  process.exit(1)
}

try {
  // 原生引擎的工具是构建期从 resources-extra/config/wuqiao/tools/*.ts
  // 编译到 engine-tools/*.cjs 的；不先跑这一步，开发模式会拿旧工具或空目录启动。
  await runBuild('build-engine-tools.mjs')
  // build-main.mjs 末尾会 import build-preload.mjs；这里不再重复跑，否则会打印两遍。
  await runBuild('build-main.mjs')
} catch (err) {
  console.error('  [错误] 原生引擎工具 / 主进程 / preload 构建失败：', err.message)
  process.exit(1)
}

// electron 的 postinstall 偶尔没跑（ELECTRON_RUN_AS_NODE 之类），先确认二进制在
const electronBin = findElectron()
if (!fs.existsSync(electronBin)) {
  console.error('  [错误] 找不到 electron 二进制：' + electronBin)
  console.error('         跑一次「环境自检.bat」，或者 npm rebuild electron。')
  process.exit(1)
}

// 起 vite 之前先看一眼 5173：被占的话与其让 vite 甩一段堆栈，不如直接说人话
if (await portInUse(5173)) {
  console.error('')
  console.error('  [错误] 5173 端口被占用了——多半是上一次的 dev server 没关干净。')
  console.error('         查是谁：netstat -ano | findstr :5173')
  console.error('         杀掉它：taskkill /F /PID <上面最后一列的数字>')
  console.error('')
  process.exit(1)
}

console.log('  · 正在启动 renderer dev server...')
/* 不走 npx.cmd + shell：Node 22 对 `shell: true` 传 args 已报 DEP0190
 *   （参数没转义、只拼接）。vite 的 bin 就在 node_modules 里，直接用
 *   process.execPath 起它，跨平台一致，也少一层 cmd / npx。 */
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js')
const vite = spawnChild(process.execPath, [viteBin, '--port', '5173', '--strictPort'])
vite.on('exit', (code) => {
  console.log(`  · renderer dev server 退出（${code}）`)
  shutdown(code ?? 0)
})

if (!(await waitForServer())) {
  console.error('  [错误] 等了 30 秒，dev server 还没起来（5173 被占用？）')
  shutdown(1)
}

console.log('  · dev server 就绪，正在打开 WuQiao 窗口...')
// ELECTRON_RUN_AS_NODE 必须**删掉这个键**，不能设成空字符串：
//   Electron 的 C++ 层用 getenv() 判存在，空串也算"存在"，于是进程退化成 node
//   （症状：app.requestSingleInstanceLock is undefined）。
const childEnv = { ...process.env, VITE_DEV_SERVER_URL: url }
delete childEnv.ELECTRON_RUN_AS_NODE
const electron = spawnChild(electronBin, ['.'], { env: childEnv })
electron.on('exit', (code) => {
  console.log(`  · WuQiao 已退出（${code}）`)
  shutdown(code ?? 0)
})
