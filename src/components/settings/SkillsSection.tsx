/**
 * 技能设置。
 *
 * 只保留"技能"：原生引擎没有 wuqiao 的插件运行环境，配置里的上下文插件
 * 不会被加载，所以那组入口已经删掉。技能现在真的会被调用：
 * 名字与用途进系统提示，正文由 skill_read 工具现取。
 *
 * 加开关。
 *   用户问的是「别人都是内置的，我们上来就给九个？」——问题不在数量，
 *   在**给不给选择**。九份里有两份是题材/平台专属、一份与别份重复，
 *   一上来全塞进系统提示，既占上下文，也会互相抢触发。
 *   现在每张卡右上角一个开关：停用的**不进系统提示、skill_read 也读不到**，
 *   下一轮对话生效（系统提示每轮重算，不需要重启引擎）。
 *
 * 状态来源只有一个：`skills:list`（主进程读 skills-state.json）。
 * 不再由渲染进程扫目录、自己解析 frontmatter——那样会出现两份"真相"，
 * 开关改了、列表还按旧数据画。
 */
import { useCallback, useEffect, useState } from 'react'
import type { SkillEntry } from '../../shared/ipc-channels'
import { host } from '../../services/ipc-client'
import { SkillListView } from '../panels/agent/PersonaSkillsView'
import { Sparkles } from 'lucide-react'
import { toast } from '../ui/feedback'

export function SkillsSection() {
  const [skills, setSkills] = useState<SkillEntry[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const list = (await host.invoke('skills:list')) as SkillEntry[] | null
      setSkills(Array.isArray(list) ? list : [])
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  /**
   * 开关：先乐观更新（点了立刻动），失败再翻回来并说明原因。
   * 不做"静默失败"——开关弹回去却不说为什么，用户只会以为开关坏了。
   */
  const toggle = useCallback(async (id: string, enabled: boolean) => {
    setSkills(prev => prev.map(s => (s.id === id ? { ...s, enabled } : s)))
    try {
      const r = (await host.invoke('skills:set-enabled', id, enabled)) as { success?: boolean; error?: string } | null
      if (!r?.success) {
        setSkills(prev => prev.map(s => (s.id === id ? { ...s, enabled: !enabled } : s)))
        toast.error(r?.error || '开关没保存成功')
        return
      }
      // 成功不弹提示：开关位置和上方计数已经说明了结果（feedback.tsx 的约定）
    } catch (e) {
      setSkills(prev => prev.map(s => (s.id === id ? { ...s, enabled: !enabled } : s)))
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const enabledCount = skills.filter(s => s.enabled).length

  return (
    <div className="wq-plugin-section">
      <div className="wq-plugin-group">
        <div className="wq-plugin-group-title-row">
          <span className="wq-plugin-group-title">技能</span>
          <span className="wq-plugin-card-trailing"><Sparkles size={13} strokeWidth={1.5} /></span>
        </div>
        <p className="wq-plugin-group-sub">
          <span>{skills.length ? `${enabledCount} / ${skills.length} 启用` : '未添加'}</span>
        </p>
        {error && <p className="wq-plugin-hint" style={{ color: 'var(--color-error, #ef4444)' }}>{error}</p>}
        {loaded && skills.length === 0 && (
          <p className="wq-plugin-hint">还没有技能。</p>
        )}
        <SkillListView
          skills={skills.map(s => ({ name: s.id, description: s.description, enabled: s.enabled }))}
          variant="cards"
          onChanged={() => void load()}
          onToggle={(id, enabled) => void toggle(id, enabled)}
        />
      </div>
    </div>
  )
}
