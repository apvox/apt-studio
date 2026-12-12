import { useEffect, useState } from 'react'
import { X, Plus, Check, Sparkles, AlertTriangle, Loader2 } from 'lucide-react'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { BUILTIN_PRESETS, PROVIDER_LABELS } from '../../../shared/provider-presets'
import { getSupportedThinkingLevels, thinkingLevelLabel } from '../../../shared/model-utils'
import { randomUUID } from '../../../utils/id'
import { host } from '../../../services/ipc-client'
import ThemeSelect from '../../ui/ThemeSelect'
import { ModelCard } from './ModelCard'

export function ModelForm({ model, purposes, onSaveModels, onCancel, onProbe }: {
  model: ModelProfile | null
  purposes: ModelProfile['purposes']
  onSaveModels: (models: ModelProfile[]) => void
  onCancel: () => void
  onProbe: (model: ModelProfile) => Promise<{ success: boolean; error?: string }>
}) {
  const [form, setForm] = useState<ModelProfile>(model || {
    id: randomUUID(), name: '', provider: 'openai', protocol: 'openai', modelName: '',
    apiKey: '', baseUrl: '', temperature: 0.7, maxTokens: undefined, purposes,
  })
  const [draftModels, setDraftModels] = useState<ModelProfile[]>(model ? [model] : [])
  // 补接"测试连接"按钮：后端 llm:test-connection + store.probeConnection 都有
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ success: boolean; error?: string } | null>(null)
  // 防错配：modelName 属于其他服务商的知名模型但 provider 选错 → 阻止保存
  //   选错服务商时 wuqiao 找不到对应 provider，会返回 500
  const [formError, setFormError] = useState<string | null>(null)
  const handleSubmit = () => {
    if (form.provider === 'custom' && !form.providerLabel?.trim()) {
      setFormError('请填写服务商名称。')
      return
    }
    const staged = form.modelName.trim()
    const allModels = [...draftModels]
    if (staged && !allModels.some((m) => m.modelName.trim() === staged)) {
      allModels.push({
        ...form,
        id: randomUUID(),
        modelName: staged,
        name: form.name?.trim() || staged,
        input: form.input?.length ? form.input : ['text'],
      })
    }
    if (allModels.length === 0) {
      setFormError('请先添加至少一个模型。')
      return
    }
    const blank = allModels.findIndex((m) => !m.modelName.trim())
    if (blank >= 0) {
      setFormError(`第 ${blank + 1} 个模型的模型 ID 不能为空。`)
      return
    }
    const duplicate = allModels.find((m, i) =>
      allModels.some((other, j) => j !== i && other.modelName.trim() === m.modelName.trim()))
    if (duplicate) {
      setFormError(`模型「${duplicate.modelName.trim()}」重复了。`)
      return
    }
    const known = allModels
      .map((m) => BUILTIN_PRESETS.find((p) => p.provider !== form.provider && p.models.some((x) => x.name === m.modelName.trim())))
      .find(Boolean)
    if (known) {
      const wrong = allModels.find((m) => known.models.some((x) => x.name === m.modelName.trim()))
      setFormError(`模型「${wrong?.modelName ?? ''}」属于「${PROVIDER_LABELS[known.provider] ?? known.provider}」服务商——当前选的是「${PROVIDER_LABELS[form.provider] ?? form.provider}」,请修正服务商后再保存`)
      return
    }
    setFormError(null)
    onSaveModels(allModels.map((m) => ({
      ...m,
      id: m.id || randomUUID(),
      name: (m.name || m.modelName).trim(),
      provider: form.provider,
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim(),
      providerLabel: form.provider === 'custom' ? form.providerLabel?.trim() : undefined,
      purposes: m.purposes?.length ? m.purposes : (form.purposes?.length ? form.purposes : purposes),
      input: m.input?.length ? m.input : ['text'],
      origin: m.origin ?? 'user',
    })))
  }
  const handleTest = async () => {
    if (testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await onProbe(form)
      setTestResult(res)
    } catch (e) {
      setTestResult({ success: false, error: e instanceof Error ? e.message : String(e) })
    } finally {
      setTesting(false)
    }
  }

  // 智能拉取：填好 API 地址和 Key → 自动列出可用模型 → 选择填充。
  // 带上模型的思考能力声明（reasoning）：只取 id/name 的话，
  //   主进程带回来的 supported_efforts/mandatory 在选中那一步就被丢掉，
  //   永远存不进 models.json，思考档菜单只能走兜底路径。
  // 一并带上 contextWindow（上下文窗口容量）——底部状态栏的
  //   「上下文已用 X%」圆环靠它算分母，在这一步丢了就整个不显示。
  // 一并带上 maxTokens / input：上游声明了才有，没声明就是 undefined（不猜、不编）。
  // 表单不再让人手填这些技术参数，全部从目录带过来。
  const [fetchModels, setFetchModels] = useState<Array<{
    id: string
    name: string
    reasoning?: ModelProfile['reasoning']
    contextWindow?: number
    maxTokens?: number
    input?: Array<'text' | 'image'>
  }>>([])
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [selectedModel, setSelectedModel] = useState('')

  // 用户手敲模型 ID 时也自动带上目录里的上下文窗口 / 输出上限 / 输入类型，
  // 不需要再让人手填这些技术参数。
  useEffect(() => {
    const id = form.modelName.trim()
    if (!id) return
    const picked = fetchModels.find((m) => m.id === id)
    if (!picked) return
    setForm((prev) => {
      if (prev.modelName !== id) return prev
      return {
        ...prev,
        reasoning: picked.reasoning,
        contextWindow: picked.contextWindow,
        maxTokens: picked.maxTokens,
        input: picked.input && picked.input.length ? picked.input : undefined,
      }
    })
  }, [form.modelName, fetchModels])

  const handleFetchModels = async () => {
    if (fetching) return
    setFetching(true)
    setFetchError('')
    try {
      const r = await host.invoke('llm:fetch-models', { baseUrl: form.baseUrl, apiKey: form.apiKey })
      if (r.success && r.models?.length) {
        setFetchModels(r.models)
      } else if (r.success && r.emptyCatalog) {
        // 端点答了但没有目录 —— 和"没问到"是两回事：
        //   没问到（success:false）→ 查网络/地址/Key，再点一次可能就好了
        //   答了但为空（emptyCatalog）→ 这个端点没有目录能力，
        //     再点一百次也一样，用户该手填模型名。所以文案要给出路，不是让他反复试。
        setFetchError('这个端点没有返回模型列表（不是网络问题）。请手动填写模型 ID。')
      } else {
        setFetchError(r.error || '拉取失败，请检查 API 地址和 Key')
      }
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : String(e))
    } finally {
      setFetching(false)
    }
  }

  const handleAddDraftModel = () => {
    const id = form.modelName.trim()
    if (!id) {
      setFormError('先填写模型 ID，再点「添加模型」。')
      return
    }
    if (draftModels.some((m) => m.modelName.trim() === id)) {
      setFormError(`模型「${id}」已经添加过了。`)
      return
    }
    const picked = fetchModels.find((m) => m.id === id)
    const draft: ModelProfile = {
      ...form,
      id: randomUUID(),
      modelName: id,
      name: form.name?.trim() || picked?.name || id,
      provider: form.provider,
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey.trim(),
      providerLabel: form.provider === 'custom' ? form.providerLabel?.trim() : undefined,
      reasoning: picked?.reasoning ?? form.reasoning,
      contextWindow: picked?.contextWindow ?? form.contextWindow,
      maxTokens: picked?.maxTokens ?? form.maxTokens,
      input: (picked?.input?.length ? picked.input : form.input) ?? ['text'],
      origin: picked ? 'catalog' : 'user',
    }
    setDraftModels((prev) => [...prev, draft])
    setSelectedModel('')
    setFormError(null)
    setForm((prev) => ({
      ...prev,
      modelName: '',
      name: '',
      reasoning: undefined,
      contextWindow: undefined,
      maxTokens: undefined,
      input: undefined,
    }))
  }

  const handleProviderChange = (provider: ModelProfile['provider']) => {
    const preset = BUILTIN_PRESETS.find((p) => p.provider === provider)
    setForm(prev => ({
      ...prev, provider,
      providerLabel: provider === 'custom' ? (prev.providerLabel || '') : '',
      protocol: (preset?.protocol || 'openai') as ModelProfile['protocol'],
      baseUrl: preset?.baseUrl || '',
      // 不再自动填该服务商的第一个模型名 —— 只改服务商带来的默认值，
      //   模型名保留用户已经填的（不动它）。填错了有保存时那道校验挡着。
      modelName: prev.modelName,
    }))
  }

  const providerPreset = BUILTIN_PRESETS.find((p) => p.provider === form.provider)
  const apiPlaceholder = providerPreset?.baseUrl || 'https://api.example.com/v1'

  return (
    <div className="wq-ms-addForm">
      <div className="wq-ms-formHead">
        <div>
          <h3 className="wq-ms-formTitle">{model?.modelName ? '编辑服务商' : '添加服务商'}</h3>
          <p className="wq-ms-formIntro">配置服务商连接与默认模型。</p>
        </div>
      </div>

      <div className="wq-ms-formSection">
        <div className="wq-ms-formSectionHead">服务商</div>
        <ThemeSelect
          width="100%"
          height={32}
          value={form.provider}
          options={BUILTIN_PRESETS.map((p) => ({ value: p.provider, label: p.displayName ?? p.provider }))}
          onChange={(v) => handleProviderChange(v as ModelProfile['provider'])}
        />
        {form.provider === 'custom' && (
          <div className="wq-ms-field">
            <span className="wq-ms-fieldLabel">服务商名称</span>
            <input className="wq-ms-input" value={form.providerLabel || ''}
              aria-required="true"
              onChange={e => setForm(prev => ({ ...prev, providerLabel: e.target.value }))}
              placeholder="如：服务商名称" />
          </div>
        )}
      </div>

      <div className="wq-ms-formSection">
        <div className="wq-ms-formSectionHead">连接</div>
        <div className="wq-ms-field">
          <span className="wq-ms-fieldLabel">API 地址</span>
          <input className="wq-ms-input" value={form.baseUrl}
            onChange={e => setForm(prev => ({ ...prev, baseUrl: e.target.value }))}
            placeholder={apiPlaceholder} />
        </div>
        <div className="wq-ms-field">
          <div className="wq-ms-fieldHead">
            <span className="wq-ms-fieldLabel">API 密钥</span>
            {form.apiKey && <span className="wq-ms-fieldHint is-ok">已填写</span>}
          </div>
          <input className="wq-ms-input" type="password" value={form.apiKey}
            onChange={e => setForm(prev => ({ ...prev, apiKey: e.target.value }))}
            placeholder="sk-..." />
        </div>
      </div>

      <div className="wq-ms-formSection">
        <div className="wq-ms-formSectionHead">模型</div>
        <div className="wq-ms-field">
          <span className="wq-ms-fieldLabel">模型 ID</span>
          <div className="wq-ms-inputRow">
            <input
              className="wq-ms-input"
              value={form.modelName}
              onChange={e => setForm(prev => ({ ...prev, modelName: e.target.value }))}
              placeholder="如：deepseek-chat"
            />
            <button
              type="button"
              className="wq-ms-inlineButton"
              onClick={handleFetchModels}
              disabled={fetching || !form.baseUrl}
              title="从当前端点读取模型列表"
            >
              {fetching ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} strokeWidth={1.5} />}
              {fetching ? '拉取中' : '获取模型'}
            </button>
          </div>
        </div>
        <div className="wq-ms-modelActions">
          <button type="button" className="wq-ms-addModelButton" onClick={handleAddDraftModel}>
            <Plus size={13} strokeWidth={1.5} />添加模型
          </button>
          <span className="wq-ms-modelCatalogMeta">
            {draftModels.length > 0 ? `已添加 ${draftModels.length} 个` : '至少添加一个模型'}
          </span>
        </div>
        {draftModels.length === 0 && (
          <p className="wq-ms-fieldHint">填写模型 ID 后点「添加模型」，可以连续添加多个。</p>
        )}
        {fetchModels.length > 0 && (
          <div className="wq-ms-field">
            <span className="wq-ms-fieldLabel">可用模型</span>
            <ThemeSelect
              width="100%"
              height={32}
              value={selectedModel}
              placeholder="选择模型…（选中自动填充）"
              options={[{ value: '', label: '选择模型…（选中自动填充）' }, ...fetchModels.map((m) => ({ value: m.id, label: m.name }))]}
              onChange={(v) => {
                const id = v
                setSelectedModel(id)
                const picked = fetchModels.find(m => m.id === id)
                setForm(prev => ({
                  ...prev,
                  modelName: id,
                  name: id,
                  reasoning: picked?.reasoning,
                  contextWindow: picked?.contextWindow,
                  maxTokens: picked?.maxTokens,
                  input: picked?.input && picked.input.length ? picked.input : undefined,
                }))
              }}
            />
          </div>
        )}
        {form.reasoning && (
          <p className="wq-ms-fieldHint">
            {(() => {
              const tiers = getSupportedThinkingLevels(form)
              const labels = tiers.map(thinkingLevelLabel).join(' / ')
              return (
                <>
                  思考能力：{form.reasoning.mandatory ? '不可关闭' : '可关闭'}
                  {form.reasoning.default_effort ? ` · 默认「${thinkingLevelLabel(form.reasoning.default_effort)}」` : ''}
                  {labels ? ` · 可选 ${labels}` : ''}
                </>
              )
            })()}
          </p>
        )}
        {fetchError && (
          <div className="wq-ms-error break-all">
            <X size={12} strokeWidth={1.5} />{fetchError}
          </div>
        )}
        {draftModels.length > 0 && (
          <div className="wq-ms-modelList">
            <div className="wq-ms-modelListHead">
              <span className="wq-ms-modelCatalogTitle">已添加的模型</span>
              <span className="wq-ms-modelCatalogMeta">{draftModels.length} 个</span>
            </div>
            <div className="wq-ms-modelEntries">
              {draftModels.map((m) => (
                <ModelCard
                  key={m.id}
                  model={m}
                  onSaveModel={(next) => setDraftModels((prev) => prev.map((x) => x.id === next.id ? next : x))}
                  onDelete={() => setDraftModels((prev) => prev.filter((x) => x.id !== m.id))}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {(formError || testResult) && (
        <div className="wq-ms-formFeedback">
          {formError && (
            <p className="wq-ms-error"><AlertTriangle size={12} strokeWidth={1.5} />{formError}</p>
          )}
          {testResult && (
            <p className={testResult.success ? 'wq-ms-testOk' : 'wq-ms-error'}>
              {testResult.success
                ? <><Check size={12} strokeWidth={1.5} />连接成功</>
                : <><X size={12} strokeWidth={1.5} />连接失败{testResult.error ? `：${testResult.error.slice(0, 80)}` : ''}</>}
            </p>
          )}
        </div>
      )}

      <div className="wq-ms-formActions">
        <button type="button" className="wq-ms-secondaryButton" onClick={handleTest} disabled={testing}>
          {testing ? <Loader2 size={13} className="animate-spin" /> : null}
          {testing ? '测试中...' : '测试连接'}
        </button>
        <span className="wq-ms-formActionsSpacer" />
        <button type="button" className="wq-ms-secondaryButton" onClick={onCancel}>取消</button>
        <button type="button" className="wq-ms-primaryButton" onClick={handleSubmit}>保存</button>
      </div>
    </div>
  )
}
