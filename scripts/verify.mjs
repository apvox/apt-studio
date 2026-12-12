#!/usr/bin/env node
/**
 * verify —— 一条命令跑完全部门。
 *
 * 为什么要有这个东西：以前每个门都是一条独立命令（tsc / vitest / check:ipc /
 * check:css / check:corpus），跑的人记不全，于是"我验过了"实际只验了其中的两条。
 * 门的价值在于**漏一个就红**，所以必须收进一个退出码。
 *
 * 用法：
 *   node scripts/verify.mjs          全部门（见下方 steps：tsc + vitest + corpus + publish + release + ipc + css + wiring + selfcheck + timeline + prompts + eslint）
 *   node scripts/verify.mjs --fast   提交前用的几条（tsc + vitest + corpus + publish + release）
 *
 * 补的两门（报告里"门是假的"那一组）：
 *   · eslint：仓库有 react-hooks 规则（真问题：条件调用 hook、依赖写错），
 *     但 CI 从来没跑过它，78 条警告攒着——所以**先钉住水位**：条数涨了就红。
 *     清完再收到 0（见 scripts/.eslint-baseline.json）。
 *   · prompts --audit：以前只跑 `--check`（副本同步），L0 的条文内容没人验，
 *     `【常识自检】` 改名成 `【现实成立】` 之后断言表还停在旧名字，永远红/永远没人跑。
 *     现在内容和同步各一条。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fast = process.argv.includes('--fast')
const node = process.execPath

/**
 * lint 水位线（scripts/.eslint-baseline.json）。
 *
 * 为什么不是 `--max-warnings 0`：仓库现存 78 条（大多是 hooks 依赖写法与
 * `set-state-in-effect` 的历史遗留），一次清完会把这次提交变成"顺手大改"。
 * 水位线的意思是：**不能更多**。修掉几条就把水位下调几条，清完把文件删掉、
 * 改成 0 —— 这样"新警告"永远进不来，旧债只能减不能增。
 */
function lintBaseline() {
  const file = path.join(root, 'scripts', '.eslint-baseline.json')
  try {
    const n = JSON.parse(fs.readFileSync(file, 'utf8')).maxWarnings
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/** 仓库内的脚本一律用 node 直接跑，不依赖 node_modules/.bin 里的壳（那层壳是平台相关的） */
function nodeStep(name, relPath, args = [], env = {}) {
  return { name, cmd: node, args: [path.join(root, relPath), ...args], env }
}

const steps = [
  nodeStep('tsc --noEmit', 'node_modules/typescript/lib/tsc.js', ['--noEmit']),
  nodeStep('vitest run', 'node_modules/vitest/vitest.mjs', ['run']),
  /* 他人小说正文扫描纳入）：以前只有打包和手动命令会跑，
     于是"提交前验过"实际漏了这一门。扫 electron/ 是因为正文也可能被塞进主进程资源。
     放在 fast 里也跑：它只走路目录，几百毫秒。 */
  nodeStep('check:corpus', 'scripts/check-corpus.cjs'),
  /* 发布面：跟踪清单里一旦混进私有技能/语料/旧产物，网页拖拽上传就会直接公开。
     它查 `git ls-files`，不查工作区，所以本机保留私有目录不会被误判。 */
  nodeStep('check:publish', 'scripts/check-publish-surface.cjs'),
  /* 发版元数据纳入）：版本号 / 安装包名 / 发布页标题 / README 安装步骤
     四处写的必须是同一个版本。改 package.json 升级版本却忘了改发布页，
     不会报任何错，只会在发布页留下上一个版本的名字。 */
  nodeStep('check:release', 'scripts/check-release.cjs'),
  ...(fast
    ? []
    : [
        nodeStep('check:ipc', 'scripts/check-ipc-channels.cjs'),
        nodeStep('check:css', 'scripts/check-css-health.cjs'),
        nodeStep('audit-wiring', 'scripts/audit-wiring.cjs'),
        nodeStep('selfcheck', 'scripts/selfcheck.cjs'),
        nodeStep('test-timeline-atomic', 'scripts/test-timeline-atomic.cjs'),
        nodeStep('prompts:check', 'scripts/prompts.mjs', ['--check']),
        nodeStep('prompts:audit', 'scripts/prompts.mjs', ['--audit']),
        /* eslint 走 CLI 的官方入口（与 npx eslint 同一条路径），不自己拼规则 */
        nodeStep('eslint', 'node_modules/eslint/bin/eslint.js', [
          '.',
          '--max-warnings',
          String(lintBaseline()),
        ]),
      ]),
]

const results = []
const startedAll = Date.now()

for (const step of steps) {
  console.log(`\n=== ${step.name} ===`)
  const t0 = Date.now()
  const r = spawnSync(step.cmd, step.args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...step.env },
  })
  results.push({ name: step.name, ok: r.status === 0, code: r.status, ms: Date.now() - t0 })
}

const failed = results.filter((r) => !r.ok)
console.log('\n=== 汇总 ===')
for (const r of results) {
  const mark = r.ok ? '✓' : '✗'
  console.log(`${mark} ${r.name}  ${(r.ms / 1000).toFixed(1)}s`)
}
const total = ((Date.now() - startedAll) / 1000).toFixed(1)
console.log(failed.length ? `\n✗ ${failed.length} 个门未过（共 ${total}s）` : `\n✓ 全部门通过（共 ${total}s）`)
process.exitCode = failed.length ? 1 : 0

