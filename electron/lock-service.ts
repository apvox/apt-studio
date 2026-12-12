import { app, ipcMain } from 'electron'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { writeJsonFile } from './utils/config-utils'

// ─── 常量 ──────────────────────────────────────────────────────────────────

const LOCK_FILE = 'wuqiao-lock.json'
const ITERATIONS = 100_000
const KEYLEN = 64
const DIGEST = 'sha512'

// ─── 类型 ──────────────────────────────────────────────────────────────────

interface LockData {
  hash: string // pbkdf2 派生密钥的 hex 编码
  salt: string // 随机盐值的 hex 编码
  iterations: number
  keylen: number
}

interface LockConfig {
  /** 自动锁屏时间（分钟），0 表示关闭自动锁屏 */
  autoLockMinutes: number
}

// ─── 路径工具 ──────────────────────────────────────────────────────────────

function getLockFilePath(): string {
  return path.join(app.getPath('userData'), LOCK_FILE)
}

function getConfigFilePath(): string {
  return path.join(app.getPath('userData'), 'wuqiao-lock-config.json')
}

// ─── 文件读写 ──────────────────────────────────────────────────────────────

function readLockData(): LockData | null {
  const filePath = getLockFilePath()
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<LockData>
    /* 文件被截断/手改时不能当成"没有密码"：那会让锁屏静默失效（has-password=false），
     * 也会让 verify 在 pbkdf2 里抛 RangeError。结构不对就当作损坏，返回 null 并由
     * has-password 显式报 false，提示用户重新设置。 */
    const hash = String(raw?.hash || '')
    const salt = String(raw?.salt || '')
    const iterations = Number(raw?.iterations)
    const keylen = Number(raw?.keylen)
    if (!/^[0-9a-f]+$/i.test(hash) || !/^[0-9a-f]+$/i.test(salt)) return null
    if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 10_000_000) return null
    if (!Number.isInteger(keylen) || keylen < 16 || keylen > 256) return null
    return { hash, salt, iterations, keylen }
  } catch {
    return null
  }
}

function writeLockData(data: LockData): void {
  // 原子写：密码文件写一半时崩溃，下次启动会读成损坏 → 锁屏失效
  writeJsonFile(getLockFilePath(), data)
}

function deleteLockFile(): boolean {
  const filePath = getLockFilePath()
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
    return !fs.existsSync(filePath)
  } catch {
    return false
  }
}

function readConfig(): LockConfig {
  const filePath = getConfigFilePath()
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8')
      return JSON.parse(raw) as LockConfig
    }
  } catch { /* 解析失败则返回默认值 */ }
  return { autoLockMinutes: 5 }
}

function writeConfig(config: LockConfig): void {
  writeJsonFile(getConfigFilePath(), config)
}

// ─── 密码操作 ──────────────────────────────────────────────────────────────

/**
 * 使用 pbkdf2 派生密码哈希
 * 随机生成盐值，迭代 100000 次，sha512，64 字节输出
 */
function hashPassword(password: string): LockData {
  const salt = crypto.randomBytes(32).toString('hex')
  const hash = crypto
    .pbkdf2Sync(password, salt, ITERATIONS, KEYLEN, DIGEST)
    .toString('hex')

  return {
    hash,
    salt,
    iterations: ITERATIONS,
    keylen: KEYLEN,
  }
}

/**
 * 对照已有哈希验证密码
 */
function verifyPasswordInternal(password: string, data: LockData): boolean {
  try {
    const hash = crypto
      .pbkdf2Sync(password, data.salt, data.iterations, data.keylen, DIGEST)
      .toString('hex')
    const a = Buffer.from(hash, 'hex')
    const b = Buffer.from(String(data.hash || ''), 'hex')
    // timingSafeEqual 长度不等时直接抛 TypeError。
    //   wuqiao-lock.json 被截断/手改过（data.hash 不是合法 hex 或长度不对）就会命中，
    //   于是 lock:has-password 报 false（锁屏静默失效）、lock:verify-password 抛未捕获错误。
    //   定长常量时间比较的常规做法：长度不等时仍然做一次等长的假比较再返回 false。
    if (a.length !== b.length) {
      crypto.timingSafeEqual(a, a)
      return false
    }
    return crypto.timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/** 密码输入的唯一校验口径：非空字符串、长度有上限（避免 pbkdf2 被超长输入拖死） */
function isValidPasswordInput(password: unknown): password is string {
  return typeof password === 'string' && password.length > 0 && password.length <= 256
}

// ─── IPC 通道注册 ─────────────────────────────────────────────────────────

export function registerLockHandlers(): void {
  // 设置密码
  ipcMain.handle('lock:set-password', (_event, password: string) => {
    if (!isValidPasswordInput(password)) return { success: false, error: '密码必须是 1–256 个字符' }
    const existing = readLockData()
    if (existing) {
      return { success: false, error: '密码已存在，请使用 lock:change-password 修改密码' }
    }
    const data = hashPassword(password)
    writeLockData(data)
    return { success: true }
  })

  // 修改密码（需要旧密码验证）
  ipcMain.handle('lock:change-password', (_event, oldPassword: string, newPassword: string) => {
    if (!isValidPasswordInput(newPassword)) return { success: false, error: '新密码必须是 1–256 个字符' }
    const existing = readLockData()
    if (!existing) {
      return { success: false, error: '尚未设置密码' }
    }
    if (!verifyPasswordInternal(oldPassword, existing)) {
      return { success: false, error: '旧密码错误' }
    }
    const data = hashPassword(newPassword)
    writeLockData(data)
    return { success: true }
  })

  // 验证密码
  ipcMain.handle('lock:verify-password', (_event, password: string) => {
    if (!isValidPasswordInput(password)) return { success: false, error: '密码错误' }
    const existing = readLockData()
    if (!existing) {
      return { success: false, error: '尚未设置密码' }
    }
    const valid = verifyPasswordInternal(password, existing)
    return { success: valid, error: valid ? undefined : '密码错误' }
  })

  // 检查是否已设置密码
  ipcMain.handle('lock:has-password', () => {
    return readLockData() !== null
  })

  // 清除密码（需要旧密码验证）
  ipcMain.handle('lock:clear-password', (_event, password: string) => {
    if (!isValidPasswordInput(password)) return { success: false, error: '密码错误' }
    const existing = readLockData()
    if (!existing) {
      return { success: false, error: '尚未设置密码' }
    }
    if (!verifyPasswordInternal(password, existing)) {
      return { success: false, error: '密码错误' }
    }
    /* 删不掉就如实报失败：文件还在、锁屏照旧生效，界面不该显示「已清空」。 */
    if (!deleteLockFile()) {
      return { success: false, error: '密码文件删除失败（可能被占用或只读），锁屏仍然有效' }
    }
    return { success: true }
  })

  // 获取自动锁屏配置
  ipcMain.handle('lock:get-auto-lock-minutes', () => {
    const config = readConfig()
    return config.autoLockMinutes
  })

  // 设置自动锁屏配置
  ipcMain.handle('lock:set-auto-lock-minutes', (_event, minutes: number) => {
    const config = readConfig()
    // 验证输入：必须是有限数字，最小 0（关闭），最大 1440（24小时）
    const validMinutes = Number(minutes)
    if (!Number.isFinite(validMinutes) || validMinutes < 0 || validMinutes > 1440) {
      return { success: false, error: '自动锁屏时间必须在 0-1440 分钟之间' }
    }
    config.autoLockMinutes = Math.round(validMinutes)
    writeConfig(config)
    return { success: true }
  })

  console.log('[WuQiao Lock] 锁屏服务已注册')
}
