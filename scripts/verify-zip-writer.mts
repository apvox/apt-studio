/**
 * zip-writer 的真跑验证（独立脚本，不属于构建产物）
 *
 * 跑法（在仓库根目录下）：
 *   node --experimental-strip-types scripts/verify-zip-writer.mts
 *
 * 它做四件事：
 *   1. 用真实的 buildZip 打一个 zip（含中文文本、空文件、>64KB 大条目、二进制随机字节）
 *   2. 自己独立解析这个 zip（不复用生成侧的长度记账），逐条核对 CRC32 / 原始大小
 *   3. 用 node:zlib 内置的 crc32 交叉核对自写的 crc32 实现
 *   4. 解回 latin1（模拟 fs:write-file 那条路）再转回字节，确认字节一个不差
 *
 * 之后由 PowerShell 的 Expand-Archive 解一遍、对 sha256 —— 那是另一条独立路径。
 */
import { createHash } from 'node:crypto'
import { crc32 as nodeCrc32 } from 'node:zlib'
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildZip, textEntry, encodeUtf8, base64ToBytes, bytesToBase64, bytesToLatin1String, crc32 } from '../src/services/zip-writer.ts'
import { verifyTempDir } from './verify-temp-dir.mjs'

/* 交换目录与 verify-zip-expand.ps1 用同一个算式（<repo>/Temp/zip-verify）。
   以前这里写 %TEMP%\wuqiao-zip-verify、PS1 找 <repo>\Temp\zip-verify，
   解压对账那条独立验证从来没跑通过。 */
const OUT_DIR = verifyTempDir('zip-verify')

// ===== 1. 造条目 =====
const bigText = '这是一段会被写进大条目的中文。\n'.repeat(4000)      // > 64KB，越过所有 16 位长度域
const binary = new Uint8Array(1024)
for (let i = 0; i < binary.length; i++) binary[i] = (i * 37 + 11) & 0xFF

const entries = [
  textEntry('README.txt', '示例导出包\nWuQiao 版本 1.1.10\n'),
  textEntry('conversation.md', '# 会话\n\n中文标题、emoji 🎯、换行都在里面。\n'),
  textEntry('conversation.json', JSON.stringify({ hello: '世界', n: 42 }, null, 2)),
  textEntry('attachments/sample.bin', ''),                        // 空文件（CRC 应为 0）
  textEntry('files/big.txt', bigText),
  { name: 'attachments/raw.bin', bytes: binary },
  // 故意不带扩展名 / 带多个点的名字，看看 ASCII 化那条路
  textEntry('files/note.v2.final.txt', 'multi-dot name\n'),
]

const when = new Date(2026, 9, 8, 21, 30, 0)   // 2026-10-08 21:30:00 本地时间
const zipBytes = buildZip(entries, when)

mkdirSync(OUT_DIR, { recursive: true })
const zipPath = join(OUT_DIR, 'pack.zip')
writeFileSync(zipPath, zipBytes)

// 原始条目清单（给后面 Expand-Archive 对账用）
const manifest = entries.map((e) => ({
  name: e.name,
  size: e.bytes.length,
  crc32: crc32(e.bytes).toString(16).padStart(8, '0'),
  sha256: createHash('sha256').update(e.bytes).digest('hex'),
}))
writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8')
// 原名 -> 落盘名，给解压对账用（脚本里复制一份同名规则，不 import 服务的私有函数）
// 注意：`safeTitle`/`asciiEntryName` 只作用于**最后一段文件名**，目录分隔符 `/` 要原样留着
const asciiMap = entries.map((e) => {
  const slash = e.name.lastIndexOf('/')
  const dir = slash >= 0 ? e.name.slice(0, slash + 1) : ''
  const raw = slash >= 0 ? e.name.slice(slash + 1) : e.name
  const dot = raw.lastIndexOf('.')
  const base = dot > 0 ? raw.slice(0, dot) : raw
  const ext = dot > 0 ? raw.slice(dot + 1) : ''
  const safeBase = base.replace(/[^A-Za-z0-9._-]/g, '_') || 'file'
  const safeExt = ext.replace(/[^A-Za-z0-9._-]/g, '')
  return { zipped: e.name, extracted: (safeExt ? `${dir}${safeBase}.${safeExt}` : `${dir}${safeBase}`).replace(/\//g, '\\') }
})
writeFileSync(join(OUT_DIR, 'ascii-map.json'), JSON.stringify(asciiMap, null, 2), 'utf-8')

console.log(`[1] 写出 ${zipPath}  共 ${zipBytes.length} 字节 / ${entries.length} 条目`)

// ===== 2. 独立解析 =====
const buf = Buffer.from(readFileSync(zipPath))
const eocdSig = 0x06054b50
let eocd = -1
for (let i = buf.length - 22; i >= 0; i--) {
  if (buf.readUInt32LE(i) === eocdSig) { eocd = i; break }
}
if (eocd < 0) throw new Error('没找到 EOCD —— 这不是一个可解析的 zip')
const totalEntries = buf.readUInt16LE(eocd + 10)
const cdSize = buf.readUInt32LE(eocd + 12)
const cdOffset = buf.readUInt32LE(eocd + 16)
console.log(`[2] EOCD@${eocd}  条目数=${totalEntries}  中央目录 ${cdOffset}..${cdOffset + cdSize}`)

if (totalEntries !== entries.length) throw new Error(`条目数不符：头里 ${totalEntries}，实际应有 ${entries.length}`)
if (cdOffset + cdSize !== eocd) throw new Error(`中央目录没有紧贴 EOCD（${cdOffset + cdSize} vs ${eocd}）`)

let p = cdOffset
let failures = 0
for (let i = 0; i < totalEntries; i++) {
  if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`第 ${i} 项中央目录签名不对`)
  const flag = buf.readUInt16LE(p + 8)
  const method = buf.readUInt16LE(p + 10)
  const cCrc = buf.readUInt32LE(p + 16)
  const cSize = buf.readUInt32LE(p + 20)
  const uSize = buf.readUInt32LE(p + 24)
  const nameLen = buf.readUInt16LE(p + 28)
  const extraLen = buf.readUInt16LE(p + 30)
  const commentLen = buf.readUInt16LE(p + 32)
  const localOff = buf.readUInt32LE(p + 42)
  const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf-8')

  if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`「${name}」本地头签名不对`)
  const lCrc = buf.readUInt32LE(localOff + 14)
  const lSize = buf.readUInt32LE(localOff + 18)
  const lNameLen = buf.readUInt16LE(localOff + 26)
  const lExtraLen = buf.readUInt16LE(localOff + 28)
  const dataStart = localOff + 30 + lNameLen + lExtraLen
  const data = buf.subarray(dataStart, dataStart + lSize)

  const expect = manifest[i]
  const problems: string[] = []
  if (method !== 0) problems.push(`压缩方式 ${method}（应为 0=store）`)
  if (flag !== 0x0800) problems.push(`通用位标记 0x${flag.toString(16)}（应为 0x0800）`)
  if (name !== expect.name) problems.push(`名字「${name}」≠「${expect.name}」`)
  if (uSize !== expect.size) problems.push(`原始大小 ${uSize} ≠ ${expect.size}`)
  if (cSize !== expect.size) problems.push(`压缩后大小 ${cSize} ≠ ${expect.size}`)
  if (cCrc !== lCrc) problems.push(`本地头 CRC 与中央目录不一致`)
  const actualCrc = crc32(new Uint8Array(data)).toString(16).padStart(8, '0')
  if (actualCrc !== expect.crc32) problems.push(`CRC 实算 ${actualCrc} ≠ 清单 ${expect.crc32}`)
  const actualSha = createHash('sha256').update(data).digest('hex')
  if (actualSha !== expect.sha256) problems.push(`内容 sha256 不符（数据段长度 ${data.length}）`)

  if (problems.length) { failures++; console.log(`    ✗ ${name}: ${problems.join('；')}`) }
  else console.log(`    ✓ ${name.padEnd(34)} ${String(uSize).padStart(6)}B  crc=${expect.crc32}`)

  p += 46 + nameLen + extraLen + commentLen
}
console.log(`[3] 逐条核对：${totalEntries - failures}/${totalEntries} 通过`)

// ===== 3. 自写 CRC32 vs node:zlib 的 crc32 =====
let crcMismatch = 0
for (const e of entries) {
  const mine = crc32(e.bytes)
  const theirs = nodeCrc32(e.bytes) >>> 0
  if (mine !== theirs) { crcMismatch++; console.log(`    ✗ crc 不一致 ${e.name}: ${mine} vs ${theirs}`) }
}
const probe = encodeUtf8('123456789')
const probeMine = crc32(probe)
const probeTheirs = nodeCrc32(probe) >>> 0
console.log(`[4] crc32 交叉核对：${entries.length - crcMismatch}/${entries.length} 一致；` +
  `标准串 "123456789" → 0x${probeMine.toString(16)}（node 给 0x${probeTheirs.toString(16)}，` +
  `标准答案 0xcbf43926）`)

// ===== 4. latin1 往返 =====
// 注意这条**只证明 JS 字符串这一层不会丢字节**，不证明它能当传输方式用 ——
// 真正的落盘通道（fs:write-file）是按 utf-8 写的，高位字节会被编码成 2~3 字节，
// 包就坏了（实测 Expand-Archive 解不开）。所以导出走的是 base64 的 fs:write-file-binary。
// 这里顺便对一下 base64 编解码也是无损的。
const roundTrip = Buffer.from(bytesToLatin1String(zipBytes), 'latin1')
const roundTripOk = roundTrip.equals(Buffer.from(zipBytes))
const b64 = bytesToBase64(zipBytes)
const b64Back = Buffer.from(base64ToBytes(b64))
const b64Ok = b64Back.equals(Buffer.from(zipBytes))
console.log(`[5] latin1 字符串往返：${roundTripOk ? '字节完全一致' : '✗ 字节被改动了'}（${roundTrip.length} 字节）`)
console.log(`[6] base64 往返：${b64Ok ? '字节完全一致' : '✗ 字节被改动了'}（base64 ${b64.length} 字符）`)

// 清理上一轮解压目录，避免 Expand-Archive 撞到残留
rmSync(join(OUT_DIR, 'extracted'), { recursive: true, force: true })

const ok = failures === 0 && crcMismatch === 0 && roundTripOk && b64Ok && probeMine === 0xcbf43926
console.log(ok ? 'SELF-CHECK: PASS' : 'SELF-CHECK: FAIL')
process.exit(ok ? 0 : 1)
