/**
 * 快捷键设置。
 *
 * 改键的真实执行点在两处：`useGlobalShortcuts`（窗级动作）与
 * `CodeMirrorEditor` / `MarkdownFileEditor`（编辑区动作）。这里只负责
 * 「显示当前键位 → 录一个新键 → 校验 → 写进 shortcut-store」，
 * 不复制任何动作实现。
 *
 * 录键期间的三个约束：
 *   · 写 `capturingId`，全局监听立刻静默——否则录 Ctrl+J 会当场开面板；
 *   · 监听挂在 window 捕获阶段并 preventDefault，不让按键落到编辑器/弹窗；
 *   · 只认带 Ctrl 的组合，复制粘贴、新建打开、缩放这些内置键直接拒绝。
 */
import { useEffect, useState } from 'react'
import { Keyboard, RotateCcw } from 'lucide-react'
import { useShortcutStore } from '../../stores/shortcut-store'
import {
  SHORTCUTS,
  bindingError,
  eventToBinding,
  findConflict,
  formatKeys,
  isDefaultBinding,
  labelOf,
  type ShortcutDef,
} from '../../shared/shortcut-map'

export function ShortcutsSection() {
  const bindings = useShortcutStore((s) => s.bindings)
  const capturingId = useShortcutStore((s) => s.capturingId)
  const setBinding = useShortcutStore((s) => s.setBinding)
  const resetBinding = useShortcutStore((s) => s.resetBinding)
  const resetAll = useShortcutStore((s) => s.resetAll)
  const setCapturing = useShortcutStore((s) => s.setCapturing)
  const [error, setError] = useState('')

  const hasCustom = SHORTCUTS.some((s) => !isDefaultBinding(s.id, bindings[s.id]))

  const begin = (id: ShortcutDef['id']) => {
    setError('')
    setCapturing(id)
  }
  const cancel = () => {
    setCapturing(null)
    setError('')
  }

  /* 录键监听：只在 capturingId 存在时挂。cleanup 一定会清掉 capturingId，
     否则设置页被关掉后全局快捷键会一直静默。 */
  useEffect(() => {
    if (!capturingId) return
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setCapturing(null)
        setError('')
        return
      }
      const next = eventToBinding(e)
      if (!next) {
        setError('需要包含 Ctrl（Alt / Shift 可选），只按修饰键不算')
        return
      }
      const invalid = bindingError(next)
      if (invalid) {
        setError(invalid)
        return
      }
      const conflict = findConflict(bindings, next, capturingId)
      if (conflict) {
        setError(`和「${labelOf(conflict)}」重复了，换一个`)
        return
      }
      setBinding(capturingId, next)
      setCapturing(null)
      setError('')
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [capturingId, bindings, setBinding, setCapturing])

  /* 组件卸载（关掉设置）时清掉录键状态：否则全局快捷键会一直静默。
     单独一条 effect 而不是塞进上面那条的 cleanup：录键成功/取消本身会把
     capturingId 置空，上面那条的 cleanup 不应该替用户做决定。 */
  useEffect(() => () => {
    if (useShortcutStore.getState().capturingId) useShortcutStore.getState().setCapturing(null)
  }, [])

  const groups: Array<{ title: string; hint: string; scope: ShortcutDef['scope'] }> = [
    { title: '窗口', hint: '在任何界面都生效', scope: 'window' },
    { title: '编辑区', hint: '焦点在正文里时生效', scope: 'editor' },
  ]

  return (
    <div className="wq-sf-form" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      <div className="wq-sc-head">
        <div className="min-w-0">
          <div className="wq-sc-title">
            <Keyboard size={14} strokeWidth={1.6} />
            快捷键
          </div>
          <p className="wq-sf-hint">
            点「更改」后直接按下组合键；必须包含 Ctrl，Esc 取消。改完立即生效并记住。
          </p>
        </div>
        {hasCustom && (
          <button type="button" className="wq-pr-action flex-shrink-0" onClick={() => { setError(''); setCapturing(null); resetAll() }}>
            <RotateCcw size={12} strokeWidth={1.6} />
            全部恢复默认
          </button>
        )}
      </div>

      {groups.map((g) => (
        <div key={g.scope} className="wq-sc-group">
          <div className="wq-sc-groupHead">
            <span className="wq-sc-groupTitle">{g.title}</span>
            <span className="wq-sc-groupHint">{g.hint}</span>
          </div>
          {SHORTCUTS.filter((s) => s.scope === g.scope).map((s) => {
            const b = bindings[s.id]
            const capturing = capturingId === s.id
            const custom = !isDefaultBinding(s.id, b)
            return (
              <div className={`wq-sc-row${capturing ? ' is-capturing' : ''}`} key={s.id}>
                <div className="wq-sc-text">
                  <span className="wq-sc-label">{s.label}</span>
                  <span className="wq-sf-hint">{s.description}</span>
                </div>
                <div className="wq-sc-control">
                  <span
                    className={`wq-kbd${capturing ? ' is-listening' : ''}`}
                    aria-live={capturing ? 'polite' : undefined}
                  >
                    {capturing ? '按下组合键…' : formatKeys(b)}
                  </span>
                  {capturing ? (
                    <button type="button" className="wq-sc-mini" onClick={cancel}>取消</button>
                  ) : (
                    <button type="button" className="wq-sc-mini" onClick={() => begin(s.id)}>更改</button>
                  )}
                  {!capturing && custom && (
                    <button
                      type="button"
                      className="wq-sc-mini is-muted"
                      title="恢复这一项的默认键位"
                      onClick={() => { setError(''); resetBinding(s.id) }}
                    >
                      恢复默认
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      ))}

      {error && <p className="wq-sc-error" role="alert">{error}</p>}
    </div>
  )
}
