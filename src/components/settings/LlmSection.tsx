import { useEffect, useState } from 'react'
import { Plus, AlertTriangle, ExternalLink } from 'lucide-react'
import { useLLMStore } from '../../stores/llm-store'
import type { ModelProfile } from '../../shared/ipc-channels'
import { host } from '../../services/ipc-client'
import { confirm } from '../ui/feedback'
import { MODEL_PROVIDER_LABEL } from './llm/labels'
import { ModelForm } from './llm/ModelForm'
import { ProviderRow } from './llm/ProviderRow'

export function LLMSection({ purposes, purposeLabel }: { purposes: ModelProfile['purposes']; purposeLabel: string }) {
  const models = useLLMStore((s) => s.models)
  const providers = useLLMStore((s) => s.providers)
  const upsertModel = useLLMStore((s) => s.upsertModel)
  const upsertProviderModels = useLLMStore((s) => s.upsertProviderModels)
  const saveProvider = useLLMStore((s) => s.saveProvider)
  const removeModel = useLLMStore((s) => s.removeModel)
  const removeProvider = useLLMStore((s) => s.removeProvider)
  const probeConnection = useLLMStore((s) => s.probeConnection)
  const [formOpen, setFormOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<ModelProfile | null>(null)
  /**
   * 保存/删除被拒时显示在这里。
   *
   * `llm-store` 的 `upsertModel` 在版本冲突时会 throw
   * （"配置在别处被改过，这次没有写入。"）。
   * 若不 await，throw 变成未处理的 Promise 拒绝 → 静默吞掉 → 表单照关 → 用户以为存上了。
   * 所以：只有成功才关，失败就把诊断留在屏幕上。
   */
  const [submitError, setSubmitError] = useState<string | null>(null)

  const filtered = models.filter((m) => purposes.some((p) => m.purposes?.includes(p)))
  /* 提供商是独立实体：模型全删了，卡还在；这里只按「本分节用途」筛提供商，
     再把模型按 providerId 挂回去。 */
  const visibleProviders = providers.filter((p) => p.purposes.some((purpose) => purposes.includes(purpose)))

  /* 同一时间只展开一张服务商卡；新增提供商也占用同一个位置。 */
  const [openProviderId, setOpenProviderId] = useState<string | null>(null)

  useEffect(() => {
    if (openProviderId && !visibleProviders.some((p) => p.id === openProviderId)) {
      setOpenProviderId(null)
    }
  }, [visibleProviders, openProviderId])

  const handleSaveModels = async (next: ModelProfile[]) => {
    setSubmitError(null)
    try {
      await upsertProviderModels(next)
      setFormOpen(false)          // 只有写成功才关
      setEditingModel(null)
    } catch (e) {
      // 失败就不关 —— 编辑器保持打开，草稿还在，诊断显示在下面
      setSubmitError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 删除同理：必须 await + catch（否则冲突时静默失败） */
  const handleDelete = async (model: ModelProfile) => {
    setSubmitError(null)
    try {
      await removeModel(model.id)
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : String(e))
    }
  }

  const openConfigFile = async () => {
    const r = await host.invoke('llm:open-models-config') as { success: boolean; error?: string }
    if (!r?.success) console.error('[设置] 打开模型配置文件失败：', r?.error)
  }

  return (
    /* 分节结构：
         <div className={section}>
           <h2 className={title}>{title}</h2>
           <p className={intro}>{intro}</p>
           <ul className={rows}> … <li className={rowCard}> … </ul>
           <div className={addBlock}>＋ …</div>
       两条关键：
         ① ul.rows 直接装 li.rowCard，平铺 —— 没有任何包住整个列表的容器。
         ② 标题是 h2.title + p.intro，不是「标签 + 计数」的气泡。计数挪进 intro 那一行。
       类名见 index.css 的 .wq-ms-*。 */
    <div className="wq-ms-section">
      <div className="wq-ms-head">
        <div className="wq-ms-headText">
          <h2 className="wq-ms-title">{purposeLabel}</h2>
          {/* 没有服务商时不摆说明句：空态下面那行「还没有服务商…」已经把事说完了，
              这里再写一句「连接到模型服务商…」只是重复占位 */}
          {visibleProviders.length > 0 && (
            <p className="wq-ms-intro">
              {`共 ${visibleProviders.length} 个服务商 · ${filtered.length} 个模型`}
            </p>
          )}
        </div>
        <button type="button" className="wq-ms-linkButton" onClick={() => void openConfigFile()} title="在系统默认程序里打开 ~/.wuqiao/models.json">
          <ExternalLink size={12} strokeWidth={1.5} />
          配置文件
        </button>
      </div>
      {visibleProviders.length === 0 && !formOpen && (
        <p className="wq-ms-emptyLine">还没有服务商，从下面选一个开始配置。</p>
      )}
      {visibleProviders.length > 0 && (
        <>
      <ul className="wq-ms-rows">
      {/* 提供商是独立实体：即使模型为空也渲染卡片，URL/密钥不丢 */}
      {visibleProviders.map((provider) => {
        const providerModels = filtered.filter((m) => m.providerId === provider.id)
        const totalModels = models.filter((m) => m.providerId === provider.id).length
        return (
        <ProviderRow
          key={provider.id}
          providerConfig={provider}
          models={providerModels}
          purposes={purposes}
          open={openProviderId === provider.id}
          onOpenChange={(next) => {
            setOpenProviderId(next ? provider.id : null)
            if (next) setFormOpen(false)
          }}
          onSaveModel={(m) => void upsertModel(m)}
          onSaveProvider={saveProvider}
          onDeleteProvider={async (providerId) => {
            const name = provider.providerLabel
              || (provider.provider !== 'custom' ? MODEL_PROVIDER_LABEL(provider.provider) : provider.baseUrl)
            const ok = await confirm(
              totalModels > 0
                ? `删除「${name}」及其 ${totalModels} 个模型？`
                : `删除「${name}」的提供商配置？`,
              { title: '删除服务商', confirmText: '删除', danger: true },
            )
            if (!ok) return
            try {
              await removeProvider(providerId)
            } catch (e) {
              setSubmitError(e instanceof Error ? e.message : String(e))
            }
          }}
          onDeleteModel={(m) => { void handleDelete(m) }}
          onUpsertModels={upsertProviderModels}
        />
        )
      })}
      </ul>
        </>
      )}
      {!formOpen && (
        <div className="wq-ms-addBlock">
          <button
            type="button"
            className="wq-ms-addButton"
            onClick={() => {
              setOpenProviderId(null)
              setEditingModel(null)
              setFormOpen(true)
            }}
          >
            <Plus size={14} strokeWidth={1.5} />
            添加提供商
          </button>
        </div>
      )}
      {/* 保存/删除被拒的诊断。
          放在表单下面而不是弹一个 toast：诊断要和那个还开着的编辑器在同一处，
          用户才知道"是我这次提交没进去"。
          有错误时同时给"重新获取最新版本"的提示，因为冲突的成因就是别处改过。 */}
      {submitError && (
        <div
          className="ui-caption rounded-lg px-3 py-2"
          style={{
            color: 'var(--color-error, #ef4444)',
            backgroundColor: 'color-mix(in srgb, var(--color-error, #ef4444) 10%, transparent)',
            border: '1px solid color-mix(in srgb, var(--color-error, #ef4444) 30%, transparent)',
          }}
        >
          <AlertTriangle size={12} strokeWidth={1.5} className="inline mr-1" />这次没有写入：{submitError}
          <div className="mt-1" style={{ color: 'var(--color-text-muted)' }}>
            配置在别处被改过（比如另一个窗口，或直接改了 models.json）。
            关掉设置重新打开会拉到最新版本，再改一次就能生效。
          </div>
        </div>
      )}
      {formOpen && (
        <div className="wq-ms-editor">
          <ModelForm model={editingModel} purposes={purposes} onSaveModels={handleSaveModels}
            onProbe={probeConnection}
            onCancel={() => { setFormOpen(false); setEditingModel(null) }} />
        </div>
      )}
    </div>
  )
}
