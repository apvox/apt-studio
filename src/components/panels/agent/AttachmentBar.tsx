/**
 * AttachmentBar —— 输入框上方的草稿附件栏
 *
 * 形态约定：
 *   · 图片与通用文件**同一条不换行的横向栏**，**所有条目 64px 高**
 *     · 图片 = **64px 方形**缩略图
 *     · 通用文件 = **240px 宽**的卡片，**16px 圆角**、文档图标、文件名，
 *       以及**大写扩展名 + 字节大小**
 *   · **溢出时由边缘箭头翻页，滚动条保持隐藏**；新增条目会**滚动到栏尾**展示
 *   · 移除按钮**在悬停或键盘聚焦时出现**（触摸设备上保持可见）
 *   · 单击图片打开原图（灯箱 —— 这里先走"点击移除"以外的单击预览，见下）
 *
 * **不做**的（这个形态下不存在 —— 写清楚免得以后以为是漏了）：
 *   · 上传中的 spinner / 字节进度 / 首报前的不定态进度条 / 失败重试
 *     —— WuQiao 是**本地选文件直接读盘**（`fs:read-file-base64`），毫秒级，
 *        **没有"上传中"这个阶段**。真读失败会当场报错，那才是该显示错误的地方。
 *   · 拖放遮罩 —— 单独一步（要接 window 的 drag 事件），这里先不做。
 */
import { useEffect, useRef, useState } from 'react'
import { X, FileText, ChevronLeft, ChevronRight } from 'lucide-react'

import { extOf, formatBytes, type Attachment } from './attachment'

interface Props {
  items: Attachment[]
  onRemove: (id: string) => void
  /** 点图片看原图（灯箱由调用方给） */
  onPreview?: (item: Attachment) => void
}

export default function AttachmentBar({ items, onRemove, onPreview }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  // 溢出才显示翻页箭头（溢出时由边缘箭头翻页）
  const [overflow, setOverflow] = useState(false)

  // 新增条目滚动到栏尾
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const check = () => setOverflow(el.scrollWidth > el.clientWidth + 1)
    check()
    el.scrollLeft = el.scrollWidth
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [items.length])

  if (items.length === 0) return null

  const page = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' })
  }

  return (
    <div className="att-bar">
      {overflow && (
        <button className="att-page" onClick={() => page(-1)} title="往前翻" aria-label="往前翻">
          <ChevronLeft size={13} />
        </button>
      )}

      {/* 不换行 + 隐藏滚动条（滚动条样式在 CSS 里） */}
      <div className="att-strip" ref={scrollRef}>
        {items.map((a) => a.kind === 'image' ? (
          /* ── 图片：64px 方形缩略图（**完整缩放着色、不裁剪**） ── */
          <div className="att-item att-image" key={a.id} title={`${a.name} · ${formatBytes(a.size)}`}>
            <img src={a.url} alt={a.name} onClick={() => onPreview?.(a)} />
            <button className="att-remove" onClick={() => onRemove(a.id)} title="移除" aria-label={`移除 ${a.name}`}>
              <X size={11} />
            </button>
          </div>
        ) : (
          /* ── 通用文件：240px 宽卡片 + 16px 圆角 + 文档图标 + 文件名 + 大写扩展名与字节 ── */
          <div className="att-item att-file" key={a.id} title={a.name}>
            <span className="att-file-icon"><FileText size={16} /></span>
            <span className="att-file-body">
              <span className="att-file-name">{a.name}</span>
              <span className="att-file-meta">
                {/* 大写扩展名与字节大小 */}
                {extOf(a.name).toUpperCase() || '文件'} · {formatBytes(a.size)}
              </span>
            </span>
            <button className="att-remove" onClick={() => onRemove(a.id)} title="移除" aria-label={`移除 ${a.name}`}>
              <X size={11} />
            </button>
          </div>
        ))}
      </div>

      {overflow && (
        <button className="att-page" onClick={() => page(1)} title="往后翻" aria-label="往后翻">
          <ChevronRight size={13} />
        </button>
      )}
    </div>
  )
}
