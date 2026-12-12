/**
 * 高级提示词：还有哪些文字会送给模型。
 *
 * 这一块默认收起。作者平时只需要改「助手人设」和「写作要求」两段主提示词；
 * 其余细则按用途分行，给名称与份数，点条目才列文件、点文件才编辑。
 *
 * 保存仍然是「现场 + 仓库」两处：
 * 改的是送达现场那一份（~/.config/wuqiao/…），保存后模型下次读到的就是新内容；
 * 顺手写回仓库真源，免得下次 sync 把手改盖回去。
 */
import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, Save } from 'lucide-react'
import { host } from '../../services/ipc-client'

/** 设置页多处要拼 ~/.config/wuqiao 下的路径，统一从这里取家目录 */
function homeDir(): string {
  return host.homeDir
}

/** 一件"送给模型的文字"。rel 相对 ~/.config/wuqiao（完整路径挂在行 title 上） */
interface Item {
  name: string
  rel: string
}

/** 高级区的条目：只给名称与份数，不写"什么时候用" */
interface Entry {
  key: string
  title: string
  files: Item[]
}

/**
 * 高级提示词：只列随包分发的那些。
 */
const ENTRIES: Entry[] = [
  {
    key: 'style',
    title: '文风细则',
    files: [
      { name: '禁词与避坑', rel: 'skills/novel-style/references/forbidden.md' },
      { name: '好例', rel: 'skills/novel-style/references/good-examples.md' },
      { name: '坏例', rel: 'skills/novel-style/references/bad-examples.md' },
      { name: '深规则', rel: 'skills/novel-style/references/style-deep.md' },
    ],
  },
  {
    key: 'skills',
    title: '按需技能',
    files: [
      { name: '文风正本', rel: 'skills/novel-style/SKILL.md' },
    ],
  },
  {
    key: 'roles',
    title: '场景角色',
    files: [
      { name: '大纲 / 细纲角色', rel: 'prompts/roles/outline.md' },
      { name: '拆书角色', rel: 'prompts/roles/deconstruct.md' },
      { name: '评审角色', rel: 'prompts/roles/review.md' },
      { name: '体检角色', rel: 'prompts/roles/check.md' },
    ],
  },
]

/** 高级区实际列出的文件数（提示行用它，别写死数字） */
export const PROMPT_MAP_FILE_COUNT = ENTRIES.reduce((n, e) => n + e.files.length, 0)

interface Row extends Item { missing: boolean; text: string }

export default function PromptMap() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set())
  const [editRel, setEditRel] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const home = homeDir()
    if (!home) { setRows([]); return }
    /* 并发读取：11 个文件串行 IPC 会积出可见的「读取中…」。
       每个文件失败各自兜底，不因一个读不到把整张表拖红。 */
    const all = ENTRIES.flatMap((entry) => entry.files)
    const next: Row[] = await Promise.all(all.map(async (it) => {
      try {
        const r = (await host.invoke('fs:read-file', `${home}/.config/wuqiao/${it.rel}`)) as { content?: string } | null
        const text = r?.content || ''
        return { ...it, missing: !text.trim(), text }
      } catch {
        return { ...it, missing: true, text: '' }
      }
    }))
    setRows(next)
  }, [])

  useEffect(() => { void load() }, [load])

  const save = async () => {
    const home = homeDir()
    if (!home || !editRel) return
    setSaving(true)
    setError('')
    try {
      const res = (await host.invoke('fs:write-file', `${home}/.config/wuqiao/${editRel}`, draft)) as
        | { success?: boolean; error?: string } | null
      if (!res?.success) { setError(res?.error || '写不进去（文件被占用？）'); return }
      // 顺手写回仓库真源，否则下次 sync 会把手改盖回去
      const repoWrite = (await host.invoke('prompt:write-repo', editRel, draft)) as
        | { success?: boolean; error?: string } | null
      await load()
      setEditRel(null)
      setError(repoWrite?.success ? '' : `现场已改，但仓库那份没写进去：${repoWrite?.error || '未知原因'}——下次 sync 会盖回来`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const toggleEntry = (key: string) =>
    setOpenKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      return next
    })

  const renderRow = (r: Row) => {
    const open = editRel === r.rel
    return (
      <div key={r.rel}>
        <button
          type="button"
          className="wq-pr-file"
          title={r.rel}
          onClick={() => {
            if (open) { setEditRel(null); setError(''); return }
            setEditRel(r.rel); setDraft(r.text); setError('')
          }}
        >
          <span className={`wq-pr-fileName${r.missing ? ' is-missing' : ''}`}>{r.name}</span>
          <span className="wq-pr-fileStatus">
            {r.missing ? '文件不在' : ''}
          </span>
        </button>

        {open && (
          <div className="wq-pr-editor">
            <div className="wq-pr-editorHead">
              <span className="wq-pr-editorRel" title={r.rel}>{r.rel}</span>
              <div className="wq-pr-editorActions">
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={saving || draft === r.text}
                  className="wq-pr-action is-primary"
                >
                  <Save size={11} /> {saving ? '保存中…' : '保存'}
                </button>
                <button
                  type="button"
                  onClick={() => { setDraft(r.text); setError('') }}
                  disabled={draft === r.text}
                  className="wq-pr-action"
                >
                  还原
                </button>
              </div>
            </div>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              className="wq-pr-textarea is-tall"
            />
            {error && <div className="wq-pr-error">{error}</div>}
          </div>
        )}
      </div>
    )
  }

  return (
    <div>
      {ENTRIES.map((entry) => {
        const open = openKeys.has(entry.key)
        const list = (rows || []).filter((r) => entry.files.some((f) => f.rel === r.rel))
        return (
          <div key={entry.key} className="wq-pr-entry">
            <button type="button" className="wq-pr-entryHead" onClick={() => toggleEntry(entry.key)} aria-expanded={open}>
              <ChevronRight size={12} className={`wq-pr-chevron${open ? ' is-open' : ''}`} />
              <span className="wq-pr-entryTitle">{entry.title}</span>
              <span className="wq-pr-entryCount">{rows === null ? '' : entry.files.length}</span>
            </button>
            {open && (
              <div className="wq-pr-entryFiles">
                {rows === null
                  ? <button type="button" className="wq-pr-file" onClick={() => void load()}>读取中…</button>
                  : list.map(renderRow)}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
