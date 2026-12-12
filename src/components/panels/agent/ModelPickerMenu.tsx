import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { PROVIDER_LABELS } from '../../../shared/provider-presets'
import { thinkingLevelLabel } from '../../../shared/model-utils'
import { ProviderIcon } from '../../ui/ProviderIcon'
import { ModelMenuItem } from './input-menu-items'

/** 一行的公共样式：hover 只换底色，不接管焦点（焦点一直在编辑器里） */
const ROW = 'w-full flex items-center gap-2 px-3 py-1.5 ui-body text-left transition-colors'
const BACK_ROW = 'w-full flex items-center gap-1.5 px-2 py-1 ui-caption transition-colors'
const MUTED = { color: 'var(--color-text-muted)' } as const

export type ModelPane = 'root' | 'model' | 'effort'

interface Props {
  models: ModelProfile[]
  /** 当前生效的模型（可能未配置） */
  current: ModelProfile | undefined
  currentModelId: string | null
  /** 这个模型支持的档位；空 = 不显示「推理等级」这一行 */
  tiers: string[]
  effort: string
  anchor: { left: number; top: number }
  pane: ModelPane
  onPane: (pane: ModelPane) => void
  onPickModel: (id: string) => void
  onPickEffort: (level: string) => void
}

function hoverBg(on: boolean) {
  return (e: React.MouseEvent<HTMLElement>) => {
    e.currentTarget.style.backgroundColor = on ? 'var(--color-hover)' : 'transparent'
  }
}

/**
 * 模型选择器：**三级下钻**（根 → 模型 / 推理等级）。
 *
 * 为什么不把两张列表平铺进一个菜单：根菜单只有两行"标签 + 当前值 + ›"，
 * 一眼能看清"我在用什么模型、什么档位"；平铺之后要么长到要滚，
 * 要么得靠分组标题去猜层级 —— 状态被埋进列表里是最糟的一种。
 *
 * 键盘（↑↓/Enter/Esc/←）在父组件的 textarea onKeyDown 里处理，
 * 因为焦点**始终在编辑器**上；这里只负责画和点。
 */
export default function ModelPickerMenu({
  models, current, currentModelId, tiers, effort, anchor, pane, onPane, onPickModel, onPickEffort,
}: Props) {
  const width = 220
  /* 控件在右侧，菜单若还从按钮左缘往右铺就会顶出窗口 —— 钳在视口内 */
  const left = Math.min(Math.max(8, anchor.left), Math.max(8, window.innerWidth - width - 12))

  const grouped = models.reduce<Array<[string, ModelProfile[]]>>((acc, m) => {
    const hit = acc.find(([p]) => p === m.provider)
    if (hit) hit[1].push(m)
    else acc.push([m.provider, [m]])
    return acc
  }, [])

  return (
    <div
      role="menu"
      className="fixed z-[9999] py-0.5 rounded-xl shadow-lg"
      style={{
        width,
        left,
        bottom: window.innerHeight - anchor.top + 8,
        backgroundColor: 'var(--color-sidebar)',
        border: '1px solid var(--color-border)',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        maxHeight: Math.min(280, window.innerHeight - 40),
        overflowY: 'auto',
      }}
    >
      {models.length === 0 ? (
        <div className="px-3 py-2 ui-body" style={MUTED}>请先在设置中配置模型</div>
      ) : pane === 'root' ? (
        <div>
          <button type="button" role="menuitem" className={ROW} style={{ color: 'var(--color-text)' }} onClick={() => onPane('model')} onMouseEnter={hoverBg(true)} onMouseLeave={hoverBg(false)}>
            <span className="flex-shrink-0">模型</span>
            <span className="flex-1 truncate ui-caption text-right" style={MUTED}>{current?.name ?? '未选择'}</span>
            <ChevronRight size={13} strokeWidth={1.5} className="flex-shrink-0" style={{ opacity: 0.6 }} />
          </button>
          {tiers.length > 0 && (
            <button type="button" role="menuitem" className={ROW} style={{ color: 'var(--color-text)' }} onClick={() => onPane('effort')} onMouseEnter={hoverBg(true)} onMouseLeave={hoverBg(false)}>
              <span className="flex-shrink-0">推理等级</span>
              <span className="flex-1 truncate ui-caption text-right" style={MUTED}>{thinkingLevelLabel(effort)}</span>
              <ChevronRight size={13} strokeWidth={1.5} className="flex-shrink-0" style={{ opacity: 0.6 }} />
            </button>
          )}
        </div>
      ) : pane === 'model' ? (
        <div>
          <button type="button" role="menuitem" className={BACK_ROW} style={MUTED} onClick={() => onPane('root')} onMouseEnter={hoverBg(true)} onMouseLeave={hoverBg(false)}>
            <ChevronLeft size={13} strokeWidth={1.5} />
            模型
          </button>
          {grouped.map(([provider, list]) => (
            <div key={provider}>
              <div className="flex items-center gap-1.5 ui-caption px-3 py-1 pt-1.5 font-medium" style={MUTED}>
                <ProviderIcon provider={provider} size={12} />
                {PROVIDER_LABELS[provider] ?? provider}
              </div>
              {list.map(model => (
                <ModelMenuItem
                  key={model.id}
                  model={model}
                  isActive={model.id === currentModelId}
                  onClick={() => onPickModel(model.id)}
                />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div>
          <button type="button" role="menuitem" className={BACK_ROW} style={MUTED} onClick={() => onPane('root')} onMouseEnter={hoverBg(true)} onMouseLeave={hoverBg(false)}>
            <ChevronLeft size={13} strokeWidth={1.5} />
            推理等级
          </button>
          {tiers.map(level => (
            <button
              key={level}
              type="button"
              role="menuitemradio"
              aria-checked={level === effort}
              className={ROW}
              style={{ color: 'var(--color-text)' }}
              onClick={() => onPickEffort(level)}
              onMouseEnter={hoverBg(true)}
              onMouseLeave={hoverBg(false)}
            >
              <span className="flex-1 truncate">{thinkingLevelLabel(level)}</span>
              {level === effort && <Check size={13} strokeWidth={2} className="flex-shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
