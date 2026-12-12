#!/usr/bin/env node
/**
 * check-ipc-channels.cjs —— IPC 契约门禁
 *
 * 管两件事，别的都不管：
 *   ① 契约 → 主进程有没有真的接上：每条 invoke 都要有 handler，每条推送都要有发送方，
 *      每条单向发送都要有接收方。"清单里有、没人接"是最难查的一类故障——静态检查全绿、
 *      点上去没反应。
 *   ② preload 的白名单必须从契约派生，不许手抄一份。
 *
 * 主进程现在有两种注册形态，判据分别对待：
 *   · 路由表（`*Routes` / `windowRoutes` / `windowCasts`）：通道名是对象键，处理体是值。
 *     这类不能再用正则扫文本——表在模块求值时就构造好了，正则既扫不到对象键，注释里
 *     多提一次通道名还会数错。做法是用 esbuild 把组合根和窗口表打成 CJS 直接执行，
 *     读 `Object.keys(表)` 的运行时真值；这和应用启动时挂载的是同一份数据。
 *   · register 函数（books / manuscript / lock / terminal / wuqiao-ipc 等）：
 *     内部仍是逐条 `ipcMain.handle('x')` / `ipcMain.on('y')`，遍历源码扫字面量收集。
 *
 * 推送通道没有表可查：发送动作写在处理体闭包里（`.send('通道名')` / `sendTo('通道名')`），
 * 只能按现有写法在源码里收集发送方。
 *
 * 核对是双向的：契约里有而主进程没接、主进程接了而契约里没有，都报错。
 * 类型与运行时清单的一致性不在这里校验：三张表在 `ipc-channels.ts` 里是对象字面量，
 * 类型（`typeof 表`）和运行时清单（`Object.keys(表)`）同源，漂移在结构上不可能出现。
 *
 * 退出码：0 = 一致　1 = 有差异　2 = 脚本自身出错（打包失败 / 模块加载失败 / 缺导出等）
 */

const fs = require('fs')
const path = require('path')
const os = require('os')
const { createRequire } = require('node:module')

const ROOT = path.resolve(__dirname, '..')
const F_CONTRACT = path.join(ROOT, 'src/shared/ipc-channels.ts')
const F_RUNTIME = path.join(ROOT, 'src/shared/ipc-runtime.ts')
const F_PRELOAD = path.join(ROOT, 'electron/preload.ts')

/** 脚本自身出错：明确点名模块/文件后退出 2，不把缺数据静默当成"0 条通道" */
function fatal(message) {
  console.error('[失败] ' + message)
  process.exit(2)
}

function read(file, label) {
  try { return fs.readFileSync(file, 'utf8') } catch (e) {
    fatal(`读不到 ${label}（${file}）：${e.message}`)
  }
}

/* ── ① 把契约执行一遍，拿到运行时清单 ──────────────────────────────── */

let esbuild
try {
  esbuild = require('esbuild')
} catch {
  fatal('没有 esbuild，无法把契约与主进程路由表转成可执行的 JS')
}

function loadContract() {
  const source = read(F_CONTRACT, '契约文件')
  let code
  try {
    code = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'node18' }).code
  } catch (e) {
    fatal(`契约文件转译失败：${e.message}`)
  }
  const sandbox = { module: { exports: {} }, exports: {} }
  try {
    new Function('module', 'exports', code)(sandbox.module, sandbox.exports)
  } catch (e) {
    fatal(`契约文件执行失败：${e.message}`)
  }
  const out = sandbox.module.exports
  const invoke = out.INVOKE_CHANNELS
  const push = out.PUSH_CHANNELS
  const cast = out.CAST_CHANNELS
  if (!Array.isArray(invoke) || !Array.isArray(push) || !Array.isArray(cast)) {
    fatal('契约文件没有导出 INVOKE_CHANNELS / PUSH_CHANNELS / CAST_CHANNELS')
  }
  return { invoke, push, cast }
}

const { invoke: INVOKE, push: PUSH, cast: CAST } = loadContract()

/* ── ② 主进程通道：路由表读运行时真值，register 形态扫字面量 ────────── */

// 组合根：它回答"启动时真的挂了哪几张表"。窗口表挂在 main.ts 里，不在组合根数组中，单独取。
const F_ROOT_TABLES = path.join(ROOT, 'electron/ipc-handlers.ts')
const F_WINDOW_TABLES = path.join(ROOT, 'electron/app-window.ts')

function listElectronFiles(dir, acc) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listElectronFiles(full, acc)
    else if (entry.name.endsWith('.ts')) acc.push(full)
  }
  return acc
}

// electron 桩：只撑住模块导入。表构造不调用 ipcMain，这里的注册/窗口/对话框方法全是空操作，
// 真注册发生在应用启动期，门禁不需要也不应该起一个真实主进程。
const STUB_SOURCE = `const noop = () => {}
class StubWindow {}
StubWindow.getAllWindows = () => []
module.exports = {
  app: {
    getPath: () => ${JSON.stringify(os.tmpdir())},
    getAppPath: () => ${JSON.stringify(ROOT)},
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    commandLine: { appendSwitch: noop },
    on: noop, once: noop, quit: noop, exit: noop,
    setPath: noop, setAppUserModelId: noop,
    whenReady: async () => undefined,
    dock: {},
    getLocale: () => 'zh-CN',
  },
  BrowserWindow: StubWindow,
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    messageBox: async () => ({ response: 0 }),
  },
  shell: { openExternal: async () => undefined },
  ipcMain: { handle: noop, on: noop, once: noop, removeListener: noop },
}
`

function loadRouteTables() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wuqiao-ipc-check-'))
  try {
    const stubPath = path.join(tmp, 'electron-stub.cjs')
    fs.writeFileSync(stubPath, STUB_SOURCE)

    // 临时入口：只把要核对的两张来源表重新导出，esbuild 沿 import 图把控制器一起打进 bundle
    const entryPath = path.join(tmp, 'entry.ts')
    fs.writeFileSync(entryPath, [
      `export { ROUTE_TABLES } from ${JSON.stringify(F_ROOT_TABLES)}`,
      `export { windowRoutes, windowCasts } from ${JSON.stringify(F_WINDOW_TABLES)}`,
    ].join('\n'))

    const bundlePath = path.join(tmp, 'bundle.cjs')
    try {
      esbuild.buildSync({
        entryPoints: [entryPath],
        outfile: bundlePath,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        alias: { electron: stubPath },
        // 原生模块不进 bundle；与 build-main.mjs 的外置清单保持一致
        external: ['better-sqlite3', '@lancedb/lancedb', 'node-pty', '@opentelemetry/api'],
        sourcemap: false,
        logLevel: 'warning',
        absWorkingDir: ROOT,
      })
    } catch (e) {
      fatal(`路由表打包失败：${e.message}`)
    }

    const code = fs.readFileSync(bundlePath, 'utf8')
    // 外置原生模块按仓库根解析，不能按临时 bundle 的位置解析（pnpm 布局下会找不到）
    const realRequire = createRequire(path.join(ROOT, 'scripts/check-ipc-channels.cjs'))
    let stub
    try {
      stub = require(stubPath)
    } catch (e) {
      fatal(`electron 桩模块加载失败：${e.message}`)
    }

    const mod = { exports: {} }
    try {
      // __filename/__dirname 锚到仓库内：模块里的 createRequire(__filename) 据此解析 node_modules
      const anchorDir = path.join(ROOT, 'electron')
      new Function('require', 'module', 'exports', '__dirname', '__filename', code)(
        (id) => (id === 'electron' ? stub : realRequire(id)),
        mod, mod.exports,
        anchorDir, path.join(anchorDir, 'main.ts'),
      )
    } catch (e) {
      fatal(`路由表模块执行失败：${e && e.stack || e}`)
    }

    const out = mod.exports

    if (!Array.isArray(out.ROUTE_TABLES)) {
      fatal(`${path.relative(ROOT, F_ROOT_TABLES)} 没有导出可用的 ROUTE_TABLES 路由表数组`)
    }
    const invokeFromTables = new Set()
    for (const [owner, table] of out.ROUTE_TABLES) {
      if (!table || typeof table !== 'object') {
        fatal(`${path.relative(ROOT, F_ROOT_TABLES)} 的 ROUTE_TABLES 中 owner=${String(owner)} 的表不是对象`)
      }
      // 与 mountInvoke 同语义：值为 falsy 的键不会被挂上，不计入已接通道
      for (const [channel, handler] of Object.entries(table)) {
        if (handler) invokeFromTables.add(channel)
      }
    }

    if (!out.windowRoutes || typeof out.windowRoutes !== 'object') {
      fatal(`${path.relative(ROOT, F_WINDOW_TABLES)} 没有导出 windowRoutes 路由表`)
    }
    if (!out.windowCasts || typeof out.windowCasts !== 'object') {
      fatal(`${path.relative(ROOT, F_WINDOW_TABLES)} 没有导出 windowCasts 路由表`)
    }
    for (const [channel, handler] of Object.entries(out.windowRoutes)) {
      if (handler) invokeFromTables.add(channel)
    }
    const castFromTables = new Set(
      Object.entries(out.windowCasts).filter(([, handler]) => handler).map(([channel]) => channel),
    )

    return { invokeFromTables, castFromTables }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

const { invokeFromTables, castFromTables } = loadRouteTables()

// register 形态的直接注册字面量，以及推送发送方，都在这一轮遍历里收集：
//  · handle/on 字面量 = 还在逐条 ipcMain.handle / ipcMain.on 的注册通道；
//  · .send(...) / sendTo(...) 字面量 = 主进程 → 渲染进程的推送发送方。
const registerHandle = new Set()
const registerOn = new Set()
const pushSent = new Set()
for (const file of listElectronFiles(path.join(ROOT, 'electron'), [])) {
  const src = fs.readFileSync(file, 'utf8')
  for (const m of src.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) registerHandle.add(m[1])
  for (const m of src.matchAll(/ipcMain\.on\(\s*'([^']+)'/g)) registerOn.add(m[1])
  for (const m of src.matchAll(/\.send\(\s*'([^']+)'/g)) pushSent.add(m[1])
  for (const m of src.matchAll(/sendTo\(\s*'([^']+)'/g)) pushSent.add(m[1])
}

const invokeHandled = new Set([...invokeFromTables, ...registerHandle])
const castListened = new Set([...castFromTables, ...registerOn])

/* ── ③ preload 白名单必须从 ipc-runtime 派生 ───────────────────────── */

const runtimeSrc = read(F_RUNTIME, '运行时白名单文件')
const preloadSrc = read(F_PRELOAD, 'preload')

const derived = [
  'invokeWhitelist',
  'pushWhitelist',
  'castWhitelist',
].filter(name => !new RegExp(`export const ${name}[^=]*=\\s*new Set\\(`).test(runtimeSrc))

const handCopied = [...preloadSrc.matchAll(/new Set(?:<string>)?\(\[\s*'([a-z][\w-]*:[\w-]+)'/g)].map(m => m[1])
const importsRuntime = /from\s+['"][^'"]*ipc-runtime['"]/.test(preloadSrc)

/* ── ④ 双向核对 ────────────────────────────────────────────────────── */

const problems = []

// 通道名必须是小写 `域:动作`：形状变了，主进程按字符串注册的通道就对不上
const CHANNEL_SHAPE = /^[a-z][\w-]*:[\w-]+$/
const malformed = [...INVOKE, ...PUSH, ...CAST].filter(c => !CHANNEL_SHAPE.test(c))
if (malformed.length) problems.push(['通道名不是 `域:动作` 形状', malformed])

const noHandler = INVOKE.filter(c => !invokeHandled.has(c))
if (noHandler.length) problems.push(['invoke 通道声明了，但主进程没有 handler', noHandler])

const extraInvoke = [...invokeHandled].filter(c => CHANNEL_SHAPE.test(c) && !INVOKE.includes(c))
if (extraInvoke.length) problems.push(['主进程注册了契约之外的 invoke 通道（绕过契约）', extraInvoke])

const noEmitter = PUSH.filter(c => !pushSent.has(c))
if (noEmitter.length) problems.push(['推送通道声明了，但主进程没有 .send() 发送方', noEmitter])

const extraPush = [...pushSent].filter(c => CHANNEL_SHAPE.test(c) && !PUSH.includes(c))
if (extraPush.length) problems.push(['主进程发送了契约之外的推送通道', extraPush])

const noListener = CAST.filter(c => !castListened.has(c))
if (noListener.length) problems.push(['单向发送通道声明了，但主进程没有接收方', noListener])

const extraCast = [...castListened].filter(c => CHANNEL_SHAPE.test(c) && !CAST.includes(c))
if (extraCast.length) problems.push(['主进程接收了契约之外的单向发送通道', extraCast])

if (derived.length) {
  problems.push(['ipc-runtime.ts 里有白名单不是从契约表派生的', derived])
}
if (handCopied.length) {
  problems.push(['preload.ts 又在手抄通道白名单（应只消费 ipc-runtime）', handCopied])
}
if (!importsRuntime) {
  problems.push(['preload.ts 没有从 ipc-runtime.ts 导入白名单', []])
}

/* ── ⑤ 输出 ────────────────────────────────────────────────────────── */

console.log('='.repeat(72))
console.log('IPC 契约检查')
console.log('='.repeat(72))
console.log(`  契约：invoke ${INVOKE.length} 条 · 推送 ${PUSH.length} 条 · 单向发送 ${CAST.length} 条`)
console.log(`  preload：${importsRuntime ? '白名单从 ipc-runtime 派生 ✓' : '★ 未从 ipc-runtime 派生'}`)
console.log(
  '  主进程：' +
  `invoke ${INVOKE.length - noHandler.length}/${INVOKE.length} 有 handler · ` +
  `推送 ${PUSH.length - noEmitter.length}/${PUSH.length} 有发送方 · ` +
  `发送 ${CAST.length - noListener.length}/${CAST.length} 有接收方`,
)
console.log('')

if (!problems.length) {
  console.log('结论：契约、白名单、主进程三方对得上。')
  process.exit(0)
}

console.log(`发现 ${problems.length} 类问题：`)
for (const [title, items] of problems) {
  console.log('')
  console.log('  ★ ' + title)
  for (const item of items) console.log('      ' + item)
}
console.log('')
console.log('结论：有差异。')
process.exit(1)
