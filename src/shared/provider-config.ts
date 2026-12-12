import type { ModelConfigFile, ModelProfile, ProviderConfig } from './ipc-channels'

/**
 * 模型配置的分组与迁移。
 *
 * models.json 兼容两种形状：平铺的 ModelProfile[]，或
 * { version, providers, models } 对象。读到数组时补出 providerId 与 providers，
 * 下一次保存写成对象。
 */

export function newConfigId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  // 只为极老的运行环境兜底；正常 Node / Chromium 都走 randomUUID
  return `cfg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 分组键：自定义名优先，其次「主机#密钥指纹」；密钥为空时用 nokey。 */
export function providerGroupKey(
  value: Pick<ProviderConfig, 'providerLabel' | 'provider' | 'baseUrl' | 'apiKey'>,
): string {
  const host = (() => {
    try { return new URL(value.baseUrl || '').host } catch { return '' }
  })()
  const fp = (value.apiKey || '').slice(-6) || 'nokey'
  return (value.providerLabel || `${host || value.provider || '未命名'}#${fp}`).trim()
}

/** 从一条模型补出提供商实体（只在旧数据迁移时使用）。 */
export function providerFromModel(model: ModelProfile, id = newConfigId()): ProviderConfig {
  return {
    id,
    provider: model.provider,
    protocol: model.protocol,
    ...(model.providerLabel ? { providerLabel: model.providerLabel } : {}),
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    purposes: model.purposes?.length ? [...model.purposes] : ['generation'],
  }
}

function normalizePurposes(value: unknown): ModelProfile['purposes'] {
  if (!Array.isArray(value)) return ['generation']
  const allowed = new Set<ModelProfile['purposes'][number]>(['generation', 'refinement', 'summary'])
  const kept = value.filter((p): p is ModelProfile['purposes'][number] => allowed.has(p as ModelProfile['purposes'][number]))
  return kept.length ? kept : ['generation']
}

function isProtocol(value: unknown): value is ModelProfile['protocol'] {
  return value === 'openai' || value === 'gemini' || value === 'local'
}

function isProviderConfig(value: unknown): value is ProviderConfig {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  return typeof p.id === 'string' && p.id.length > 0
    && typeof p.provider === 'string' && p.provider.length > 0
    && isProtocol(p.protocol)
    && typeof p.baseUrl === 'string'
    && typeof p.apiKey === 'string'
}

/**
 * 把磁盘上的任意版本收敛成 ModelConfigFile。
 * `changed=true` 表示需要回写（旧数组 / 缺 providers / 补了 providerId）。
 */
export function normalizeModelConfig(raw: unknown): { file: ModelConfigFile; changed: boolean } {
  const isArray = Array.isArray(raw)
  const object = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null
  const rawModels = isArray
    ? raw as unknown[]
    : (object && Array.isArray(object.models) ? object.models : [])
  const rawProviders = object && Array.isArray(object.providers) ? object.providers : []
  let changed = isArray || !object || object.version !== 1 || !Array.isArray(object.providers)

  const providers: ProviderConfig[] = []
  const providerIds = new Set<string>()
  for (const item of rawProviders) {
    if (!isProviderConfig(item) || providerIds.has(item.id)) {
      changed = true
      continue
    }
    const provider: ProviderConfig = {
      ...item,
      purposes: normalizePurposes(item.purposes),
      ...(item.providerLabel ? { providerLabel: item.providerLabel.trim() } : {}),
    }
    if (!provider.providerLabel) delete provider.providerLabel
    providers.push(provider)
    providerIds.add(provider.id)
  }

  const models: ModelProfile[] = []
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') {
      changed = true
      continue
    }
    const model = { ...(item as ModelProfile) }
    if (typeof model.id !== 'string' || !model.id) {
      changed = true
      continue
    }
    const existing = model.providerId
      ? providers.find(p => p.id === model.providerId)
      : undefined
    const matched = existing
      ?? providers.find(p => providerGroupKey(p) === providerGroupKey(model))
    const provider = matched ?? providerFromModel(model)
    if (!matched) {
      providers.push(provider)
      providerIds.add(provider.id)
      changed = true
    }
    if (model.providerId !== provider.id) {
      model.providerId = provider.id
      changed = true
    }
    const union = new Set([...provider.purposes, ...(model.purposes ?? [])])
    if (union.size !== provider.purposes.length) {
      provider.purposes = [...union]
      changed = true
    }
    models.push(model)
  }

  return { file: { version: 1, providers, models }, changed }
}
