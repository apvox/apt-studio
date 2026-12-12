/** 把 token 容量写成 `K` / `M`；不是整千/整百万的数值原样显示。 */
export function formatCapacity(value: number | undefined): string {
  if (!value || value <= 0) return ''
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}K`
  return String(value)
}

/** 读取 `256K` / `1.5M` / 纯数字；读不出就返回 undefined，不猜。 */
export function parseCapacity(text: string): number | undefined {
  const trimmed = text.trim().toUpperCase()
  if (!trimmed) return undefined
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*([KM]?)$/)
  if (!match) return undefined
  const base = Number(match[1])
  if (!Number.isFinite(base)) return undefined
  const multiplier = match[2] === 'M' ? 1_000_000 : match[2] === 'K' ? 1_000 : 1
  const value = Math.round(base * multiplier)
  return value > 0 ? value : undefined
}
