import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { formatCapacity, parseCapacity } from './capacity'

/**
 * 一行模型：`modelEntry > modelRow[id 输入框, 显示名输入框, 展开, 删除]`，
 * 展开后显示上下文窗口、最大输出和输入类型。草稿本地存，失焦才提交。
 */
export function ModelCard({ model, onSaveModel, onDelete }: {
  model: ModelProfile
  onSaveModel: (m: ModelProfile) => void
  onDelete: () => void
}) {
  const [modelName, setModelName] = useState(model.modelName)
  const [name, setName] = useState(model.name)
  const [expanded, setExpanded] = useState(false)
  const [contextText, setContextText] = useState(formatCapacity(model.contextWindow))
  const [maxText, setMaxText] = useState(formatCapacity(model.maxTokens))

  /* 输入框都是失焦才提交；组件卸载时 onBlur 不保证触发，兜底提交一次。
   * 只提交与 model 有差异的字段，正常关闭不会产生多余写盘。 */
  const draftRef = useRef({ modelName, name, contextText, maxText, model, onSaveModel })
  draftRef.current = { modelName, name, contextText, maxText, model, onSaveModel }
  useEffect(() => () => {
    const d = draftRef.current
    const patch: Partial<ModelProfile> = {}
    const v = d.modelName.trim()
    // 模型 ID 不允许存成空串：清空后失焦会退回原值，不会落盘。
    if (v && v !== d.model.modelName) patch.modelName = v
    if (d.name !== d.model.name) patch.name = d.name
    const contextWindow = parseCapacity(d.contextText)
    if (contextWindow !== d.model.contextWindow) patch.contextWindow = contextWindow
    const maxTokens = parseCapacity(d.maxText)
    if (maxTokens !== d.model.maxTokens) patch.maxTokens = maxTokens
    if (Object.keys(patch).length > 0) d.onSaveModel({ ...d.model, ...patch })
  }, [])

  const commitCapacity = (
    field: 'contextWindow' | 'maxTokens',
    text: string,
    setText: (value: string) => void,
  ) => {
    const parsed = parseCapacity(text)
    if (parsed === model[field]) {
      setText(formatCapacity(parsed))
      return
    }
    if (parsed === undefined && text.trim()) {
      setText(formatCapacity(model[field]))
      return
    }
    setText(formatCapacity(parsed))
    onSaveModel({ ...model, [field]: parsed })
  }

  const selectedInputs: Array<'text' | 'image'> = model.input?.length ? model.input : ['text']
  const toggleInput = (kind: 'text' | 'image') => {
    const next = selectedInputs.includes(kind)
      ? selectedInputs.filter((value) => value !== kind)
      : [...selectedInputs, kind]
    // 至少保留一种输入类型；全不勾时回到文本。
    onSaveModel({ ...model, input: next.length ? next : ['text'] })
  }

  return (
    <div className="wq-ms-modelEntry">
      <div className="wq-ms-modelRow">
        <input
          className="wq-ms-input"
          type="text"
          value={modelName}
          placeholder="模型 ID"
          aria-label="模型 ID"
          onChange={(e) => setModelName(e.target.value)}
          onBlur={() => {
            const v = modelName.trim()
            if (!v) { setModelName(model.modelName); return }
            if (v !== model.modelName) onSaveModel({ ...model, modelName: v })
          }}
        />
        <input
          className="wq-ms-input"
          type="text"
          value={name}
          placeholder="显示名"
          aria-label="显示名"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name !== model.name) onSaveModel({ ...model, name }) }}
        />
        <button
          type="button"
          className="wq-ms-iconButton"
          title="高级设置"
          aria-label="高级设置"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? <ChevronDown size={14} strokeWidth={1.5} />
            : <ChevronRight size={14} strokeWidth={1.5} />}
        </button>
        <button
          type="button"
          className="wq-ms-iconButton wq-ms-modelDanger"
          title="删除"
          aria-label="删除"
          onClick={onDelete}
        >
          <Trash2 size={14} strokeWidth={1.5} />
        </button>
      </div>
      {expanded && (
        <div className="wq-ms-modelAdvanced">
          <label className="wq-ms-modelField">
            <span className="wq-ms-modelFieldLabel">上下文窗口</span>
            <input
              className="wq-ms-input"
              type="text"
              inputMode="numeric"
              value={contextText}
              placeholder="256K"
              aria-label="上下文窗口"
              onChange={(e) => setContextText(e.target.value)}
              onBlur={() => commitCapacity('contextWindow', contextText, setContextText)}
            />
          </label>
          <label className="wq-ms-modelField">
            <span className="wq-ms-modelFieldLabel">最大输出</span>
            <input
              className="wq-ms-input"
              type="text"
              inputMode="numeric"
              value={maxText}
              placeholder="32K"
              aria-label="最大输出"
              onChange={(e) => setMaxText(e.target.value)}
              onBlur={() => commitCapacity('maxTokens', maxText, setMaxText)}
            />
          </label>
          <fieldset className="wq-ms-modelInputTypes">
            <legend className="wq-ms-modelFieldLabel">输入类型</legend>
            <div className="wq-ms-modelInputChoices">
              {(['text', 'image'] as const).map((kind) => {
                const checked = selectedInputs.includes(kind)
                return (
                  <label key={kind} className="wq-ms-checkLabel">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={checked && selectedInputs.length === 1}
                      title={checked && selectedInputs.length === 1 ? '至少保留一种输入类型' : undefined}
                      onChange={() => toggleInput(kind)}
                    />
                    {kind === 'text' ? '文本' : '图片'}
                  </label>
                )
              })}
            </div>
            <p className="wq-ms-modelInputHint">至少保留一种输入类型；只剩一种时不能取消。</p>
          </fieldset>
        </div>
      )}
    </div>
  )
}
