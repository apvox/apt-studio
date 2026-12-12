import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useThemeStore, FONT_OPTIONS, type FontId } from '../../stores/theme-store'
import { Label } from '../ui/Label'

function FontSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h) }, [])
  const selected = FONT_OPTIONS.find(f => f.key === value)
  return (
    <div ref={ref} className="relative">
      <Label className="ui-label">{label}</Label>
      <button onClick={() => setOpen(!open)} className="w-full flex items-center justify-between mt-1 px-3 py-2 rounded ui-label" style={{ backgroundColor: 'var(--color-panel)', border: '0.5px solid var(--color-border)', color: 'var(--color-text)' }}>
        <span>{selected?.name || value}</span><ChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-xl shadow-lg max-h-48 overflow-y-auto" style={{ backgroundColor: 'var(--color-panel)', border: '0.5px solid var(--color-border)' }}>
          {FONT_OPTIONS.map(f => (
            <button key={f.key} onClick={() => { onChange(f.key); setOpen(false) }}
              className="w-full text-left px-3 py-2 ui-label hover:bg-[var(--color-hover)]" style={{ color: 'var(--color-text)' }}>
              <span style={{ fontFamily: f.stack }}>{f.name}</span>
              <span className="ml-2" style={{ color: 'var(--color-text-muted)' }}>{f.sample}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function EditorSection() {
  /* 整店订阅 → selector。 */
  const writingFont = useThemeStore(s => s.writingFont)
  const applyWritingFont = useThemeStore(s => s.applyWritingFont)
  const uiFont = useThemeStore(s => s.uiFont)
  const applyUiFont = useThemeStore(s => s.applyUiFont)
  const zoom = useThemeStore(s => s.zoom)
  const resizeZoom = useThemeStore(s => s.resizeZoom)
  /* 字号真源是 theme-store（→ --ui-editor-font），不再是 config.json。
     只写 config.editorFontSize 的话，没有任何代码读它 ——
     调完只是那个数字变了，正文字号一动不动。 */
  const fontSize = useThemeStore(s => s.editorFontSize)
  const applyEditorFontSize = useThemeStore(s => s.applyEditorFontSize)
  const saveFontSize = (v: number) => applyEditorFontSize(v)

  // 书库根目录不在这里：它和"编辑器"没关系，
  // 是"我的书存在哪"这个更底层的选择，放在 提示词与人设 一节（书和资料同族）。

  // 分组：字号缩放一组、字体一组，两组不夹着排
  return (
    <div className="wq-sf-form" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      {/* 第一组：字号与缩放 —— 标签用「界面字号」：
              这个选项不缩整个界面（那会缩小视口 CSS px、把侧栏撑宽、压小编辑区），
              只乘字号阶梯。名字得和行为对得上。 */}
      <div className="wq-sf-field">
        <p className="wq-sf-label">字号与缩放</p>
        {/* 字号行（FontSizeRow）。
            结构：row > rowText(title+desc) + control(stepper(value+arrows) + unit)
            控件是步进器（数值 + 上下箭头），不是滑块。
            类名来自 FontSizeRow.module.css（.wq-fsz-*）。 */}
        <div className="wq-fsz-row">
          <div className="wq-fsz-rowText">
            <div className="wq-fsz-title">编辑器字号</div>
            
          </div>
          <div className="wq-fsz-control">
            <div className="wq-fsz-stepper">
              <span className="wq-fsz-value">{fontSize}</span>
              <span className="wq-fsz-arrows">
                <button
                  type="button"
                  className="wq-fsz-arrow"
                  aria-label="增大"
                  onClick={() => saveFontSize(Math.min(24, fontSize + 1))}
                >
                  <ChevronUp size={12} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  className="wq-fsz-arrow"
                  aria-label="减小"
                  onClick={() => saveFontSize(Math.max(12, fontSize - 1))}
                >
                  <ChevronDown size={12} strokeWidth={1.5} />
                </button>
              </span>
            </div>
            <span className="wq-fsz-unit">px</span>
          </div>
        </div>
        <div className="wq-fsz-row">
          <div className="wq-fsz-rowText">
            <div className="wq-fsz-title">编辑区缩放</div>
            
          </div>
          <div className="wq-fsz-control">
            <div className="wq-fsz-stepper">
              <span className="wq-fsz-value">{Math.round(zoom * 100)}</span>
              <span className="wq-fsz-arrows">
                <button
                  type="button"
                  className="wq-fsz-arrow"
                  aria-label="增大"
                  onClick={() => resizeZoom(Math.min(2, Math.round((zoom + 0.1) * 10) / 10))}
                >
                  <ChevronUp size={12} strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  className="wq-fsz-arrow"
                  aria-label="减小"
                  onClick={() => resizeZoom(Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10))}
                >
                  <ChevronDown size={12} strokeWidth={1.5} />
                </button>
              </span>
            </div>
            <span className="wq-fsz-unit">%</span>
          </div>
        </div>

      </div>
      {/* 字体组：
           · 外层是 FontSettingsGroup 的 `.group`
           · 每一行复用 FontSizeRow 的格子（`.row` / `.rowText` / `.title` / `.desc`）
             —— 字体行复用字号行的格子，这样三行对齐、并且跟着行一起缩
           · 控件上挂 FontFamilyRow 自己的 `.field`（flex: 0 1 240px）
         一处模型差异：字体是预设列表（FONT_OPTIONS / FontId），不是自由文本输入，
           所以控件保留 FontSelect。结构与类名沿用，控件类型跟随本项目的数据模型。 */}
      <div className="wq-fgrp-group">
        <div className="wq-fsz-row">
          <div className="wq-fsz-rowText">
            <div className="wq-fsz-title">写作字体</div>
            
          </div>
          <div className="wq-ffam-field">
            <FontSelect value={writingFont} onChange={v => applyWritingFont(v as FontId)} label="写作字体" />
          </div>
        </div>
        <div className="wq-fsz-row">
          <div className="wq-fsz-rowText">
            <div className="wq-fsz-title">界面字体</div>
            
          </div>
          <div className="wq-ffam-field">
            <FontSelect value={uiFont} onChange={v => applyUiFont(v as FontId)} label="界面字体" />
          </div>
        </div>
      </div>
    </div>
  )
}
