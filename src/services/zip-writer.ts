/**
 * 无依赖 ZIP 写入器（store 模式 —— 不压缩，只打包）
 *
 * 新建，供「导出会话 ZIP」使用。
 *
 * ## 为什么不引第三方库
 * 仓库里现有的 zip 相关包全部是**解压**方向的（unzipper / extract-zip，而且是
 * electron-builder 的传递依赖），**没有可用的打包器**（没有 jszip / archiver / yazl）。
 * 会话导出是低频动作，为它引一个打包依赖不划算 —— 所以这里自己写。
 *
 * ## 为什么用 store 而不是 deflate
 * 这个模块要能在**渲染进程**里跑。渲染进程没有 node:zlib（`deflateRawSync` 拿不到），
 * 要压缩就得再塞一个纯 JS 的 deflate 实现 —— 那是几十 KB 的代码量，
 * 而省下的是 markdown / json 这类文本在大 ZIP 里的几十个百分点。
 * 会话导出包的体积本来就在几百 KB 量级，不差这个。
 * **store 的路子 CRC32 也必须自己算**，所以两条路的代码量差不多，
 * 但 store 这条没有"压缩算法写错了、文件解出来是坏的"这种失败模式。
 *
 * 代价写在导出的 README.txt 里，不藏着。
 *
 * ## 字节从哪来 / 到哪去
 * 这里只接受 `Uint8Array`。文本交给 `encodeUtf8()`（手写实现，不依赖 TextEncoder 是否可用），
 * 二进制交给调用方（渲染侧走 `fs:read-file-base64` 拿 base64，再用 base64ToBytes 解）。
 * 写进磁盘时**必须走 `fs:write-file-binary`**（base64）：字符串通道是按 utf-8 落盘的，
 * ZIP 头里那些 0x80 以上的字节会被写坏 —— 实测 Expand-Archive 解不开。
 *
 * ## 格式要点（照 PKZIP APPNOTE 的最小可用子集）
 *   本地文件头 + 数据 | 中央目录项 | 中央目录结束记录
 *   通用位标记第 11 位（0x0800）声明文件名是 UTF-8 —— 这样中文附件名才不会被解成乱码。
 */

/** 一个要打进包里的条目 */
export interface ZipEntry {
  /** 包内路径（用正斜杠分隔，例如 `attachments/图.png`） */
  name: string
  /** 原始字节 —— 未经压缩 */
  bytes: Uint8Array
}

// ===== CRC32 =====

/** CRC32 查表（IEEE 802.3 多项式 0xEDB88320）—— 第一次用到时构建一次 */
let crcTable: Uint32Array | null = null

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  crcTable = table
  return table
}

/** 算一段字节的 CRC32（返回无符号 32 位整数） */
export function crc32(bytes: Uint8Array): number {
  const table = getCrcTable()
  let c = 0xFFFFFFFF
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)
  }
  return (c ^ 0xFFFFFFFF) >>> 0
}

// ===== 字节工具 =====

/** 字符串转 UTF-8 字节（手写 —— 不假设运行环境一定有 TextEncoder） */
export function encodeUtf8(str: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    // 代理对：合成成一个码点再编码（否则 emoji 会编码成两个非法码元）
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        code = ((code - 0xD800) << 10) + (next - 0xDC00) + 0x10000
        i++
      }
    }
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F))
    } else if (code < 0x10000) {
      out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F))
    } else {
      out.push(
        0xF0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3F),
        0x80 | ((code >> 6) & 0x3F),
        0x80 | (code & 0x3F),
      )
    }
  }
  return new Uint8Array(out)
}

/** 文本条目（内部转 UTF-8） */
export function textEntry(name: string, text: string): ZipEntry {
  return { name, bytes: encodeUtf8(text) }
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * base64 转字节。
 * 不用 `atob` —— 它在渲染进程里确实有，但在 node 里要靠 Buffer，
 * 而 node 24 的 Buffer 又是 Uint8Array 的子类，两条路混着写很容易出「拿到的不是字节」这类错。
 * 自己解一遍，行为在哪都一致。
 */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let outPos = 0
  let buffer = 0
  let bits = 0
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '=') break
    const val = B64_ALPHABET.indexOf(ch)
    if (val < 0) continue          // 跳过非法字符，不炸
    buffer = (buffer << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[outPos++] = (buffer >> bits) & 0xFF
    }
  }
  return out.subarray(0, outPos)
}

// ===== ZIP 组装 =====

interface PreparedEntry {
  /** 已经是 UTF-8 字节的包内路径 */
  nameBytes: Uint8Array
  bytes: Uint8Array
  crc: number
}

/** 把 MS-DOS 时间/日期字段算出来（ZIP 头用的老格式，1980 年起算） */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = date.getFullYear()
  // 早于 1980 的时间在 DOS 格式里表达不了，夹到 1980-01-01
  const dosYear = year < 1980 ? 0 : year - 1980
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1F)
  const dateField =
    (dosYear << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate()
  return { time: time & 0xFFFF, date: dateField & 0xFFFF }
}

/**
 * 组装 ZIP 字节。
 *
 * @param entries 要打包的条目（顺序即包内顺序）
 * @param when    时间戳（写进 DOS 头，也决定解压出来的修改时间）
 */
export function buildZip(entries: ZipEntry[], when: Date = new Date()): Uint8Array {
  const { time: dosTime, date: dosDate } = dosDateTime(when)

  const prepared: PreparedEntry[] = entries.map((e) => ({
    nameBytes: encodeUtf8(e.name),
    bytes: e.bytes,
    crc: crc32(e.bytes),
  }))

  // 先算总长度：每个条目 = 本地头 30 + 名字 + 数据
  let total = 0
  for (const p of prepared) {
    total += 30 + p.nameBytes.length + p.bytes.length
  }
  // 中央目录：每项 46 + 名字；末尾 EOCD 22
  for (const p of prepared) {
    total += 46 + p.nameBytes.length
  }
  total += 22

  const buf = new Uint8Array(total)
  const view = new DataView(buf.buffer)
  let off = 0

  /** 小端写 16 位 */
  const u16 = (v: number) => { view.setUint16(off, v & 0xFFFF, true); off += 2 }
  /** 小端写 32 位 */
  const u32 = (v: number) => { view.setUint32(off, v >>> 0, true); off += 4 }
  const raw = (b: Uint8Array) => { buf.set(b, off); off += b.length }

  const offsets: number[] = []

  // ---- 本地文件头 + 数据 ----
  for (const p of prepared) {
    offsets.push(off)
    u32(0x04034B50)          // 本地文件头签名
    u16(20)                  // 解压所需版本 2.0
    u16(0x0800)              // 通用位标记：文件名是 UTF-8
    u16(0)                   // 压缩方式 0 = store（不压缩）
    u16(dosTime)
    u16(dosDate)
    u32(p.crc)
    u32(p.bytes.length)      // 压缩后大小（store 模式下与原始大小相同）
    u32(p.bytes.length)      // 原始大小
    u16(p.nameBytes.length)
    u16(0)                   // 扩展字段长度
    raw(p.nameBytes)
    raw(p.bytes)
  }

  // ---- 中央目录 ----
  const centralStart = off
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]
    u32(0x02014B50)          // 中央目录项签名
    u16(20)                  // 创建者版本
    u16(20)                  // 解压所需版本
    u16(0x0800)              // 通用位标记：UTF-8
    u16(0)                   // 压缩方式
    u16(dosTime)
    u16(dosDate)
    u32(p.crc)
    u32(p.bytes.length)
    u32(p.bytes.length)
    u16(p.nameBytes.length)
    u16(0)                   // 扩展字段长度
    u16(0)                   // 注释长度
    u16(0)                   // 起始磁盘号
    u16(0)                   // 内部属性
    u32(0)                   // 外部属性（0 —— 不声明 unix 权限位，跨平台最省事）
    u32(offsets[i])          // 本地头偏移
    raw(p.nameBytes)
  }
  const centralSize = off - centralStart

  // ---- 中央目录结束记录 ----
  u32(0x06054B50)
  u16(0)                     // 本磁盘号
  u16(0)                     // 中央目录起始磁盘号
  u16(prepared.length)       // 本磁盘条目数
  u16(prepared.length)       // 总条目数
  u32(centralSize)
  u32(centralStart)
  u16(0)                     // 注释长度

  if (off !== total) {
    // 长度算错会写出一个结构错乱的包 —— 宁可当场炸，也不要产出一个"看着像 zip"的坏文件
    throw new Error(`ZIP 组装长度对不上：预算 ${total}，实际写入 ${off}`)
  }
  return buf
}

/**
 * 字节转 base64。
 * 为什么不能用 latin1 字符串走字符串通道：`fs:write-file` 是按 **utf-8** 写盘的，
 *   而 ZIP 头里的压缩方式、CRC32、大小这些字段本来就带 0x80 以上的字节 ——
 *   一个码元会被写成 2~3 字节，落到盘上就是**坏包**（实测 Expand-Archive 解不开）。
 *   所以二进制必须走 base64（纯 ASCII），由主进程解回字节再写。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63]
      + B64_ALPHABET[(n >> 6) & 63] + B64_ALPHABET[n & 63]
  }
  const rest = bytes.length - i
  if (rest === 1) {
    const n = bytes[i] << 16
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63] + '=='
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8)
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63]
      + B64_ALPHABET[(n >> 6) & 63] + '='
  }
  return out
}

/**
 * 字节按 latin1 还原成字符串（每个码元就是一个字节）。
 *
 * **导出功能不走这条路**（走 base64）—— 字符串这一层本身是无损的，
 * 但落盘通道 `fs:write-file` 按 utf-8 编码，高位字节会被写成 2~3 字节，包就坏了。
 * 保留这个函数是给验证脚本当反例用的（verify-zip-writer.mts 的第 5 步）。
 */
export function bytesToLatin1String(bytes: Uint8Array): string {
  let out = ''
  const CHUNK = 8192
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length)
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, end)) as unknown as number[])
  }
  return out
}

