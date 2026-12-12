/**
 * 提示词与人设：作者视角的两段主提示词 + 折叠的高级区。
 *
 * 两段主提示词：
 *   1. 助手人设（AGENTS.md）——它是谁、怎么跟你说话；所有书共享。
 *   2. 写作要求（prompts/l0-core.md）——写正文时的文风与禁忌，最常改的就是这一份。
 * 其余细则按用途收进「高级」（见 PromptMap），默认收起，点条目才列文件。
 *
 * 这一页不再用横向分隔线分区：20–24px 间距 + 小标题就够分层，
 * 每增加一段就多一条线，读起来像表单，不像"我要改哪句话"。
 */
import { useCallback, useEffect, useState } from 'react'
import { Check, ChevronRight, RotateCcw } from 'lucide-react'
import { PersonaEditor } from '../panels/agent/PersonaSkillsView'
import PromptMap, { PROMPT_MAP_FILE_COUNT } from './PromptMap'
import { host } from '../../services/ipc-client'

const L0_REL = 'prompts/l0-core.md'

/** 去掉空白后的字数——和「改一句」相关的只有正文字数，不是字节数 */
function charCount(text: string): number {
  return text.replace(/\s+/g, '').length
}

/**
 * 「写作要求」——L0 主编辑框。
 *
 * 为什么把它单独提出来：写正文时真正最常改的是这一份，
 * 旧页面把它和其余细则并排列着，作者要先在文件清单里找到它。
 * 保存同时写现场与仓库真源（与高级区逐份编辑同一套规则）；
 * 「恢复默认」从仓库真源读一份填回编辑框，再点保存才落盘——不替作者直接覆盖。
 */
function WritingRulesEditor() {
  const l0Path = host.homeDir ? `${host.homeDir}/.config/wuqiao/${L0_REL}` : ''
  const [content, setContent] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const load = useCallback(async () => {
    if (!l0Path) return
    try {
      const r = (await host.invoke('fs:read-file', l0Path)) as { success?: boolean; content?: string; error?: string } | null
      if (r?.success === false) { setError(`读写作要求失败：${r.error || '未知原因'}`); setLoaded(true); return }
      setContent(r?.content || '')
      setLoaded(true)
      setSaved(true)
    } catch (e) {
      setError(`读写作要求失败：${e instanceof Error ? e.message : String(e)}`)
      setLoaded(true)
    }
  }, [l0Path])

  useEffect(() => { void load() }, [load])

  const save = async () => {
    if (!l0Path || saving) return
    setSaving(true); setError(''); setNote('')
    try {
      const r = (await host.invoke('fs:write-file', l0Path, content)) as { success?: boolean; error?: string } | null
      if (!r?.success) { setError(`存写作要求失败：${r?.error || '未知原因'}`); return }
      const repo = (await host.invoke('prompt:write-repo', L0_REL, content)) as { success?: boolean; error?: string } | null
      setSaved(true)
      setNote(repo?.success ? '已保存' : `现场已保存，但仓库那份没写进去：${repo?.error || '未知原因'}`)
    } catch (e) {
      setError(`存写作要求失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const restore = async () => {
    setError(''); setNote('')
    try {
      const r = (await host.invoke('prompt:read-repo', L0_REL)) as { success?: boolean; content?: string; error?: string } | null
      if (!r?.success || !r.content) { setError(`读不到仓库默认：${r?.error || '文件不在'}`); return }
      setContent(r.content)
      setSaved(false)
      setNote('已载入仓库默认，点「保存」才生效')
    } catch (e) {
      setError(`读不到仓库默认：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return (
    <div>
      <div className="wq-pr-head">
        <div className="wq-pr-titleWrap">
          <span className="wq-pr-mainTitle">写作要求</span>
          <span className="wq-pr-chip">l0-core.md</span>
        </div>
        <span className="wq-pr-mainCount">{loaded ? `${charCount(content).toLocaleString()} 字` : '读取中…'}</span>
      </div>
      {error && <p className="wq-pr-error">{error}</p>}
      <textarea
        value={content}
        onChange={(e) => { setContent(e.target.value); setSaved(false); setNote('') }}
        spellCheck={false}
        className="wq-pr-textarea"
      />
      <div className="wq-pr-foot">
        <span className="wq-pr-note">{note || (saved ? '已保存' : '有改动，尚未保存')}</span>
        <button type="button" className="wq-pr-action" onClick={() => void restore()}>
          <RotateCcw size={11} /> 恢复默认
        </button>
        <button
          type="button"
          className="wq-pr-action is-primary"
          disabled={!loaded || saved || saving}
          onClick={() => void save()}
        >
          <Check size={11} /> {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  )
}

export function PromptsSection() {
  const [advancedOpen, setAdvancedOpen] = useState(false)

  return (
    <div className="wq-pr-form">
      {/* ① 助手人设：PersonaEditor 自带标题（名称 + AGENTS.md + 字数）与保存；
          这里不再加任何说明句，也不加分隔线。 */}
      <div className="wq-pr-block">
        <PersonaEditor />
      </div>

      {/* ② 写作要求：L0 唯一主编辑框 */}
      <div className="wq-pr-block">
        <WritingRulesEditor />
      </div>

      {/* ③ 高级区：默认收起，点条目才列文件 */}
      <div className="wq-pr-block">
        <button
          type="button"
          className="wq-pr-advancedToggle"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
        >
          <ChevronRight size={13} className={`wq-pr-chevron${advancedOpen ? ' is-open' : ''}`} />
          高级
          <span className="wq-pr-advancedHint">{PROMPT_MAP_FILE_COUNT} 份</span>
        </button>
        {advancedOpen && <PromptMap />}
      </div>
    </div>
  )
}
