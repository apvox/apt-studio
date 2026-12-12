import { useRef, useState, type FocusEvent } from 'react'
import { Download, Plus, X } from 'lucide-react'
import type { ModelProfile, ProviderConfig } from '../../../shared/ipc-channels'
import { randomUUID } from '../../../utils/id'
import { host } from '../../../services/ipc-client'
import { Button } from '../../ui/Button'
import { useCompositionGuard } from '../../panels/agent/input-composition'
import { ModelCard } from './ModelCard'
import { MODEL_PROVIDER_LABEL } from './labels'

/**
 * 提供商行 —— 端点 + 只写密钥 + 模型列表
 *
 * 主字段是单独一个 API 密钥输入框，页面不询问环境变量名；密钥以只写方式存入，
 * 全程不回显机密内容。
 * 没有独立的凭据存储，密钥仍在 ModelProfile.apiKey 上 —— 但入口只有一个：
 * 就是这里。模型表单里已经没有密钥字段了（见 ModelForm 里那段说明）。
 */
export function ProviderRow({
  providerConfig, models, purposes, open, onOpenChange, onSaveModel, onSaveProvider, onDeleteModel, onDeleteProvider, onUpsertModels,
}: {
  providerConfig: ProviderConfig
  models: ModelProfile[]
  /** 当前分节用途：给空提供商新加模型时，模型要落在这个分节里 */
  purposes: ModelProfile['purposes']
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaveModel: (model: ModelProfile) => void
  onSaveProvider: (provider: ProviderConfig) => Promise<boolean>
  /** 删掉整个提供商（配置 + 其下全部模型）。模型删空本身不会走到这里。 */
  onDeleteProvider: (providerId: string) => void
  // 回调必须接收具体模型：无参回调会让一组里所有卡片共用同一个，
  //   点第 2 个模型的删除会删掉第 1 个。
  onDeleteModel: (model: ModelProfile) => void
  onUpsertModels: (models: ModelProfile[]) => Promise<boolean>
}) {
  /**
   * 一张卡同一时间只有一个编辑器。开关由父级持有，切换服务商时先关掉上一张，
   * 不把两份草稿同时摊在页面上；同一时间只保留一个编辑器。
   */
  const customOpen = open
  const setCustomOpen = onOpenChange
  /* 中文输入法组词期间的回车只上屏选词，不触发"添加模型"（见 input-composition.ts）。
     这里原本只有助手输入框做了守卫，设置页这几处一直在"打完一个词按回车就提交"。 */
  const guard = useCompositionGuard()
  // 只写：draftKey 的初值永远是空串，保存后立刻清回空串。
  //   页面全程不持有、不回显密钥 —— 这是"只写"的实现方式。
  const [draftKey, setDraftKey] = useState('')
  // 真实地址从提供商实体上取，不再从第一条模型上反推。
  const realUrl = providerConfig.baseUrl.replace(/\/+$/, '')
  const [draftUrl, setDraftUrl] = useState(realUrl)
  const [draftName, setDraftName] = useState(providerConfig.providerLabel || '')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [addingModel, setAddingModel] = useState(false)
  const [newModelName, setNewModelName] = useState('')
  const [newModelDisplayName, setNewModelDisplayName] = useState('')
  const skipDraftCommitRef = useRef(false)
  /**
   * 端点目录：拉取当前端点可用的模型，回复先进入可搜索选择器，
   * 只有点击「添加所选」才会写入；未保存端点和密钥也可以先拉取。
   */
  const [catalog, setCatalog] = useState<Array<{
    id: string; name: string; reasoning?: ModelProfile['reasoning']
    contextWindow?: number; maxTokens?: number; input?: Array<'text' | 'image'>
  }>>([])
  const [fetching, setFetching] = useState(false)
  const [catalogErr, setCatalogErr] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)

  const provider = providerConfig.provider
  // 用户给这一组起的名字（custom 才有）——行头显示它，而不是桶名
  const providerLabel = providerConfig.providerLabel
  const providerHost = (() => { try { return new URL(realUrl).host } catch { return '' } })()
  // 内置服务商用品牌名（DeepSeek / OpenRouter），自定义服务商才退回主机名。
  const displayName = providerLabel
    || (provider !== 'custom' ? MODEL_PROVIDER_LABEL(provider) : (providerHost || MODEL_PROVIDER_LABEL(provider)))
  const hasKey = !!providerConfig.apiKey
  const urlChanged = draftUrl.trim().replace(/\/+$/, '') !== realUrl
  const keyChanged = draftKey.trim().length > 0

  /** 搜索同时匹配模型 id 与可选显示名称 */
  const matched = catalog.filter((m) => {
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q)
  })

  const existingIds = new Set(models.map((m) => m.modelName))

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })

  const handleFetchCatalog = async () => {
    if (fetching) return
    setFetching(true); setCatalogErr(''); setNote('')
    try {
      // 用行上当前输入的端点/密钥，还没保存也能先拉取
      const keyForFetch = draftKey.trim() || providerConfig.apiKey || ''
      const r = await host.invoke('llm:fetch-models', { baseUrl: draftUrl.trim(), apiKey: keyForFetch })
      if (r.success && r.models?.length) {
        setCatalog(r.models)
        setPicked(new Set())
        setQuery('')
      } else if (r.success && r.emptyCatalog) {
        setCatalogErr('这个端点没有返回模型列表（不是网络问题）。请手动填写模型 ID。')
      } else {
        setCatalogErr(r.error || '拉取失败，请检查端点和密钥')
      }
    } catch (e) {
      setCatalogErr(e instanceof Error ? e.message : String(e))
    } finally {
      setFetching(false)
    }
  }

  const handleAddPicked = async () => {
    if (adding || picked.size === 0) return
    setAdding(true); setNote(''); setErr('')
    try {
      const additions: ModelProfile[] = []
      for (const m of catalog) {
        if (!picked.has(m.id)) continue
        if (existingIds.has(m.id)) continue   // 已存在的行不重复加，保留用户调整过的值
        additions.push({
          id: randomUUID(),
          name: m.name || m.id,
          provider,
          protocol: providerConfig.protocol,
          modelName: m.id,                      // 勾选与配置一律用原始模型 id
          // 新模型直接继承提供商实体，URL/密钥不再从第一条模型上摸。
          baseUrl: providerConfig.baseUrl,
          apiKey: providerConfig.apiKey,
          providerId: providerConfig.id,
          providerLabel: providerConfig.providerLabel,
          temperature: 0.7,
          maxTokens: m.maxTokens,   // undefined = 用提供商默认值，不替用户拍 4096
          purposes,
          origin: 'catalog',   // 从端点目录勾选添加的
          // 目录声明的元数据一并带上；没声明就不填（不编）
          ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
          ...(m.reasoning ? { reasoning: m.reasoning } : {}),
          // 目录声明的输入类型也要跟着走。
          //   只带 contextWindow + reasoning 会把 `input` 漏掉 ——
          //   从目录添加的模型就不知道自己是文本还是图文，
          //   只能退到回退链的最后一档（文本），上游明明声明了图文也白声明。
          //   回退链第一档是已安装模型的输入类型，所以这一份必须在添加时就带过来。
          ...(m.input && m.input.length ? { input: m.input } : {}),
        })
      }
      if (!additions.length) { setNote('所选模型都已在列表里了。'); return }
      await onUpsertModels([...models, ...additions])
      setNote(`已添加 ${additions.length} 个模型。`)
      setPicked(new Set())
      setCatalog([])
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setAdding(false)
    }
  }

  const discardAddModel = () => {
    setAddingModel(false)
    setNewModelName('')
    setNewModelDisplayName('')
  }

  const handleAddNewModel = () => {
    const id = newModelName.trim()
    // 空行直接丢弃，不存空模型、也不留占位。
    if (!id) {
      discardAddModel()
      return
    }
    if (existingIds.has(id)) {
      setErr('这个模型已经在列表里了。')
      return
    }
    const picked = catalog.find((m) => m.id === id)
    setErr('')
    onSaveModel({
      id: randomUUID(),
      // 显示名留空时，用目录里的官方名；目录也没有就用模型 ID。
      name: newModelDisplayName.trim() || picked?.name || id,
      provider,
      protocol: providerConfig.protocol,
      modelName: id,
      baseUrl: providerConfig.baseUrl,
      apiKey: providerConfig.apiKey,
      providerId: providerConfig.id,
      providerLabel: providerConfig.providerLabel,
      temperature: 0.7,
      maxTokens: picked?.maxTokens,
      purposes,
      origin: picked ? 'catalog' : 'user',
      ...(picked?.contextWindow ? { contextWindow: picked.contextWindow } : {}),
      ...(picked?.reasoning ? { reasoning: picked.reasoning } : {}),
      ...(picked?.input && picked.input.length ? { input: picked.input } : {}),
    })
    discardAddModel()
  }

  /**
   * 焦点整行移出时结算草稿：
   *   · 填了模型 ID → 保存；没填 → 直接丢掉，不留空占位。
   *   · 点行内「添加」/「取消」不算移出，交给按钮自己的 onClick。
   *   · 点编辑器底部「取消」时先置 skip，不要把随手输的 ID 误存进去。
   */
  const handleAddRowBlur = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null
    if (next && e.currentTarget.contains(next)) return
    if (skipDraftCommitRef.current) {
      skipDraftCommitRef.current = false
      return
    }
    handleAddNewModel()
  }

  const handleSave = async () => {
    if (busy) return
    setErr(''); setNote('')
    if (provider === 'custom' && !draftName.trim()) {
      setErr('请填写服务商名称。')
      return
    }
    const nameChanged = draftName.trim() !== (providerConfig.providerLabel || '')
    // 地址不能改成空串：它是这个提供商的端点事实。
    if (urlChanged && !draftUrl.trim()) { setErr('API 地址不能为空'); return }
    if (!urlChanged && !keyChanged && !nameChanged) { setNote('没有改动。'); return }
    setBusy(true)
    const nextUrl = draftUrl.trim().replace(/\/+$/, '')
    const nextKey = draftKey.trim()
    const nextProvider: ProviderConfig = {
      ...providerConfig,
      ...(urlChanged && nextUrl ? { baseUrl: nextUrl } : {}),
      // 留空 = 不改，不是清空。只写输入框的语义必须是"填了才覆盖"，
      //    否则每次保存都会把已有密钥抹掉。
      ...(keyChanged ? { apiKey: nextKey } : {}),
      ...(provider === 'custom' ? { providerLabel: draftName.trim() } : {}),
    }
    if (!nextProvider.providerLabel) delete nextProvider.providerLabel
    try {
      const ok = await onSaveProvider(nextProvider)
      setDraftKey('')            // 立刻清空，不留回显
      if (ok) {
        setNote(
          urlChanged
            ? '已保存。端点改了，这个提供商下的模型会一起跟到新端点。'
            : `已保存，应用到 ${models.length} 个模型（密钥不会回显）。`
        )
      } else setErr('保存失败，请检查后再试。')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="wq-ms-rowCard">
      {/* 服务商卡收起态只保留身份：名字 + 状态 + 模型数 + 编辑。
          端点、密钥、模型列表都在展开后的编辑器里，卡片本身不再重复 URL 或模型名。
          操作：编辑常显；删除收进 hover 才出现的危险文字，避免两个按钮抢视线。 */}
      <div className="wq-ms-rowHead">
        <div className="wq-ms-providerInfo">
          <div className="wq-ms-providerTitle">
            <span className="wq-ms-rowName">{displayName}</span>
            <span
              className={`wq-ms-statusPill${hasKey ? ' is-ok' : ' is-idle'}`}
              title={hasKey ? '已配置 API 密钥' : '未配置 API 密钥'}
            >
              <span className="wq-ms-credentialDot" aria-hidden="true" />
              {hasKey ? '已配置' : '未配置'}
            </span>
            <span className="wq-ms-providerCount">{models.length} 个模型</span>
          </div>
        </div>
        <span className="wq-ms-rowActions">
          <button
            type="button"
            className="wq-ms-secondaryButton"
            onClick={() => setCustomOpen(!customOpen)}
            aria-expanded={customOpen}
          >
            {customOpen ? '收起' : '编辑'}
          </button>
          {/* 删除收进 hover 才出现的危险文字：它不常点，常显会抢走「编辑」的注意力。
              删这张卡 = 删提供商实体连同其下全部模型（模型删空不会删提供商，只有点这里才清），
              所以仍要二次确认。键盘聚焦时同样可见（:focus-visible 由 CSS 放行）。 */}
          <button
            type="button"
            className="wq-ms-dangerButton wq-ms-providerDanger"
            onClick={() => void onDeleteProvider(providerConfig.id)}
          >
            删除
          </button>
        </span>
      </div>

      {/* 收起态只保留服务商身份和数量；模型名放进「编辑」里看，卡片不铺一行模型 ID。 */}

      {/* 端点 + 只写密钥 —— 折叠区（收起时只是隐藏，不卸载 → 草稿不丢）
          字段顺序固定为「名称（自定义）→ API 地址 → API 密钥」，
          不把地址再当作标题重复一遍。 */}
      {customOpen && (
      <div className="wq-ms-editor">
      {provider === 'custom' && (
        <div className="wq-ms-field">
          <span className="wq-ms-fieldLabel">服务商名称</span>
          <input
            className="wq-ms-input"
            type="text"
            value={draftName}
            aria-required="true"
            onChange={(ev) => setDraftName(ev.target.value)}
            placeholder="如：服务商名称"
          />
        </div>
      )}
      <div className="wq-ms-field">
        <span className="wq-ms-fieldLabel">API 地址</span>
        <input
          className="wq-ms-input"
          type="text"
          value={draftUrl}
          onChange={(e) => setDraftUrl(e.target.value)}
          placeholder="https://api.deepseek.com"
        />
      </div>
      <div className="wq-ms-field">
        <div className="wq-ms-fieldHead">
          <span className="wq-ms-fieldLabel">API 密钥</span>
          <span className={'wq-ms-fieldHint' + (hasKey ? ' is-ok' : '')}>
            {hasKey ? '已保存' : '未保存'}
          </span>
        </div>
        <input
          className="wq-ms-input"
          type="password"
          value={draftKey}
          onChange={(e) => setDraftKey(e.target.value)}
          autoComplete="new-password"
          placeholder={hasKey ? '留空则保持不变' : 'sk-...'}
        />
      </div>
      {note && <p className="wq-ms-savedNotice">{note}</p>}
      {err && <p className="wq-ms-error">{err}</p>}

      {/* 模型列表的容器按分组语义划分（`.wq-ms-modelList`）。
          一个服务商 = 一张 `rowCard`（radius-xl · padding 12px 14px），
          展开的编辑器渲染在同一张 rowCard 内部；
          里面的模型条目是 `modelEntry`（0.5px 边 · radius-lg（小一号）· padding 6px），
          不是又一张完整卡片。
          模型条目若也做成完整卡片就是卡片套卡片，两层一样的圆角/边框/留白，看不出谁是外层。
          模型条目用 `.wq-ms-modelEntry`（轻一层），这一组用 `.wq-ms-modelList`（gap 8px）。 */}
      <div className="wq-ms-modelList">
        {/* 模型列表头（.modelListHead：左标题 + 右动作）。
            「获取可用模型」和「+ 在此端点添加模型」不能做成两个 w-full 按钮 ——
              渲染出来是两条占满宽度的带边框横带，看着像输入框不像按钮，
              还会让这张卡片里多出两条"伪卡片"。
            改成一行：左边是"模型"标签，右边是两个正常宽度的小按钮。 */}
        <div className="wq-ms-modelListHead">
          {/* 这里只放标题组：左边 = <span 标题>模型</span> + <span 副标题>已自定义/沿用默认</span>；
              右边只在"已覆盖"时出现「恢复默认」链接按钮。动作按钮不塞在这个头里。 */}
          <div className="wq-ms-modelCatalogHeading">
            <span className="wq-ms-modelCatalogTitle">模型</span>
            <span className="wq-ms-modelCatalogMeta">{models.length} 个</span>
          </div>
        </div>
        {models.length === 0 && !addingModel && (
          <p className="wq-ms-fieldHint">模型已清空，地址和密钥仍保留。点「添加模型」直接复用。</p>
        )}
        {catalogErr && <div className="wq-sf-hint">{catalogErr}</div>}
        {(models.length > 0 || addingModel) && (
          <div className="wq-ms-modelEntries">
            {models.map((model) => (
              <ModelCard key={model.id} model={model}
                onSaveModel={(m) => onSaveModel(m)}
                onDelete={() => onDeleteModel(model)} />
            ))}
            {addingModel && (
              <div
                className="wq-ms-modelNewRow"
                onBlur={handleAddRowBlur}
              >
                <input
                  className="wq-ms-input"
                  type="text"
                  value={newModelName}
                  placeholder="模型 ID"
                  aria-label="新模型 ID"
                  autoFocus
                  onChange={(e) => setNewModelName(e.target.value)}
                  {...guard.compositionHandlers}
                  onKeyDown={(e) => {
                    if (guard.isGuarded(e)) return
                    if (e.key === 'Enter') handleAddNewModel()
                    if (e.key === 'Escape') discardAddModel()
                  }}
                />
                <input
                  className="wq-ms-input wq-ms-modelNewName"
                  type="text"
                  value={newModelDisplayName}
                  placeholder="显示名（可选）"
                  aria-label="新模型显示名"
                  onChange={(e) => setNewModelDisplayName(e.target.value)}
                  {...guard.compositionHandlers}
                  onKeyDown={(e) => {
                    if (guard.isGuarded(e)) return
                    if (e.key === 'Enter') handleAddNewModel()
                    if (e.key === 'Escape') discardAddModel()
                  }}
                />
                <div className="wq-ms-modelNewActions">
                  <button
                    type="button"
                    className="wq-ms-secondaryButton"
                    disabled={!newModelName.trim()}
                    onClick={handleAddNewModel}
                  >
                    添加
                  </button>
                  <button
                    type="button"
                    className="wq-ms-iconButton"
                    title="取消"
                    onClick={discardAddModel}
                  >
                    <X size={14} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {/* 加在行内而不是只放全局「新增」：
            密钥/端点输入框已经从模型表单里移走（消冗余），
            所以新建模型必须从这一组继承端点和密钥 —— 否则新模型是个空端点孤儿。
            这样"在这个端点下加一个模型"是唯一自然的入口。 */}
        {/* 获取可用模型 + 可搜索选择器：
            「获取可用模型」按钮在上面的模型列表头里（不再 w-full）；
              可搜索选择器仍在下面，catalog.length > 0 时出现。 */}

        {catalog.length > 0 && (
          <div className="wq-ms-catalog">
            <div className="wq-ms-catalogSearch">
              {/* 这个搜索框不能自挂 `className="h-7"`（28px）：同一个面板里
                  `.wq-ms-input` 是 32px、右下的 `<Button size="sm">` 是 24px，
                  三个高度要统一到 32px，换成同一套。
                  用裸 input 而不是 `<Input>`：后者的 28px / 12px 圆角 / 1px 实边
                    会和 `.wq-ms-input`（32px / 8px / 0.5px）抢同一个属性，谁赢看 CSS 源码顺序。 */}
              <input
                className="wq-ms-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索模型 ID 或名称"
              />
            </div>
            <div className="wq-ms-catalogBar">
              {/* 全选会加入可见结果，而取消全选会清空全部勾选，
                  以免意外采用隐藏结果。两个按钮语义刻意不对称。 */}
              <button className="ui-caption underline" onClick={() => setPicked((p) => new Set([...p, ...matched.map((m) => m.id)]))}>全选</button>
              <button className="ui-caption underline" onClick={() => setPicked(new Set())}>取消全选</button>
              <span className="ui-caption ml-auto" style={{ color: 'var(--color-text-muted)' }}>
                {picked.size} 已选 / 共 {catalog.length}
              </span>
              <Button size="sm" onClick={handleAddPicked} disabled={adding || picked.size === 0}>
                {adding ? '添加中...' : '添加所选'}
              </Button>
            </div>
            <div className="wq-ms-catalogList">
              {matched.length === 0 && (
                <div className="ui-caption px-2 py-3 text-center" style={{ color: 'var(--color-text-muted)' }}>没有匹配的模型</div>
              )}
              {matched.map((m) => {
                const already = existingIds.has(m.id)
                return (
                  <label key={m.id} className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-[var(--color-hover)]" title={m.name || m.id}>
                    <input type="checkbox" checked={picked.has(m.id)} disabled={already} onChange={() => toggle(m.id)} />
                    {/* 候选项使用等宽字体显示原始模型 id，以区分同名模型。
                        每行保持单行，悬停可查看模型名称，未提供名称时回退到完整 id。 */}
                    <span className="ui-caption font-mono truncate" style={{ color: 'var(--color-text)' }}>{m.id}</span>
                    {already && <span className="ui-caption shrink-0 ml-auto" style={{ color: 'var(--color-text-muted)' }}>已在列表</span>}
                  </label>
                )
              })}
            </div>
          </div>
        )}

        {/* 两个动作按钮放在列表下面：`addModelButton` 在 `modelList` 之外、之后。
            「获取可用模型」原本是表单里的动作（一次填一个模型），
              这里的"批量勾选添加"是本项目自己的功能，保留，但放在列表下面，
              不再用 w-full（w-full 会渲染成一条占满宽度的横带，看着像输入框）。 */}
        <div className="wq-ms-modelActions">
          <button
            type="button"
            className="wq-ms-secondaryButton"
            onClick={handleFetchCatalog}
            disabled={fetching || !draftUrl.trim()}
          >
            <Download size={12} strokeWidth={1.5} />{fetching ? '拉取中...' : '获取可用模型'}
          </button>
          <button
            type="button"
            className="wq-ms-addModelButton"
            disabled={addingModel}
            onClick={() => {
              setAddingModel(true)
              setNewModelName('')
              setNewModelDisplayName('')
              skipDraftCommitRef.current = false
              setErr('')
            }}
          >
            <Plus size={12} strokeWidth={1.5} />添加模型
          </button>
        </div>
      </div>
      {/* EditorFooter：取消 / 保存在编辑器最底部、靠右。
          结构和类名用 editorActions / secondaryButton / primaryButton。 */}
      <div className="wq-ms-editorActions">
        <button
          type="button"
          className="wq-ms-secondaryButton"
          onMouseDown={() => { skipDraftCommitRef.current = true }}
          onClick={() => { discardAddModel(); setCustomOpen(false) }}
        >
          取消
        </button>
        <button
          type="button"
          className="wq-ms-primaryButton"
          onClick={() => void handleSave()}
          disabled={busy || addingModel || (!urlChanged && !keyChanged && draftName.trim() === (providerConfig.providerLabel || ''))}
          title={addingModel ? '先完成模型添加，或点 X 取消' : undefined}
        >
          {busy ? '保存中...' : '保存'}
        </button>
      </div>
      </div>
      )}
    </li>
  )
}
