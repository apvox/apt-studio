/**
 * session-export 的端到端验证（独立脚本，不属于构建产物）
 *
 * 跑法（在仓库根目录下）：
 *   node --experimental-transform-types scripts/verify-session-export.mts
 *
 * ★2026-10-09 改造：导出改走 `session:export-zip` 一条窄通道之后，
 *   「选目录 + 写文件」两步没了，假 wuqiaoAPI 也照着换。
 *
 * 它把 `window.wuqiaoAPI` 换成一个假的，**只认这两个通道**：
 *   · `session:export-zip`      → 主进程新窄通道（弹保存框 + 自己写盘）：
 *                                 正常场景把 base64 解回 Buffer 真写盘；
 *                                 取消场景回 `{ ok:false, canceled:true }`；
 *                                 写失败场景回 `{ ok:false, error }`（带权限错的样子）
 *   · `fs:read-file-base64`     → 真读磁盘（给「产物文件」那条路用）
 * 任何**别的**通道一律抛错 —— 导出代码一旦回退到
 * `dialog:select-folder` / `fs:write-file-binary`（受目录白名单约束，存不到下载目录）
 * 或 `fs:write-file`（utf-8 写盘，二进制必坏），这个脚本当场炸。
 *
 * 另外它会用**真实调用**去验证 `sanitizeDefaultFileName`（不是复述它的行为）：
 * 假通道记下渲染侧递过来的 defaultFileName，脚本把它和
 * 单独 import 进来的那个函数对一遍 —— 两边不一致就是有人改了净化的实现。
 *
 * 然后调 exportSessionZip(假会话)，最后由 PowerShell 的 Expand-Archive 解出来对账
 * （scripts/verify-session-export-package.ps1）。
 */
import { mkdirSync, writeFileSync, readFileSync, statSync, rmSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { verifyTempDir, REPO_ROOT } from './verify-temp-dir.mjs'

// WuQiao 的源码 import 不带扩展名（bundler 风格），Node 的 ESM 解析器不认 —— 装个最小 hook 补上
register('./ts-resolve-hook.mjs', pathToFileURL(import.meta.filename))

/* `__APP_VERSION__` 是 vite 在构建期 define 进去的全局（vite.config.ts）。
   这个脚本不经 vite、直接用 Node 跑源码，于是 session-export.ts 一读取就 ReferenceError
   —— 验证脚本自己在第一行就炸，"验过了"永远是假话。
   这里按 vite 的同一口径补上：从 package.json 读版本号。 */
const appVersion = String(
  (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as { version?: string }).version ?? '0.0.0',
)
;(globalThis as unknown as { __APP_VERSION__: string }).__APP_VERSION__ = appVersion

// 主进程那个净化函数的真身（抽成单独文件就是为了这里能直接 import）
const { sanitizeDefaultFileName } = await import('../electron/utils/save-dialog-name.ts')

/* 交换目录必须和 PowerShell 侧（scripts/verify-session-export-package.ps1）算的是同一个：
   以前这里写的是系统临时目录，PS1 找的是 <repo>/Temp/session-export → 永远 NO ZIP FOUND。 */
const BASE = verifyTempDir('session-export')
const OUT = join(BASE, 'out')
const ARTIFACT_DIR = join(BASE, 'artifacts')

rmSync(BASE, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })
mkdirSync(ARTIFACT_DIR, { recursive: true })

// 一个真实存在于磁盘上的「产物文件」，用来验 artifacts → files/ 那条路
const artifactPath = join(ARTIFACT_DIR, 'chapter-01.md')
writeFileSync(artifactPath, '# 第一章\n\n这是一个真实存在于磁盘上的文件，用来验证产物导出。\n', 'utf-8')

// ===== 假会话 =====
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const conv = {
  id: 'conv-verify-0001',
  title: '验证：会话导出 / 斜杠与空格',   // 故意带 / 和空格，验文件名净化
  wuqiaoSessionId: 'oc-abc123',
  createdAt: Date.parse('2026-10-08T10:00:00+08:00'),
  updatedAt: Date.parse('2026-10-08T10:05:00+08:00'),
  modelId: 'gpt-5-codex',
  permissionMode: 'workspace-write',
  goal: {
    text: '把第三章的对话重写一遍，语气更硬',
    status: 'paused',
    roundsRun: 2,
    maxRounds: 20,
    createdAt: Date.parse('2026-10-08T10:01:00+08:00'),
  },
  todos: [
    { content: '读第三章', status: 'completed' },
    { content: '重写对话', status: 'in_progress' },
  ],
  stats: {
    rounds: 3, decodeTokens: 1234, decodeMs: 5600, ttftMs: 900, ttftRounds: 3,
    steps: 7, totalMs: 12000, toolMs: 3400,
    inputTokens: 40000, cachedTokens: 38000, lastInputTokens: 12000,
  },
  messages: [
    {
      id: 'm1',
      role: 'user',
      content: '帮我看下第三章的对话，太软了。',
      createdAt: Date.parse('2026-10-08T10:00:10+08:00'),
      attachments: [
        { id: 'a1', kind: 'image', name: '截图 一张.png', mime: 'image/png', size: 68, url: `data:image/png;base64,${pngBase64}` },
        { id: 'a2', kind: 'file', name: '临时文件.txt', mime: 'text/plain', size: 10, url: 'blob:http://localhost/xyz' },
      ],
    },
    {
      id: 'm2',
      role: 'assistant',
      content: '我先读一下第三章。',
      createdAt: Date.parse('2026-10-08T10:00:30+08:00'),
      thinkingContent: '应该先看现有的三章，再决定怎么改。',
      turnUsage: { input: 12000, cached: 11000, output: 320, decodeMs: 1800, ttftMs: 700 },
      toolCalls: [
        {
          id: 't1',
          toolName: 'read',
          arguments: { filePath: artifactPath },
          status: 'completed',
          result: '第一章正文……\n（这是工具的完整返回值，md 里只放摘要，json 里放全文）',
        },
      ],
      parts: [
        { k: 'think', text: '应该先看现有的三章，再决定怎么改。' },
        { k: 'tool', id: 't1' },
        { k: 'text', text: '我先读一下第三章。' },
      ],
      artifacts: [
        { type: 'file_modified', name: 'chapter-01.md', path: artifactPath },
        { type: 'tab_opened', name: '编辑器' },
      ],
    },
    {
      // 旧消息：没有 parts，走「正文 + 思考 + 工具」三段式回退
      id: 'm3',
      role: 'assistant',
      content: '改好了。',
      createdAt: Date.parse('2026-10-08T10:04:00+08:00'),
      compaction: { status: 'completed', summary: '前面在讨论第三章的语气。', beforeTokens: 90000, afterTokens: 12000 },
    },
  ],
}

// ===== 假 wuqiaoAPI =====
let writtenSize = 0
let writtenPath = ''
let lastDefaultFileName = ''
const invokeLog: string[] = []
/** 假 `session:export-zip` 的当前行为，供三个场景切换：happy / cancel / write-fail */
let mode: 'happy' | 'cancel' | 'write-fail' = 'happy'

/** 主进程新窄通道的行为：**不过目录白名单**，用户选的路径直接写 */
const saveBehavior = (targetPath: string, b64: string) => {
  if (mode === 'cancel') return { ok: false, canceled: true }
  if (mode === 'write-fail') {
    // 真实场景：用户选了一个只读位置 / 盘满了 / 另一个进程占着这个文件
    return { ok: false, error: `EACCES: permission denied, open '${targetPath}'` }
  }
  const buf = Buffer.from(b64, 'base64')
  writtenSize = buf.length
  writtenPath = targetPath
  mkdirSync(dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, buf)
  return { ok: true, path: targetPath }
}

const fakeAPI = {
  invoke: async (channel: string, ...args: unknown[]) => {
    invokeLog.push(channel)
    if (channel === 'session:export-zip') {
      const opts = args[0] as { defaultFileName?: string; base64?: string } | undefined
      lastDefaultFileName = String(opts?.defaultFileName ?? '')
      return saveBehavior(join(OUT, lastDefaultFileName || 'unnamed.zip'), String(opts?.base64 ?? ''))
    }
    if (channel === 'fs:read-file-base64') {
      const p = String(args[0])
      if (!existsSync(p)) return { success: false, content: '', error: 'ENOENT: 文件不存在' }
      return { success: true, content: readFileSync(p).toString('base64') }
    }
    // 旧的「选目录 + 写文件」两步不许再出现：
    //   dialog:select-folder / fs:write-file-binary 受 fs-controller 的目录白名单约束，
    //   用户选到桌面/下载目录会被拒 —— 那正是这次要修的问题。
    //   fs:write-file 是按 utf-8 落盘的，二进制经它必坏。
    throw new Error(`不该再走这条通道了（导出只该走 session:export-zip）: ${channel}`)
  },
  on: () => () => {},
  once: () => {},
  send: () => {},
  zoom: { setLevel: () => {}, setFactor: () => {}, getLevel: () => 0 },
  homeDir: BASE,
}

/* 桥的名字与形状跟 preload 一致：contextBridge 暴露的是 `window.wuqiaoHost`
   （invoke/on/once/send/zoom/homeDir）。
   以前这里塞的是 `window.wuqiaoAPI`（旧的 window.api 时代），现在会直接走到
   ipc-client 的 OFFLINE 替身 → 每一次 invoke 都 reject → 脚本永远第一场景就 FAIL。 */
;(globalThis as unknown as { window: unknown }).window = { wuqiaoHost: fakeAPI }

const { exportSessionZip } = await import('../src/services/session-export.ts')

// ===== 场景 1：正常保存 =====
const result = await exportSessionZip(conv as never)
console.log('场景1 exportSessionZip 返回:', JSON.stringify(result, null, 2))
console.log(`调用过的通道: ${[...new Set(invokeLog)].join(', ')}`)
console.log(`主进程收到的 defaultFileName: ${lastDefaultFileName}`)
console.log(`fs 落盘路径: ${writtenPath}`)
console.log(`写出去的 zip 字节数: ${writtenSize}`)

if (!result.ok) { console.log('E2E: FAIL —— 导出没成功'); process.exit(1) }
if (writtenSize < 300) { console.log('E2E: FAIL —— 写出去的包太小，不像话'); process.exit(1) }

// 预填文件名必须**已经**是合法的（把它再喂给主进程那个净化函数，不许再变）——
// 这里刻意不去复刻渲染侧的拼名规则，只验「名字干净」这个性质。
// 标题里那个 `/` 就是这一条的靶子：没净化的话，名字里会留着路径分隔符。
const rePurified = sanitizeDefaultFileName(lastDefaultFileName)
const nameOk = lastDefaultFileName.length > 0
  && rePurified === lastDefaultFileName
  && !/[\\/]/.test(lastDefaultFileName)
  && lastDefaultFileName.endsWith('.zip')
console.log(`预填名净化对账: 收到="${lastDefaultFileName}" 再净化一次="${rePurified}" ${nameOk ? '已是合法名' : '仍不合法 ✗'}`)
if (!nameOk) { console.log('E2E: FAIL —— defaultFileName 不合法（含路径分隔符 / 再净化会变）'); process.exit(1) }
if (!lastDefaultFileName.includes('WuQiao会话_')) { console.log('E2E: FAIL —— defaultFileName 丢了会话名前缀'); process.exit(1) }

const written = readFileSync(result.path!)
const size = statSync(result.path!).size
const head = Array.from(written.subarray(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join(' ')
console.log(`落盘文件大小: ${size} 字节（与写出去时报告的 ${writtenSize} ${size === writtenSize ? '一致' : '不一致 ✗'}）`)
console.log(`落盘文件头 4 字节: ${head}（应为 50 4b 03 04）`)
writeFileSync(join(BASE, 'result.json'), JSON.stringify({ ...result, size }, null, 2), 'utf-8')

// 把那张 data URL 附件的原始字节也落一份，给 PowerShell 侧对 sha256（验附件字节真的一模一样）
writeFileSync(join(BASE, 'expected-png.bin'), Buffer.from(pngBase64, 'base64'))
console.log(`此外写出 expected-png.bin（${Buffer.from(pngBase64, 'base64').length} 字节）供对账`)
if (size !== writtenSize || head !== '50 4b 03 04') { console.log('E2E: FAIL（场景1）'); process.exit(1) }

// ===== 场景 2：用户在保存框里取消 —— 必须 { ok:false } 且不带 error =====
mode = 'cancel'
const cancelled = await exportSessionZip(conv as never)
console.log('场景2（取消）返回:', JSON.stringify(cancelled))
const cancelOk = cancelled.ok === false && cancelled.error === undefined
if (!cancelOk) { console.log('E2E: FAIL —— 取消时不该带 error，也不该返回 ok'); process.exit(1) }

// ===== 场景 3：写盘失败 —— 必须把原因带回来 =====
mode = 'write-fail'
const failed = await exportSessionZip(conv as never)
console.log('场景3（写失败）返回:', JSON.stringify(failed))
const failOk = failed.ok === false && typeof failed.error === 'string' && failed.error.length > 0
if (!failOk) { console.log('E2E: FAIL —— 写失败必须带 error'); process.exit(1) }

console.log('E2E: PASS（三个场景都符合预期）')
