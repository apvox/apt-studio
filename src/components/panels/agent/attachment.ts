/**
 * attachment —— 输入框附件的类型与装载
 *
 * 附件条的形态约定：
 *   · 草稿附件栏：图片与通用文件**同一条不换行的横向栏**，**所有条目 64px 高**
 *     （图片 = 64px 方形缩略图；通用文件 = **240px 宽**的卡片，16px 圆角、
 *      文档图标、文件名，以及**大写扩展名 + 字节大小**）
 *   · 溢出时**边缘箭头翻页，滚动条保持隐藏**；新增条目会滚到栏尾
 *   · 移除按钮**悬停或键盘聚焦时出现，在触摸设备上保持可见**
 *   · 消息里：仅一张图且无其他附件 → **长边 240px，宽高比钳制在 [0.25, 4]，从不放大**；
 *     多个附件 → 每张 **64px 方块**，与 240×64 的文件卡同排
 *   · 灯箱：Escape / 点遮罩 / 关闭按钮都能关，**并把焦点还给打开者**
 *
 * 发送侧**已核过 wuqiao SDK 的原文**（`FilePartInput`）：
 *   `{ type:'file', mime, filename?, url }`，`url` 收 `data:` URL。
 *   所以这里产出的形状必须对得上 —— 见 `toOutgoing()`。
 *
 * **一处有意的取舍**：附件不走上传流程（没有传输层、字节进度、失败重试）。
 *   WuQiao 是**本地选文件直接读**（`fs:read-file-base64`），
 *   读盘是毫秒级的，**没有"上传中"这个阶段**。
 *   所以 spinner / 不定态进度条 / 重试这些**不做** —— 不是漏了，是**这个形态下不存在**。
 *   真失败（文件被锁、太大）会当场报错，那才是该显示错误的时刻。
 */
import { host } from '../../../services/ipc-client'
import type { OutgoingAttachment } from '../../../services/wuqiao-client'

export interface Attachment {
  /** 本地唯一 id（移除/去重/React key 都用它） */
  id: string
  kind: 'image' | 'file'
  /** 文件名（含扩展名） */
  name: string
  mime: string
  /** 字节数 */
  size: number
  /** `data:<mime>;base64,...` —— 直接能喂给 wuqiao 的 FilePartInput.url */
  url: string
  /**
   * 缩略图（`data:image/jpeg;base64,...`，最长边 480px）。
   *
   * 为什么有它：消息里的 `url` 是一整条 base64 原图，一条消息几 MB。
   * 会话历史要反复写 localStorage，原图会把写入量放大到不可接受、还会顶爆配额。
   * 落盘时大图换成它，读回来仍看得见"当时发的是哪张图"；要看原图重新拖进来即可。
   */
  thumb?: string
  /** 来源本地路径（用于去重；不上传，只是本地记账） */
  path: string
}

/** 扩展名 → mime。**只列常见的**，认不出就 application/octet-stream（不猜成图片） */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  json: 'application/json', csv: 'text/csv', html: 'text/html',
  js: 'text/javascript', ts: 'text/typescript', py: 'text/x-python',
  zip: 'application/zip',
}

/** 从文件名取扩展名（小写，不带点） */
export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name)
  return m ? m[1].toLowerCase() : ''
}

/**
 * 从文件名推 mime。
 * **认不出就 application/octet-stream** —— 绝不"看起来像图片就当图片"
 *   （一个没有扩展名的文件被当成 image/png 送出去，引擎那边会炸）。
 *   这条和"认不出退出码就不显示"、"不能确知就不显示红点"是同一条原则。
 */
function mimeOf(name: string): string {
  return MIME_BY_EXT[extOf(name)] || 'application/octet-stream'
}

/** 是不是图片（**按 mime 判**，不按文件名里有没有"图"字） */
function isImageMime(mime: string): boolean {
  return mime.startsWith('image/')
}

/** 字节数 → 人读（文件卡要显示字节大小） */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** 路径取文件名（Windows/Unix 都吃） */
function baseName(p: string): string {
  return p.split(/[/\\]/).filter(Boolean).pop() || p
}

let seq = 0
function nextId(): string {
  seq += 1
  return `att-${Date.now().toString(36)}-${seq}`
}

/**
 * 生成缩略图（只给图片；失败就返回 undefined，不影响附件本身）。
 *
 * 走 `<img>` + canvas 而不是 createImageBitmap：SVG / 少见编码在个别版本上
 * createImageBitmap 直接拒绝，而 `<img>` 这些都能解。
 */
const THUMB_MAX_EDGE = 480
const THUMB_QUALITY = 0.72

async function makeThumb(dataUrl: string): Promise<string | undefined> {
  try {
    if (typeof document === 'undefined') return undefined
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = dataUrl
    })
    const width = img.naturalWidth || img.width
    const height = img.naturalHeight || img.height
    if (!width || !height) return undefined
    const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    // JPEG 没有透明通道：先铺白，否则 PNG 的透明区域会变成黑块
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', THUMB_QUALITY)
  } catch {
    return undefined
  }
}

/**
 * 从本地路径装载一个附件。
 *
 * 读的是 **base64**（走已有的 `fs:read-file-base64`），再拼成 data URL。
 * 拼 data URL 时**用推出来的 mime**，不是随便写一个 —— 引擎靠它解释这段 base64。
 *
 * @returns 成功返回 Attachment；读不到返回 null（**不抛**，让调用方决定怎么提示）
 */
async function loadAttachment(filePath: string): Promise<Attachment | null> {
  const name = baseName(filePath)
  const mime = mimeOf(name)
  try {
    // IPC 的返回形状是**核过的**（`ipc-channels.ts:116`）：
    //    `{ success: boolean; content: string; error?: string }`
    //    —— 所以必须看 `success`，不能只看 content 在不在
    //    （读失败时 content 可能是空串，那就分不清"空文件"和"读挂了"）。
    const res = await host.invoke('fs:read-file-base64', filePath)
    const r = res as { success?: boolean; content?: string } | null
    if (!r?.success || typeof r.content !== 'string') return null
    const b64 = r.content
    const isImage = isImageMime(mime)
    const url = `data:${mime};base64,${b64}`
    return {
      id: nextId(),
      kind: isImage ? 'image' : 'file',
      name,
      mime,
      // base64 长度 × 3/4 就是原始字节数的**近似**（去掉 padding 更准，但够用）
      size: Math.floor((b64.length * 3) / 4),
      url,
      // 原图给当前会话用（能喂引擎、能看大图），缩略图只是"落盘时替身"
      thumb: isImage ? await makeThumb(url) : undefined,
      path: filePath,
    }
  } catch {
    return null
  }
}

/**
 * 批量装载（选择多个文件时用）。
 * **同一路径只留一个** —— 选两次同一张图不该出现两个条目（去重按 path）。
 */
export async function loadAttachments(paths: string[], existing: Attachment[] = []): Promise<Attachment[]> {
  const seen = new Set(existing.map(a => a.path))
  const out: Attachment[] = []
  for (const p of paths) {
    if (seen.has(p)) continue
    seen.add(p)
    const a = await loadAttachment(p)
    if (a) out.push(a)
  }
  return out
}

/** 转成 wuqiao 的 `FilePartInput` 形状（**字段名照 SDK 原文**，不另起名字） */
export function toOutgoing(list: Attachment[]): OutgoingAttachment[] {
  return list.map(a => ({ mime: a.mime, filename: a.name, url: a.url }))
}
