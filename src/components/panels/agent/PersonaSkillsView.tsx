/**
 * PersonaSkillsView — 助手人设与技能管理。
 *
 * 两块独立：技能列表嵌在 MCP 下面；人设编辑器单独放在最后。
 */
import { useState, useEffect, useCallback } from 'react'
import { REL_WUQIAO_AGENTS, REL_WUQIAO_SKILLS, skillFileRel } from '../../../shared/project-paths'
import { useAssistantName } from '../../../stores/assistant-store'
import { Sparkles, Pencil, X, Check, Plus, Trash2 } from 'lucide-react'
import { host } from '../../../services/ipc-client'
import { confirm } from '../../ui/feedback'
import { Switch } from '../../ui/Switch'
/** 人设/技能都落在用户目录下的全局配置里，路径从这里拼 */

// ===== 技能列表（与 MCP 一组——挨在一起） =====

/**
 * 技能视图 —— **两种形态，共用同一份状态和保存逻辑**。
 *
 * `variant` 的由来
 *   设置页要两列卡片形态，而原来那个"列表 + 自带标题"的形态是给
 *   旧的面板内子视图用的（那个入口已经删了）。
 *   `openEdit` / `save` / 那个"保存失败不能看起来像保存成功"的修复都在这儿，
 *   **为了换皮去搬这些状态，风险远大于收益** → 所以只让**渲染**分叉。
 *
 * · `'plain'`（默认）—— 自带标题的紧凑列表（保留原行为，万一还有别处要）
 * · `'cards'`        —— 两列卡片网格（设置页用这个；**不自带标题**，
 *                        因为设置页自己有分组头，再来一个就是双重标题）
 *
 * 三件事：新建 / 删除 / 怎么使用——作家要能在设置页里自己维护技能。细节：
 *（用户："skill 的添加/删除/怎么使用要能维护"）：
 *   ① **新建**：名字 → 目录 → SKILL.md 模板（走已有的 fs:mkdir / fs:write-file，
 *      不新开通道；写失败看返回值，这个文件里踩过"失败和成功同形"的坑）
 *   ② **删除**：`skill:delete` 通道，三道校验在 fs-controller 里（名字正则 /
 *      isInsideDir / 必须有 SKILL.md），**删之前弹确认**，删了不可撤销
 *   ③ **怎么使用**：打开编辑器时顺带读 AGENTS.md，数这个技能名在里面出现几次，
 *      一条都没提到就红字提示「模型不知道什么时候该用它」——
 *      这正是"skill 写了没人调"的可见化，比再写一份文档有用
 */

/** AGENTS.md 只读一次（技能列表里反复打开编辑器不该反复读盘） */
let cachedAgentsMd: string | null = null
async function readAgentsMd(home: string): Promise<string> {
  if (cachedAgentsMd !== null) return cachedAgentsMd
  try {
    const r = await host.invoke('fs:read-file', `${home}/${REL_WUQIAO_AGENTS}`) as { content?: string; success?: boolean }
    cachedAgentsMd = r?.success === false ? '' : (r?.content || '')
  } catch {
    cachedAgentsMd = ''
  }
  return cachedAgentsMd
}

/**
 * 这个技能在 AGENTS.md 里被点名几次。
 * 只做「出现没出现 / 出现几次」这种粗判断，**不解析路由表结构**——
 * 结构一变（表格换成列表）解析就错，而这里要回答的只是"模型有没有可能知道它"。
 */
function skillUsage(md: string, name: string): { count: number; sample: string; where: string[] } {
  if (!md) return { count: 0, sample: '', where: [] }
  const lines = md.split(/\r?\n/).filter(l => l.includes(name)).map(l => l.trim())
  /* where = 「这个技能在哪一步被点名」。
     只回答"模型在什么场景下会想起它"，不解析路由表结构——
     结构一变（表格换列表）解析就错，而这里要的不是结构，是那几行原文。 */
  return { count: lines.length, sample: lines[0] || '', where: lines.slice(0, 3) }
}

/** 新建技能时的 SKILL.md 骨架——**frontmatter 必须是合法 YAML**，wuqiao 靠它取 description */
function skillTemplate(name: string, description: string): string {
  const desc = description || '（一句话说清这个技能干什么、什么时候用）'
  return [
    '---',
    `name: ${name}`,
    `description: ${desc}`,
    'version: 0.1.0',
    '---',
    '',
    `# ${name}`,
    '',
    '## 什么时候用',
    '',
    '（写触发条件：模型看到什么情况该调这个技能。）',
    '',
    '## 怎么做',
    '',
    '1. ',
    '2. ',
    '',
    '## 什么时候停',
    '',
    '（写清楚的边界，不然它会把这件事一直做下去。）',
    '',
  ].join('\n')
}

export function SkillListView({ skills, variant = 'plain', onChanged, onToggle }: {
  skills: Array<{ name: string; description: string; enabled?: boolean }>
  variant?: 'plain' | 'cards'
  /** 新建/删除成功后通知调用方重新读目录（列表数据在调用方手里，这里不自己维护） */
  onChanged?: () => void
  /**
   * 开 / 关一个技能。`enabled !== undefined` 时才画开关——
   * 老调用方（不传 enabled）看到的仍是"只能编辑"的卡片，不会凭空多一个控件。
   */
  onToggle?: (name: string, enabled: boolean) => void
}) {
  const [editTarget, setEditTarget] = useState<string | null>(null)
  /* 一个技能里通常不止 SKILL.md：references/ 下还有禁词表、好例坏例、深规则、段落池。
   * 它们同样是"会被送到模型面前"的文字，所以要能在这里直接改，而不是让作家去翻文件管理器。
   * editFile 是相对技能目录的路径（默认 SKILL.md）。 */
  const [editFile, setEditFile] = useState('SKILL.md')
  const [skillFiles, setSkillFiles] = useState<string[]>(['SKILL.md'])
  const [editContent, setEditContent] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [busy, setBusy] = useState(false)
  const [opError, setOpError] = useState<string | null>(null)
  const [usage, setUsage] = useState<{ count: number; sample: string; where: string[] }>({ count: 0, sample: '', where: [] })
  const home = host.homeDir

  const openEdit = useCallback(async (name: string) => {
    setEditTarget(name)
    setEditFile('SKILL.md')
    setOpError(null)
    // 列这个技能目录下的可改文件：SKILL.md + references/*.md（列不出来就只给 SKILL.md）
    try {
      const list = (await host.invoke('fs:list-dir', `${home}/${REL_WUQIAO_SKILLS}/${name}/references`)) as
        | Array<{ name?: string }>
        | null
      const refs = (list || [])
        .map((f) => f?.name || '')
        .filter((n) => /\.md$/i.test(n))
        .sort()
        .map((n) => `references/${n}`)
      setSkillFiles(['SKILL.md', ...refs])
    } catch {
      setSkillFiles(['SKILL.md'])
    }
    try {
      const r = await host.invoke('fs:read-file', `${home}/${REL_WUQIAO_SKILLS}/${name}/SKILL.md`) as { content: string }
      setEditContent(r?.content || '')
    } catch { setEditContent('') }
    // 「怎么使用」：问 AGENTS.md，而不是让作家自己去翻
    void readAgentsMd(home).then(md => setUsage(skillUsage(md, name)))
  }, [home])

  /* 切到同一个技能里的另一份文件（references/ 下的禁词表、好例坏例、深规则、段落池）。
   * 它们跟 SKILL.md 一样会被送到模型面前，所以同一个编辑器里能直接改，不用去翻文件管理器。 */
  const openSkillFile = useCallback(async (name: string, rel: string) => {
    setEditFile(rel)
    setSaveError(null)
    try {
      const r = await host.invoke('fs:read-file', `${home}/${REL_WUQIAO_SKILLS}/${name}/${rel}`) as { content?: string }
      setEditContent(r?.content || '')
    } catch { setEditContent('') }
  }, [home])

  /* 修「**保存失败看起来像保存成功**」。
   *
   * 这里有个隐蔽的机制问题：
   *   `await host.invoke('fs:write-file', …)` 失败时**返回 `{success:false}`、不抛错**，
   *   而 `setEditTarget(null)`（关掉编辑器）**就写在 try 里紧接着它** ——
   *   于是**写失败时编辑器照样关闭，界面和"保存成功"完全一样**。
   *   空 catch 的兜底接不住 —— **因为根本没抛。**
   *
   * 修法：看返回值；**只有真的写成功才关编辑器**，失败就把原因显示在标题栏上。
   * 全项目 19 处裸写盘调用里，这一处是"失败和成功同形"最彻底的一个。
   * 在块注释里**写出注释起止符的字面符号**会提前终止这个块注释，tsc 报一串语法错。
   *    **这个项目为此翻过好几次车**：
   *   引用起止符原文 = 自伤。要描述它，就用文字说"星号加斜杠"，别写实际符号。 */
  const [saveError, setSaveError] = useState<string | null>(null)

  const save = useCallback(async () => {
    if (!editTarget) return
    setSaveError(null)
    try {
      const r = await host.invoke('fs:write-file', `${home}/${REL_WUQIAO_SKILLS}/${editTarget}/${editFile}`, editContent)
      if (!r?.success) {
        setSaveError(r?.error || '保存失败（未知原因）')
        return // ★ 不关编辑器 —— 用户的内容还在，可以重试或复制出去
      }
      /* 顺手写回仓库真源（和 scripts/sync-wuqiao-config.cjs 的仓库侧同一个位置）。
       * 只写现场的话，下次 sync 会把这里改的盖回去，作家白改。 */
      const rel = `${REL_WUQIAO_SKILLS}/${editTarget}/${editFile}`
      const rw = (await host.invoke('prompt:write-repo', rel, editContent)) as { success?: boolean; error?: string } | null
      if (!rw?.success) setSaveError(`现场已保存，但仓库那份没写进去：${rw?.error || '未知原因'}——下次 sync 会盖回来`)
      setEditTarget(null)
      onChanged?.()
    } catch (e) {
      setSaveError(String(e))
    }
  }, [editTarget, editFile, editContent, home, onChanged])

  /**
   * 新建技能。
   * 顺序不能反：**先 mkdir 再写文件** —— fs:write-file 不会替你建父目录，
   * 反过来写会得到一个"目录不存在"的错，看起来像权限问题。
   * 存在性检查必须在 mkdir **之后**做不了（mkdir recursive 不会报已存在），
   * 所以在写之前用 fs:check-exists 看一眼 SKILL.md 在不在。
   */
  const createSkill = useCallback(async () => {
    const name = newName.trim()
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) {
      setOpError('名字只能用小写英文、数字和连字符，2-31 个字符（不能用中文/空格）')
      return
    }
    setBusy(true)
    setOpError(null)
    try {
      const rel = `${home}/${skillFileRel(name)}`
      const existed = await host.invoke('fs:check-exists', rel).catch(() => false) as boolean
      if (existed) {
        setOpError(`已经有一个叫 ${name} 的技能了，换个名字（或直接点开它编辑）`)
        return
      }
      const dir = `${home}/${REL_WUQIAO_SKILLS}/${name}`
      const mk = await host.invoke('fs:mkdir', dir) as { success?: boolean; error?: string }
      if (!mk?.success) {
        setOpError(mk?.error || '建目录失败')
        return
      }
      const w = await host.invoke('fs:write-file', rel, skillTemplate(name, newDesc.trim())) as { success?: boolean; error?: string }
      if (!w?.success) {
        setOpError(w?.error || '写 SKILL.md 失败')
        return
      }
      cachedAgentsMd = null // 名字变了，使用情况要重算
      setCreating(false)
      setNewName('')
      setNewDesc('')
      onChanged?.()
      void openEdit(name)
    } catch (e) {
      setOpError(String(e))
    } finally {
      setBusy(false)
    }
  }, [newName, newDesc, home, onChanged, openEdit])

  /** 删除技能：**先确认再删**，删的是整个目录，不可撤销 */
  const deleteSkill = useCallback(async (name: string) => {
    const yes = await confirm(
      `删除技能「${name}」？\n\n整个目录会一起删掉：~/.config/wuqiao/skills/${name}/，删了不能撤销。\n只是暂时不想用它的话，把 SKILL.md 的 description 改掉就行。`,
      { title: '删除技能', confirmText: '删除', danger: true },
    )
    if (!yes) return
    setBusy(true)
    setOpError(null)
    try {
      const r = await host.invoke('skill:delete', name) as { success?: boolean; error?: string }
      if (!r?.success) {
        setSaveError(r?.error || '删除失败（未知原因）')
        return
      }
      cachedAgentsMd = null
      setEditTarget(null)
      onChanged?.()
    } catch (e) {
      setSaveError(String(e))
    } finally {
      setBusy(false)
    }
  }, [onChanged])

  if (creating) {
    return (
      <div className="flex flex-col gap-2 p-3">
        <div className="flex items-center gap-1.5 ui-body">
          <Plus size={12} style={{ color: 'var(--color-accent)' }} />
          <span className="font-medium" style={{ color: 'var(--color-text)' }}>新建技能</span>
        </div>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="名字（小写英文+连字符，例：scene-pacing）"
          className="w-full rounded-xl px-2 py-1.5 ui-body outline-none"
          style={{ backgroundColor: 'var(--color-editor-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
        />
        <input
          value={newDesc}
          onChange={(e) => setNewDesc(e.target.value)}
          placeholder="一句话说清它干什么（会写进 SKILL.md 的 description）"
          className="w-full rounded-xl px-2 py-1.5 ui-body outline-none"
          style={{ backgroundColor: 'var(--color-editor-bg)', color: 'var(--color-text)', border: '1px solid var(--color-border)' }}
        />
        {opError && (
          <p className="ui-caption" style={{ color: 'var(--color-danger, #e5484d)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{opError}</p>
        )}
        <div className="flex items-center gap-2">
          <button
            onClick={() => void createSkill()}
            disabled={busy}
            className="flex items-center gap-1 px-2.5 py-1 rounded-xl ui-caption disabled:opacity-40"
            style={{ backgroundColor: 'var(--color-accent)', color: '#fff' }}
          >
            <Check size={11} /> 建好并打开
          </button>
          <button onClick={() => { setCreating(false); setOpError(null) }} className="ui-caption px-2 py-1 rounded-xl hover:opacity-70" style={{ color: 'var(--color-text-muted)' }}>
            取消
          </button>
          <span className="ui-caption ml-auto opacity-60" style={{ color: 'var(--color-text-muted)' }}>
            会建在 ~/.config/wuqiao/skills/
          </span>
        </div>
      </div>
    )
  }

  if (editTarget) {
    return (
      <div className="flex flex-col h-[260px]">
        {/* 允许换行 + 名字给最小可读宽度：空间不够时按钮先掉到下一行，
            否则名字会被挤成零宽，一个字一行（竖着）。 */}
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 ui-body" style={{ color: 'var(--color-text-secondary)' }}>
          <button onClick={() => setEditTarget(null)} className="flex items-center gap-1 hover:opacity-70 rounded-xl px-1 py-0.5">
            <X size={12} /> 返回
          </button>
          <span className="ml-auto font-medium" style={{ color: 'var(--color-text)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: '7em', flex: '1 1 7em' }}>技能: {editTarget}</span>
          {/* 保存失败要说出来（原来失败静默 + 编辑器关闭，和成功同形） */}
          {saveError && (
            <span className="ui-caption" style={{ color: 'var(--color-danger, #e5484d)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              没存上：{saveError}
            </span>
          )}
          <button
            onClick={() => void deleteSkill(editTarget)}
            disabled={busy}
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded ui-caption disabled:opacity-40"
            style={{ color: 'var(--color-danger, #e5484d)' }}
            title="删除这个技能（整个目录）"
          >
            <Trash2 size={10} /> 删除
          </button>
          <button
            onClick={() => void save()}
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded ui-caption"
            style={{ backgroundColor: 'var(--color-accent)', color: '#fff' }}
          >
            <Check size={10} /> 保存
          </button>
        </div>
        {/* 「怎么使用」——AGENTS.md 里没点名 = 模型不知道什么时候该调它 */}
        {usage.count === 0 ? (
          <p className="ui-caption px-3 pb-1" style={{ color: 'var(--color-danger, #e5484d)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            AGENTS.md 里一次都没提到这个技能 —— 模型不知道什么时候该用它。想让它生效，去 AGENTS.md 的技能路由表里加一行，或在自己的 description 里写清触发条件。
          </p>
        ) : (
          <div className="px-3 pb-1">
            <p className="ui-caption opacity-60" style={{ color: 'var(--color-text-muted)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              AGENTS.md 里提到 {usage.count} 次 —— 模型在下面这几步会想起它：
            </p>
            {usage.where.map((line, i) => (
              <p
                key={i}
                className="ui-caption opacity-50"
                style={{ color: 'var(--color-text-muted)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
              >
                · {line.length > 90 ? line.slice(0, 90) + '…' : line}
              </p>
            ))}
          </div>
        )}
        <div style={{ height: 1, backgroundColor: 'var(--color-border)' }} />
        {skillFiles.length > 1 && (
          <div className="flex flex-wrap items-center gap-1 px-3 py-1.5">
            {skillFiles.map((f) => (
              <button
                key={f}
                onClick={() => void openSkillFile(editTarget!, f)}
                className="px-1.5 py-0.5 rounded ui-caption"
                style={f === editFile
                  ? { backgroundColor: 'var(--color-accent)', color: '#fff' }
                  : { color: 'var(--color-text-muted)', backgroundColor: 'var(--color-hover)' }}
                title={f}
              >
                {f.replace(/^references\//, '')}
              </button>
            ))}
          </div>
        )}
        <textarea
          value={editContent}
          onChange={(e) => setEditContent(e.target.value)}
          spellCheck={false}
          className="flex-1 w-full resize-none outline-none p-3 ui-body leading-relaxed"
          style={{ backgroundColor: 'var(--color-editor-bg)', color: 'var(--color-text)', fontFamily: 'monospace' }}
        />
      </div>
    )
  }

  /* 第二种形态：**卡片网格**（`variant === 'cards'`）。
   *
   * 为什么加这个分支，而不是把列表交给调用方去渲染：
   *   `openEdit` / `save` / 那个"保存失败不能看起来像保存成功"的修复**都在这个组件里**
   *   （看上面 save 的注释：fs:write-file 失败是返回 {success:false} 而不抛）。
   *   **把列表挪出去 = 得把这些状态也挪出去 = 动到那段修复。**
   *   → 所以正确做法是：**渲染在这里分叉，状态和逻辑一个字不动。**
   *
   * 卡片按两列网格排：
   *     `ul.cards` 两列网格 → `li.card` → `button.cardContent`（**整卡是按钮**）
   *     里面 cardMainRow（标题 + trailing）/ cardDescription（收起时 2 行截断）
   *   技能卡**没有可展开的详情**，所以点击 = 直接进编辑器，不挂 data-open。
   *   「新建」做成一格虚线卡（**不塞进工具栏**）：两列网格里多一格最不突兀，
   *     而且它和别的卡同尺寸，用户一眼就知道"这里还能加一个"。 */
  if (variant === 'cards') {
    const hasToggle = typeof onToggle === 'function'
    return (
      <ul className="wq-plugin-cards">
        {skills.map(skill => {
          const enabled = skill.enabled !== false
          return (
            <li key={skill.name} className="wq-plugin-card" style={{ position: 'relative' }}>
              <button
                type="button"
                className="wq-plugin-card-content"
                onClick={() => void openEdit(skill.name)}
                title={`编辑 ${skill.name}`}
                /* 开关压在右上角，正文让出位置——否则长名字会被开关盖住 */
                style={{ paddingRight: hasToggle ? 54 : 14, opacity: enabled ? 1 : 0.55 }}
              >
                <span className="wq-plugin-card-main-row">
                  <span className="wq-plugin-card-title">{skill.name}</span>
                  {!hasToggle && (
                    <span className="wq-plugin-card-trailing">
                      <Pencil size={12} strokeWidth={1.5} />
                    </span>
                  )}
                </span>
                {skill.description && (
                  <span className="wq-plugin-card-desc">
                    {enabled ? skill.description : `已停用 · ${skill.description}`}
                  </span>
                )}
              </button>
              {/* 开关是卡的兄弟节点，不是按钮的子节点：button 里套 button 是无效结构，
                  点击也会互相触发。absolute 定位让它"浮"在卡上，语义仍然是独立控件。 */}
              {hasToggle && (
                <span
                  style={{ position: 'absolute', top: 12, right: 12, zIndex: 1 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <Switch
                    on={enabled}
                    onFlip={(next) => onToggle?.(skill.name, next)}
                    aria-label={`${enabled ? '停用' : '启用'} ${skill.name}`}
                  />
                </span>
              )}
            </li>
          )
        })}
        <li className="wq-plugin-card">
          <button
            type="button"
            className="wq-plugin-card-content"
            onClick={() => { setCreating(true); setOpError(null) }}
            title="新建技能"
            style={{ borderStyle: 'dashed', opacity: 0.75 }}
          >
            <span className="wq-plugin-card-main-row">
              <span className="wq-plugin-card-title" style={{ fontWeight: 400 }}>＋ 新建技能</span>
              <span className="wq-plugin-card-trailing"><Plus size={12} strokeWidth={1.5} /></span>
            </span>
            <span className="wq-plugin-card-desc">建一个 SKILL.md，写清什么时候用、怎么做、什么时候停</span>
          </button>
        </li>
      </ul>
    )
  }

  return (
    <div className="px-3 py-2">
      <div className="flex items-center gap-1.5 mb-1">
        <Sparkles size={12} style={{ color: 'var(--color-accent)' }} />
        <span className="ui-caption font-medium" style={{ color: 'var(--color-text)' }}>技能</span>
        <span className="ui-caption ml-auto opacity-50">{skills.length} 个 · 按需加载</span>
        <button
          onClick={() => { setCreating(true); setOpError(null) }}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-xl ui-caption hover:opacity-70"
          style={{ color: 'var(--color-accent)' }}
          title="新建技能"
        >
          <Plus size={10} /> 新建
        </button>
      </div>
      {skills.length === 0 ? (
        <p className="ui-caption py-1 opacity-60" style={{ color: 'var(--color-text-muted)' }}>
          暂无技能（~/.config/wuqiao/skills/）
        </p>
      ) : (
        <div className="space-y-1 max-h-[200px] overflow-y-auto">
          {skills.map(skill => (
            <div
              key={skill.name}
              className="flex items-start gap-2 px-2 py-1.5 rounded-xl ui-body"
              style={{ backgroundColor: 'var(--color-hover)' }}
            >
              <Sparkles size={11} className="flex-shrink-0 mt-0.5" style={{ color: 'var(--color-accent)' }} />
              <div className="flex-1 min-w-0">
                <div className="font-medium" style={{ color: 'var(--color-text)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: '7em' }}>{skill.name}</div>
                {skill.description && (
                  <div className="ui-caption line-clamp-2 opacity-60" style={{ color: 'var(--color-text-muted)' }}>
                    {skill.description}
                  </div>
                )}
              </div>
              <button onClick={() => void openEdit(skill.name)} className="p-1 rounded hover:opacity-70 flex-shrink-0" title={`编辑 ${skill.name}`}>
                <Pencil size={11} style={{ color: 'var(--color-text-muted)' }} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ===== 人设编辑器（单独放最后——textarea 直接编辑） =====

/** 模块级缓存：组件重挂（子视图切换）不重新读文件——丝滑 */
let cachedPersona: { path: string; content: string; ts: number } | null = null

/** 预加载人设到缓存（AgentHeader 挂载/切项目时调用——Dialog 第一次打开也一次性显示） */
export function preloadPersona(path: string): void {
  if (cachedPersona && cachedPersona.path === path) return
  host.invoke('fs:read-file', path)
    .then((r) => { cachedPersona = { path, content: r?.content || '', ts: Date.now() } })
    .catch(() => { cachedPersona = { path, content: '', ts: Date.now() } })
}

export function PersonaEditor() {
  const assistantName = useAssistantName()
  // V61: 助手人设是全局的（~/.config/wuqiao/AGENTS.md——所有书共享——人设唯一位置）
  const personaHome = host.homeDir
  const personaPath = personaHome ? `${personaHome}/${REL_WUQIAO_AGENTS}` : ''
  // V61: useState 初始化直接用缓存——挂载第一帧就是内容（无占位/无两帧卡顿）
  const cachedHit = (): { content: string } | null => {
    if (cachedPersona && cachedPersona.path === personaPath) {
      return { content: cachedPersona.content }
    }
    return null
  }
  const init = cachedHit()
  const [content, setContent] = useState(init?.content ?? '')
  const [loaded, setLoaded] = useState(!!init)
  const [saved, setSaved] = useState(!!init)
  /* 读/写失败必须显示出来：静默失败时界面和成功同形，用户会以为人设是空的。 */
  const [ioError, setIoError] = useState<string | null>(null)

  useEffect(() => {
    if (!personaPath) return
    let alive = true
    if (!init) queueMicrotask(() => { if (alive) setLoaded(false) })
    host.invoke('fs:read-file', personaPath)
      .then((r) => {
        if (alive) {
          // 读失败时 r.success === false（**不抛错**），所以也要看返回值
          if (r && r.success === false) {
            setIoError(`读人设失败：${r.error || '未知原因'}`)
            setLoaded(true)
            return // ★ 不要 setSaved(true) —— 没读到内容就别装作"已保存"
          }
          setIoError(null)
          const c = r?.content || ''
          cachedPersona = { path: personaPath, content: c, ts: Date.now() }
          setContent(c); setLoaded(true); setSaved(true)
        }
      })
      /* 读失败必须说原因：把内容清空还标成「已保存」，界面和读成功同形（只是空的），
       * 用户会以为人设是空的、甚至去覆盖它。 */
      .catch((e) => {
        if (alive) {
          setIoError(`读人设失败：${String(e)}`)
          setContent(''); setLoaded(true)
        }
      })
    return () => { alive = false }
  }, [personaPath])

  const save = useCallback(async () => {
    if (!personaPath) return
    try {
      const r = await host.invoke('fs:write-file', personaPath, content)
      /* 看返回值 —— `fs:write-file` 失败时是「返回 {success:false}」不是「抛错」，
         所以原来的 catch 兜不住它，界面会停在「· 未保存」而**用户不知道为什么**。
         现在把原因说出来。 */
      if (!r?.success) {
        setIoError(`存人设失败：${r?.error || '未知原因'}`)
        return
      }
      setIoError(null)
      cachedPersona = { path: personaPath, content, ts: Date.now() }
      setSaved(true)
    } catch (e) {
      setIoError(`存人设失败：${String(e)}`)
    }
  }, [personaPath, content])

  return (
    <div>
      {/* 标题行：名称 + 文件名 chip + 右侧字数。
          原来是「名称 · 字数 · AGENTS.md」挤成一条，字数一长就和文件名粘在一起；
          拆成左侧「名称 + chip」、右侧「字数」两组，扫一眼知道改的是哪个文件。 */}
      <div className="wq-pr-head">
        <div className="wq-pr-titleWrap">
          <span className="wq-pr-mainTitle">{assistantName}人设</span>
          <span className="wq-pr-chip">AGENTS.md</span>
        </div>
        <span className="wq-pr-mainCount">
          {loaded ? `${content.replace(/\s+/g, '').length.toLocaleString()} 字` : '读取中…'}
        </span>
      </div>
      {/* 读/写失败要显示出来（原来读失败会标成"已保存"、写失败只停在"未保存"，都不说原因） */}
      {ioError && (
        <p className="wq-pr-error">
          {ioError}
        </p>
      )}
      {loaded ? (
        <>
      {/* 固定约 6 行、框内滚动（与「写作要求」同高），同类 `.wq-pr-textarea`。
          两个框 + 高级折叠要在 620px 高的设置面板里一屏放下。 */}
          <textarea
            value={content}
            onChange={(e) => { setContent(e.target.value); setSaved(false) }}
            spellCheck={false}
            placeholder={`${assistantName}身份/行为准则/写章铁律（AGENTS.md）……`}
            className="wq-pr-textarea"
          />
          <div className="wq-pr-foot">
            <span className="wq-pr-note">{saved ? '已保存' : '有改动，尚未保存'}</span>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saved}
              className="wq-pr-action is-primary"
            >
              <Check size={11} /> 保存人设
            </button>
          </div>
        </>
      ) : (
        <div className="wq-pr-textarea is-loading">
          加载人设中……
        </div>
      )}
    </div>
  )
}
