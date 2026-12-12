/**
 * 引擎写作工具 · 契约冒烟测试
 *
 * 覆盖对象：tools/ 下进入原生引擎的全部工具（24 个，novel_name 按 TOOL_SKIP 排除）。
 *
 * 做法与生产构建 scripts/build-engine-tools.mjs 同一套 esbuild 参数，只把 outfile
 * 换到 os.tmpdir() 下 mkdtemp 的临时目录；加载方式与 electron/engine/tools/runtime.ts
 * 一致（default 优先，缺失则在命名导出里找带 execute 的那个）。
 *
 * 断言口径（每个工具）：
 *  1. 打包产物能被加载、工具定义能解析到；
 *  2. description 是非空字符串；
 *  3. args 是对象；zod 形状（args.safeParse 为函数）与否单独记录；
 *  4. execute 是函数；
 *  5. args.safeParse({}) 不抛异常，返回 { success: boolean }。
 *
 * 已知由运行时兜底的两类形态偏差（不算崩，但打印出来供复核）：
 *  - novel_review 是命名导出（runtime.ts 有 Object.values 回退）；
 *  - novel_deconstruct / novel_scan_rank 的 args 是 JSON Schema 字段表，不是 zod 实例。
 *
 * 临时目录在 beforeAll 建一次、afterAll 清掉，仓库内不留产物。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listEngineTools } from '../../../../../scripts/engine-tool-list.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../../../..')
const toolsDir = path.join(root, 'resources-extra', 'config', 'wuqiao', 'tools')

/** 与 scripts/build-engine-tools.mjs 对齐的硬断言：25 个 .ts 去掉 novel_name = 24。 */
const EXPECTED_TOOL_COUNT = 24

const EXTERNAL = [
  './novel-core.js',
  './novel-metrics.js',
  'electron',
  'better-sqlite3',
  '@lancedb/lancedb',
  'node-pty',
] as const

interface ToolRecord {
  name: string
  outfile: string
  buildError: string | null
  loadError: string | null
  exportKind: 'default' | 'named' | 'none'
  /** 工具定义本体（解析后的 def），未解析到为 null。 */
  def: any
  /** issues：硬伤（打包失败 / 定义缺失 / description 缺失 / execute 缺失 / 空参校验抛异常）。 */
  issues: string[]
  /** deviations：运行时已兜底的形态偏差（非 zod、命名导出）。 */
  deviations: string[]
  isZod: boolean
  emptySuccess: boolean | null
  emptyThrew: string | null
}

let tmpDir: string | null = null
/** 收集期就需要名单来生成用例；listEngineTools 只是 readdirSync，无副作用。 */
const toolNames: string[] = listEngineTools(toolsDir)
let records: ToolRecord[] = []
const recordsByName = new Map<string, ToolRecord>()

/** 把 esbuild 报错原文完整留下，不吞。 */
function formatBuildError(err: unknown): string {
  if (err instanceof Error) {
    const detail = (err as any).errors
    if (Array.isArray(detail) && detail.length > 0) {
      return `${err.message}\n${JSON.stringify(detail, null, 2)}`
    }
    return err.message
  }
  return String(err)
}

beforeAll(async () => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'wuqiao-tools-contract-'))

  /* 与生产构建一致：novel-core.js / novel-metrics.js 及 baselines 目录放在产物旁边，
     否则产物顶层 require('./novel-core.js') 在临时目录里解析不到。 */
  for (const sidecar of ['novel-core.js', 'novel-metrics.js']) {
    const src = path.join(toolsDir, sidecar)
    if (existsSync(src)) cpSync(src, path.join(tmpDir, sidecar))
  }
  for (const dir of ['baselines', 'corpus']) {
    const src = path.join(toolsDir, dir)
    if (existsSync(src)) cpSync(src, path.join(tmpDir, dir), { recursive: true })
  }

  records = []
  recordsByName.clear()
  const requireFromTest = createRequire(import.meta.url)

  for (const name of toolNames) {
    const outfile = path.join(tmpDir, `${name}.cjs`)
    const record: ToolRecord = {
      name,
      outfile,
      buildError: null,
      loadError: null,
      exportKind: 'none',
      def: null,
      issues: [],
      deviations: [],
      isZod: false,
      emptySuccess: null,
      emptyThrew: null,
    }

    try {
      await build({
        entryPoints: [path.join(toolsDir, `${name}.ts`)],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        sourcemap: false,
        logLevel: 'silent',
        absWorkingDir: root,
        
        define: { 'import.meta.url': '__filename' },
        external: [...EXTERNAL],
      })
    } catch (err) {
      record.buildError = formatBuildError(err)
      record.issues.push(`打包失败：${record.buildError}`)
      records.push(record)
      continue
    }

    try {
      const mod: any = requireFromTest(outfile)
      // 与 runtime.ts 同一回退：default 优先，否则取第一个带 execute 的命名导出。
      let def = mod?.default
      if (def && typeof def.execute === 'function') {
        record.exportKind = 'default'
      } else {
        const fallback = Object.values(mod || {}).find(
          (v: any) => v && typeof v.execute === 'function',
        )
        if (fallback) {
          def = fallback
          record.exportKind = 'named'
          record.deviations.push('命名导出（运行时按 Object.values 回退）')
        }
      }
      record.def = def ?? null
    } catch (err) {
      record.loadError = formatBuildError(err)
      record.issues.push(`加载产物失败：${record.loadError}`)
      records.push(record)
      continue
    }

    records.push(record)
  }

  for (const r of records) recordsByName.set(r.name, r)
}, 120_000)

afterAll(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
  tmpDir = null
})

describe('engine-tools 契约冒烟', { testTimeout: 60_000 }, () => {
  it('引擎工具名单恰好 24 个（与 TOOL_SKIP 排除口径一致）', () => {
    expect(toolNames, `名单：${toolNames.join(', ')}`).toHaveLength(EXPECTED_TOOL_COUNT)
  })

  for (const name of toolNames) {
    describe(name, () => {
      const record = (): ToolRecord => recordsByName.get(name) as ToolRecord

      it('产物打包成功（esbuild 错误原文保留在 issues 里）', () => {
        expect(record().buildError, record().issues.join('\n')).toBeNull()
      })

      it('产物可加载、工具定义解析得到', () => {
        expect(record().loadError, record().issues.join('\n')).toBeNull()
        expect(record().def, '工具定义缺失（无 default，也无带 execute 的命名导出）').not.toBeNull()
      })

      it('description 是非空字符串', () => {
        const desc = record().def?.description
        expect(typeof desc === 'string' && desc.trim().length > 0, `description=${String(desc)}`).toBe(true)
      })

      it('args 是对象；execute 是函数', () => {
        const args = record().def?.args
        expect(args, 'args 缺失').not.toBeNull()
        expect(typeof args === 'object' && !Array.isArray(args), 'args 不是对象').toBe(true)
        expect(typeof record().def?.execute, 'execute 不是函数').toBe('function')
      })

      it('args.safeParse({}) 不抛异常并返回 { success: boolean }', () => {
        const rec = record()
        const args = rec.def?.args
        rec.isZod = typeof args?.safeParse === 'function'
        if (!rec.isZod) {
          rec.deviations.push('args 不是 zod（JSON Schema 字段表，运行时按 Type.Unsafe 兜底）')
          return
        }
        let result: any
        try {
          result = args.safeParse({})
        } catch (err) {
          rec.emptyThrew = formatBuildError(err)
          rec.issues.push(`safeParse({}) 抛异常：${rec.emptyThrew}`)
          throw err
        }
        expect(result).toBeTruthy()
        expect(typeof result.success).toBe('boolean')
        rec.emptySuccess = result.success
      })
    })
  }

  it('汇总：硬伤清单为空，并打印空参数分组供人工复核', () => {
    const rejectsEmpty = records.filter((r) => r.emptySuccess === false).map((r) => r.name)
    const acceptsEmpty = records.filter((r) => r.emptySuccess === true).map((r) => r.name)
    const nonZod = records.filter((r) => !r.isZod && !r.buildError && !r.loadError).map((r) => r.name)
    const namedExports = records.filter((r) => r.exportKind === 'named').map((r) => r.name)
    const hardIssues = records.filter((r) => r.issues.length > 0)

    console.log(`\n[tools-contract] 工具名单（${records.length}）：${toolNames.join(', ')}`)
    console.log(`[tools-contract] 拒绝空参数（存在必填字段，success=false）：${rejectsEmpty.join(', ') || '（无）'}`)
    console.log(`[tools-contract] 接受空参数（全可选，待人工复核）：${acceptsEmpty.join(', ') || '（无）'}`)
    console.log(`[tools-contract] 非 zod schema：${nonZod.join(', ') || '（无）'}`)
    console.log(`[tools-contract] 命名导出：${namedExports.join(', ') || '（无）'}`)
    if (hardIssues.length) {
      for (const r of hardIssues) {
        console.error(`[tools-contract] 真问题 · ${r.name}：\n  ${r.issues.join('\n  ')}`)
      }
    } else {
      console.log('[tools-contract] 真问题：无')
    }

    expect(hardIssues, `存在硬伤：${hardIssues.map((r) => r.name).join(', ')}`).toHaveLength(0)
  })
})
