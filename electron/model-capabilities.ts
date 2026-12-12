/**
 * 模型能力解析（主进程）
 *
 * 为什么要有这一层：
 *   models.json 只存用户填的模型信息；contextWindow / maxTokens 是可选字段。
 *   但 wuqiao 自己有一份完整的 models.dev 目录缓存（~/.cache/wuqiao/models.json），
 *   里面每个模型都带 limit.context / limit.output。以前这两份数据互不相通：
 *     · 用户在设置里没填窗口 → UI 不显示占比、自动压缩永远不触发
 *     · wuqiao 生成的 provider 没有 model.limit → 引擎也不知道窗口
 *   Gemini 就是这个状态：目录里有 1,048,576 / 65,536，models.json 里却是空的。
 *
 * 做法：
 *   读 wuqiao 的本地目录缓存，按模型名归一化后建索引。只取**目录里真实声明的**
 *   limit，不猜、不写死表。显式写在 models.json 里的值优先。
 *
 * 注意：
 *   · 这是主进程模块（依赖 fs），不要从 renderer 直接 import。
 *   · 目录缓存缺失/损坏时返回空，调用方继续按“未声明”处理，不阻塞启动。
 */
import { readFileSync, statSync } from 'fs'
import os from 'os'
import path from 'path'

export interface ModelCapabilityHint {
  contextWindow?: number
  outputLimit?: number
}

interface CatalogModel {
  id?: string
  canonical_model_id?: string
  limit?: { context?: number; output?: number }
}

interface CatalogProvider {
  models?: Record<string, CatalogModel>
}

interface Bucket {
  contexts: number[]
  outputs: number[]
}

interface CatalogIndex {
  mtimeMs: number
  byName: Map<string, Bucket>
}

let cachedIndex: CatalogIndex | null = null
let failedMtimeMs: number | null = null

function positiveInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined
}

/** 模型名归一化：去掉 provider 前缀、~ 前缀和多余符号，保留模型本身的点/横线。 */
function normalizeModelName(raw: string | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^~/, '')
    .replace(/^.*\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function catalogPath(): string {
  return path.join(os.homedir(), '.cache', 'wuqiao', 'models.json')
}

function addBucket(map: Map<string, Bucket>, key: string | undefined, context: number, output: number) {
  const k = normalizeModelName(key)
  if (!k) return
  let bucket = map.get(k)
  if (!bucket) {
    bucket = { contexts: [], outputs: [] }
    map.set(k, bucket)
  }
  bucket.contexts.push(context)
  bucket.outputs.push(output)
}

function buildIndex(): CatalogIndex | null {
  const p = catalogPath()
  let mtimeMs = 0
  try {
    mtimeMs = statSync(p).mtimeMs
  } catch {
    return null
  }
  if (cachedIndex && cachedIndex.mtimeMs === mtimeMs) return cachedIndex
  if (failedMtimeMs === mtimeMs) return null

  try {
    const root = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, CatalogProvider>
    const byName = new Map<string, Bucket>()
    for (const provider of Object.values(root)) {
      if (!provider || typeof provider !== 'object' || !provider.models) continue
      for (const [modelKey, model] of Object.entries(provider.models)) {
        if (!model || typeof model !== 'object') continue
        const context = positiveInt(model.limit?.context)
        const output = positiveInt(model.limit?.output)
        if (!context || !output) continue
        // 同一模型在不同中转商下可能重复；所有别名都指向同一个 bucket。
        addBucket(byName, modelKey, context, output)
        addBucket(byName, model.id, context, output)
        addBucket(byName, model.canonical_model_id, context, output)
      }
    }
    cachedIndex = { mtimeMs, byName }
    failedMtimeMs = null
    return cachedIndex
  } catch (e) {
    failedMtimeMs = mtimeMs
    console.warn('[model-capabilities] 读取 wuqiao 模型目录失败（按未声明处理）:', e)
    return null
  }
}

/**
 * 目录里同名模型可能来自多家中转商，窗口不一定一致（Gemini 有 17 家写 1,048,576，
 * 1 家写 1,000,000；DeepSeek 的 5 条甚至分成 1M/128K 两派）。
 * 取“绝对多数”必须 ≥ 2/3，否则视为目录不足以判定，留空。
 * 这样 Gemini 能拿到 1,048,576；DeepSeek 这种分裂的不会被随便补一个。
 */
function dominant(values: number[]): number | undefined {
  if (!values.length) return undefined
  const counts = new Map<number, number>()
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  let best: number | undefined
  let bestCount = 0
  for (const [v, c] of counts) {
    if (c > bestCount || (c === bestCount && (best === undefined || v > best))) {
      best = v
      bestCount = c
    }
  }
  return best !== undefined && bestCount * 3 >= values.length * 2 ? best : undefined
}

function resolveCatalogValues(bucket: Bucket | undefined): { contextWindow?: number; outputLimit?: number } {
  if (!bucket) return {}
  return {
    contextWindow: dominant(bucket.contexts),
    outputLimit: dominant(bucket.outputs),
  }
}

/**
 * 解析一个模型的能力。显式声明优先；否则从 wuqiao 的 models.dev 缓存按模型名取。
 * 找不到就留空，绝不补一个编出来的分母。
 */
export function resolveModelCapabilities(model: {
  modelName?: string
  contextWindow?: number
  maxTokens?: number
}): ModelCapabilityHint {
  const explicitContext = positiveInt(model.contextWindow)
  const explicitOutput = positiveInt(model.maxTokens)
  if (explicitContext && explicitOutput) {
    return { contextWindow: explicitContext, outputLimit: explicitOutput }
  }

  const index = buildIndex()
  const bucket = index?.byName.get(normalizeModelName(model.modelName))
  const fromCatalog = resolveCatalogValues(bucket)
  // 用户没填 context 时才用目录；用户填了 context、没填 maxTokens 时也不擅自补 output——
  // 目录里的 output 可能来自另一家中转商，补错了比空着更糟。
  const contextWindow = explicitContext ?? fromCatalog.contextWindow
  const outputLimit = explicitOutput ?? (explicitContext ? undefined : fromCatalog.outputLimit)
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(outputLimit ? { outputLimit } : {}),
  }
}
