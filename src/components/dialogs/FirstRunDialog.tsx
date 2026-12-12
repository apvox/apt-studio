import { useEffect, useMemo, useState } from 'react'
import { useLLMStore } from '../../stores/llm-store'
import { useCompositionGuard } from '../panels/agent/input-composition'
import { BUILTIN_PRESETS } from '../../shared/provider-presets'
import type { ModelProfile } from '../../shared/ipc-channels'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../ui/Dialog'
import { Button } from '../ui/Button'

/**
 * 首次启动向导。
 *
 * 为什么要有它：没配模型的时候，人是能进主界面的，能新建书、能写字，
 * 但第一次让 AI 动手才弹一句「未配置默认模型」——那时候用户已经写了一会儿了，
 * 情绪是「我是不是弄坏了」，而不是「我还差一步配置」。
 *
 * 这个对话框只干一件事：在用户开始写之前，把「还差一个模型」这件事说清楚，
 * 并且让人在这一步就能配完、测通、开始用。
 *
 * 触发条件是「模型列表里没有任何一个真正可用的」：
 *   · 有 apiKey 的（云端）
 *   · 或 protocol 是 local 的（本地 Ollama / 内置推理，不需要 key）
 * 配好之后写一个 localStorage 标记，以后不再打扰。
 *
 * 模型名不是固定下拉：内置列表只是给个提示，官方改名了可以自己敲。
 * 最后一格「自定义」给的是完整自由度——接口地址、模型名都由用户填。
 */

const DONE_KEY = 'wuqiao-onboarded-v1'

/** 首屏列出来的服务商。顺序就是推荐顺序：便宜好用的排前面。 */
const FEATURED: readonly string[] = [
  'deepseek',
  'bigmodel',
  'openai',
  'gemini',
  'ollama',
  'custom',
]

const MODEL_LIST_ID = 'firstrun-model-list'

function readDone(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === '1'
  } catch {
    // localStorage 不可用（隐私模式等）时，宁可不弹也不要崩
    return true
  }
}

export default function FirstRunDialog() {
  const models = useLLMStore((s) => s.models)
  const loaded = useLLMStore((s) => s.loaded)
  const upsertProviderModels = useLLMStore((s) => s.upsertProviderModels)
  const setDefault = useLLMStore((s) => s.setDefault)
  const probeConnection = useLLMStore((s) => s.probeConnection)

  const [done, setDone] = useState(readDone)
  const [providerId, setProviderId] = useState<string>('deepseek')
  const [modelName, setModelName] = useState<string>('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  /* 中文输入法组词时按回车是"上屏选词"，不是提交表单（见 input-composition.ts） */
  const guard = useCompositionGuard()

  const preset = useMemo(() => {
    const found = BUILTIN_PRESETS.find((p) => p.provider === providerId)
    return found ?? BUILTIN_PRESETS.find((p) => p.provider === 'deepseek')!
  }, [providerId])

  const isCustom = preset.provider === 'custom'

  // 切换服务商时清掉上一个的模型选择与错误提示，避免「智谱的模型名带着 DeepSeek 的 key 去测」
  useEffect(() => {
    const p = BUILTIN_PRESETS.find((x) => x.provider === providerId)
    setModelName('')
    setBaseUrl(p?.baseUrl ?? '')
    setNote('')
    setErr('')
  }, [providerId])

  /** 自定义时用用户填的地址；内置服务商用预设的 */
  const effectiveBaseUrl = isCustom ? baseUrl.trim() : preset.baseUrl
  /** Ollama 与内置本地推理都不需要 Key；云端服务商才要 */
  const needsKey = preset.provider !== 'ollama' && preset.protocol !== 'local'

  /**
   * 「已经配好了」= 至少有一个**能用来生成**的模型（purposes 含 generation 且能连通）。
   * 只看"有没有模型条目"会把还没填 Key 的空行当成配好，向导就永远不弹。
   */
  const ready =
    loaded &&
    models.some(
      (m) =>
        m.purposes.includes('generation') &&
        ((m.apiKey || '').trim().length > 0 || m.protocol === 'local')
    )

  if (done || !loaded || ready) return null

  const finish = () => {
    try {
      localStorage.setItem(DONE_KEY, '1')
    } catch {
      /* 写不进去就算了，下次再弹 */
    }
    setDone(true)
  }

  const skip = () => setDone(true)

  const handleSubmit = async () => {
    if (busy) return

    const model = modelName.trim() || preset.models[0]?.name || ''
    if (!model) {
      setErr('填一个模型名。')
      return
    }
    if (isCustom && !/^https?:\/\//i.test(baseUrl.trim())) {
      setErr('接口地址要写完整的 http(s) 地址，比如 https://api.example.com/v1')
      return
    }
    if (needsKey && !apiKey.trim()) {
      setErr('填上 API Key 才能继续；没有就点「先不配」。')
      return
    }

    setBusy(true)
    setErr('')
    setNote('正在测试连接…')

    const profile: ModelProfile = {
      id: globalThis.crypto?.randomUUID?.() ?? `m-${Date.now()}`,
      name: model,
      provider: preset.provider,
      providerLabel: preset.displayName ?? preset.provider,
      protocol: preset.protocol as ModelProfile['protocol'],
      modelName: model,
      apiKey: needsKey ? apiKey.trim() : '',
      baseUrl: effectiveBaseUrl,
      temperature: 0.7,
      maxTokens: preset.models.find((m) => m.name === model)?.maxTokens,
      purposes: ['generation'],
    }

    const res = await probeConnection(profile)
    if (!res.success) {
      setBusy(false)
      setNote('')
      setErr(
        needsKey
          ? `连不上：${res.error || '未知错误'}。检查 Key 和网络后再试。`
          : `连不上：${res.error || '未知错误'}。确认 ${preset.displayName ?? preset.provider} 已经在运行。`
      )
      return
    }

    const ok = await upsertProviderModels([profile])
    setBusy(false)
    if (!ok) {
      setNote('')
      setErr('保存失败，请重试。')
      return
    }
    setDefault(profile.id)
    setNote('')
    finish()
  }

  const inputClass =
    'w-full h-9 px-2.5 rounded-[var(--radius-md)] bg-[var(--color-bg)] border border-[var(--color-border)] text-[var(--color-text)] ui-body outline-none focus:border-[var(--color-accent)]'

  return (
    <Dialog open onOpenChange={(o) => !o && skip()}>
      <DialogContent className="max-w-[560px]" hideClose>
        <DialogHeader className="space-y-1.5">
          <DialogTitle>先配一个模型，再开始写</DialogTitle>
          <DialogDescription>
            写作助手要靠一个模型来跑。密钥只存在你这台机器的配置文件里，不会上传。
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-5 space-y-5">
          {/* 选服务商 */}
          <div className="space-y-2">
            <div className="ui-label text-[var(--color-text-secondary)]">用哪家</div>
            <div className="grid grid-cols-3 gap-2">
              {FEATURED.map((id) => {
                const p = BUILTIN_PRESETS.find((x) => x.provider === id)
                if (!p) return null
                const active = id === preset.provider
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setProviderId(id)}
                    className={
                      'h-9 rounded-[var(--radius-md)] border ui-label transition-colors cursor-pointer ' +
                      (active
                        ? 'border-[var(--color-accent)] text-[var(--color-accent)] bg-[var(--color-hover)]'
                        : 'border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)]')
                    }
                  >
                    {p.displayName ?? p.provider}
                  </button>
                )
              })}
            </div>
            <div className="ui-caption text-[var(--color-text-muted)]">
              {preset.provider === 'ollama'
                ? '本地 Ollama 要先装好并在后台运行（默认 127.0.0.1:11434），不需要填 Key。'
                : isCustom
                  ? '任何 OpenAI 兼容接口都行——中转站、公司内网网关、自己搭的都算。'
                  : '没有 Key 的话，去对应的服务商控制台建一个；这一步可以之后再做。'}
            </div>
          </div>

          {/* 自定义才需要接口地址 */}
          {isCustom && (
            <div className="space-y-2">
              <div className="ui-label text-[var(--color-text-secondary)]">接口地址</div>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                autoComplete="off"
                spellCheck={false}
                className={inputClass}
              />
            </div>
          )}

          {/* 模型名：可下拉可手打 */}
          <div className="space-y-2">
            <div className="ui-label text-[var(--color-text-secondary)]">模型名</div>
            <input
              type="text"
              list={MODEL_LIST_ID}
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              onKeyDown={(e) => {
                if (guard.isGuarded(e)) return
                if (e.key === 'Enter') void handleSubmit()
              }}
              {...guard.compositionHandlers}
              placeholder={preset.models[0]?.name ?? '写接口文档里的那个名字'}
              autoComplete="off"
              spellCheck={false}
              className={inputClass}
            />
            <datalist id={MODEL_LIST_ID}>
              {preset.models.map((m) => (
                <option key={m.name} value={m.name} />
              ))}
            </datalist>
            <div className="ui-caption text-[var(--color-text-muted)]">
              下拉里是内置的常用名，官方改名了直接改这里就行。
            </div>
          </div>

          {/* 填 Key（本地不需要） */}
          {needsKey && (
            <div className="space-y-2">
              <div className="ui-label text-[var(--color-text-secondary)]">API Key</div>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={(e) => {
                  if (guard.isGuarded(e)) return
                  if (e.key === 'Enter') void handleSubmit()
                }}
                {...guard.compositionHandlers}
                placeholder="粘贴 Key，只存在本机"
                autoComplete="off"
                spellCheck={false}
                className={inputClass}
              />
            </div>
          )}

          {err && <div className="ui-body text-[var(--color-error)]">{err}</div>}
          {note && !err && <div className="ui-body text-[var(--color-text-muted)]">{note}</div>}
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-[var(--color-border)]">
          <button
            type="button"
            onClick={skip}
            className="ui-label text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors cursor-pointer"
          >
            先不配，我进去看看
          </button>
          <Button onClick={() => void handleSubmit()} disabled={busy}>
            {busy ? '测试中…' : '测试并继续'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
