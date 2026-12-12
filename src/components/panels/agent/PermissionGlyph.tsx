/**
 * PermissionGlyph — 权限三档的图标。
 *
 * 16×16 网格、1.3px 描边、下摆收尖的盾形：和右侧 `ChevronDown` 同一套笔形，
 * 摆在工具栏上不会显得两边粗细不一。lucide 的 Shield 是 24 格、圆角方肩，
 * 缩到 16 格后肩部会发糊，所以没用它。
 *
 * 三档的含义：
 *   仅可查看     = 盾 + 勾（读过、不动）
 *   工作区内修改 = 盾 + 两行字 + 一支笔（在盾里写）
 *   完全权限     = 盾 + 叹号（有风险）
 */
import type { ReactNode } from 'react'
import type { PermissionMode } from './permission-presets'

/** 触发条那一档的描边宽度 */
const MEDIUM_STROKE = 1.3

interface GlyphProps {
  size?: number
  className?: string
}

function ReadOnlyArtwork({ size = 16, className }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" strokeWidth={MEDIUM_STROKE}>
      <path vectorEffect="non-scaling-stroke" d="M5.4 8L7.2 9.9L10.7 5.9" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8 1.6L14 4.2V7.2C14 11.4 11.2 13.2 8 14.4C4.8 13.2 2 11.4 2 7.2V4.2L8 1.6Z" stroke="currentColor" strokeLinejoin="round" />
    </svg>
  )
}

function WorkspaceWriteArtwork({ size = 16, className }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" strokeWidth={MEDIUM_STROKE}>
      <path vectorEffect="non-scaling-stroke" d="M14 4.2V7.2C14 11.4 11.2 13.2 8 14.4C4.8 13.2 2 11.4 2 7.2V4.2L8 1.6L14 4.2" stroke="currentColor" strokeLinejoin="round" />
      <path vectorEffect="non-scaling-stroke" d="M5.2 6.6H10.2M5.2 9.6H8.4" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M9.9 13.2L13.6 8.6M12.2 13.4H15.4" stroke="currentColor" />
    </svg>
  )
}

function FullAccessArtwork({ size = 16, className }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" strokeWidth={MEDIUM_STROKE}>
      <path vectorEffect="non-scaling-stroke" d="M8 1.6L14 4.2V7.2C14 11.4 11.2 13.2 8 14.4C4.8 13.2 2 11.4 2 7.2V4.2L8 1.6Z" stroke="currentColor" strokeLinejoin="round" />
      <path vectorEffect="non-scaling-stroke" d="M8 4.8V9.8" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8 11.2V12.2" stroke="currentColor" />
    </svg>
  )
}

export function PermissionGlyph({ mode, size = 16, className }: GlyphProps & { mode: PermissionMode }): ReactNode {
  if (mode === 'read-only') return <ReadOnlyArtwork size={size} className={className} />
  if (mode === 'danger-full-access') return <FullAccessArtwork size={size} className={className} />
  return <WorkspaceWriteArtwork size={size} className={className} />
}
