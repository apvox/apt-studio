import { useCallback, useEffect, useState } from 'react'
import { host } from '../../services/ipc-client'
import { useCompositionGuard } from '../panels/agent/input-composition'
import { parseNameTable, buildNameTable, type NameTable } from '../panels/sidebar/name-table'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { confirm } from '../ui/feedback'

/**
 * 名字表（设置 → 名字表）：**只有禁用**，全局一份 `~/.wuqiao/名字表.md`。
 *
 * 只留禁用是有意的：作者能说清"这名字我不要"，说不清"我要保留哪些"——
 * 保留名单等于替作者提前定死他没想好的事。模型起名时避开禁用表里的就行，
 * 其余随机；真定下来的名字写进人物库，那本来就有。
 */
export default function NameTableSection() {
  const [file, setFile] = useState('')
  const [table, setTable] = useState<NameTable | null>(null)
  const [err, setErr] = useState('')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  /* 组词期间的回车只上屏、不添加（见 input-composition.ts） */
  const guard = useCompositionGuard()

  const load = useCallback(async () => {
    setErr('')
    try {
      const home = host.homeDir
      if (!home) { setErr('拿不到用户目录'); return }
      const f = `${home}/.wuqiao/名字表.md`
      setFile(f)
      const r = await host.invoke('fs:read-file', f) as { success?: boolean; content?: string }
      setTable(parseNameTable(r?.success ? String(r.content || '') : ''))
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const save = async (next: NameTable) => {
    if (!file) return
    setSaving(true); setErr('')
    try {
      const r = await host.invoke('fs:write-file', file, buildNameTable(next)) as { success?: boolean; error?: string }
      if (!r?.success) { setErr(r?.error || '写入失败'); return }
      setTable(next)
    } finally { setSaving(false) }
  }

  const add = async () => {
    const name = draft.trim()
    if (!name || !table) return
    if (table.ban.includes(name)) { setDraft(''); return }
    setDraft('')
    await save({ keep: table.keep, ban: [...table.ban, name] })
  }

  const remove = async (name: string) => {
    if (!table) return
    await save({ keep: table.keep, ban: table.ban.filter((x) => x !== name) })
  }

  const clearAll = async () => {
    if (!table?.ban.length) return
    const ok = await confirm(`清空 ${table.ban.length} 个禁用名？`, { title: '清空', confirmText: '清空', danger: true })
    if (!ok) return
    await save({ keep: table.keep, ban: [] })
  }

  return (
    <div className="wq-sf-form" style={{ maxWidth: 640 }}>
      <div className="flex items-center gap-2">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="不想用的名字"
          className="ui-label flex-1" style={{ height: 44 }}
          {...guard.compositionHandlers}
          onKeyDown={(e) => {
            if (guard.isGuarded(e)) return
            if (e.key === 'Enter') void add()
          }} />
        <Button size="sm" onClick={() => void add()} disabled={!draft.trim() || saving || !table}>添加</Button>
        <Button size="sm" variant="outline" onClick={() => void clearAll()} disabled={saving || !table?.ban.length}>清空</Button>
      </div>

      <div className="p-3 rounded-xl flex flex-wrap gap-1.5" style={{ border: '0.5px solid var(--color-border)', backgroundColor: 'var(--color-panel)', minHeight: 64 }}>
        {(table?.ban || []).map((n: string) => (
          <button key={n} type="button" onClick={() => void remove(n)}
            className="px-2 py-1 rounded text-[12px]"
            style={{ border: '0.5px solid var(--color-border)', color: 'var(--color-text)' }}
            title="点一下删掉">
            {n} ×
          </button>
        ))}
        {!table?.ban.length && <span className="ui-caption" style={{ color: 'var(--color-text-muted)' }}>还没有</span>}
      </div>

      {err && <p className="ui-label" style={{ color: 'var(--color-error)' }}>{err}</p>}
    </div>
  )
}
