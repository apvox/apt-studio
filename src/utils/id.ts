/**
 * UUID v4 生成。
 *
 * 优先用平台实现（Electron/Chromium 都带 crypto.randomUUID）；
 * 平台只给 getRandomValues 时按 v4 规范自己拼；两者都没有才退回 Math.random。
 */

const UUID_BYTE_COUNT = 16
/** version 4：第 7 个字节高 4 位置 1 */
const VERSION_NIBBLE = 0x40
/** variant 10：第 9 个字节高 2 位置 10 */
const VARIANT_NIBBLE = 0x80

/** 取 16 个随机字节：优先 crypto，都不可用时才用 Math.random 兜底 */
function randomUuidBytes(): Uint8Array {
  const bytes = new Uint8Array(UUID_BYTE_COUNT)
  const c = globalThis.crypto
  if (typeof c?.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return bytes
}

/** 16 字节按 RFC 4122 拼成 8-4-4-4-12 的十六进制串 */
function bytesToUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function randomUUID(): string {
  const c = globalThis.crypto
  if (typeof c?.randomUUID === 'function') return c.randomUUID()

  const bytes = randomUuidBytes()
  bytes[6] = (bytes[6] & 0x0f) | VERSION_NIBBLE
  bytes[8] = (bytes[8] & 0x3f) | VARIANT_NIBBLE
  return bytesToUuid(bytes)
}
