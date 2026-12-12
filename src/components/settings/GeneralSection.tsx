import { useEffect, useState } from 'react'
import { useAgentStore, type EnterBehavior, type DeliveryMode } from '../../stores/agent-store'
/* 权限档位的唯一来源（`PERMISSION_ORDER` 顺序 + `PERMISSION_PRESETS` 的中文名），
   这里不自己再抄一份标签 —— 档位名字改了要靠一处生效，不是两处。 */
import { PERMISSION_ORDER, PERMISSION_PRESETS, type PermissionMode } from '../panels/agent/permission-presets'
import { host } from '../../services/ipc-client'
import { confirm } from '../ui/feedback'
import { Input } from '../ui/Input'
import {
  DEFAULT_ASSISTANT_NAME,
  useAssistantStore,
} from '../../stores/assistant-store'

/**
 * 通用设置。
 *
 * 布局按「存哪里 → 怎么发 / 权限 → 危险操作」分三段，段间一条分隔线：
 *   第一段只有书库位置（最先要确认的事），第二段是行为偏好。
 * 快捷键已搬到设置 → 快捷键（可改键），这里不再重复列一份只读清单。
 *
 * 这三项是全局偏好，原先和「设定目标 / MCP 服务器 / 技能 / 清空对话」
 * 混在 agent 的省略号菜单里 —— 一半是"对这个对话做事"，一半是"改全局偏好"，层级混了。
 * 这里统一收进 设置 → 通用设置。
 *
 * 这是搬家，不是复制：AgentHeader 里那三块已经删掉，
 *   不允许两处都能改（那会变成新的重复）。
 */
export function GeneralSection() {
  const rawAssistantName = useAssistantStore(s => s.name)
  const setAssistantName = useAssistantStore(s => s.setName)
  const resetAssistantName = useAssistantStore(s => s.resetName)
  const enterBehavior = useAgentStore(s => s.enterBehavior)
  const setEnterBehavior = useAgentStore(s => s.setEnterBehavior)
  /* 「忙碌时回车」用的两个：原先只有 busyEnter 被读、setter 全项目零调用，
     等于一个改不了的设置。现在在设置里接线（见下面「忙碌时回车」那一块）。 */
  const busyEnter = useAgentStore(s => s.busyEnter)
  const setDeliveryPreference = useAgentStore(s => s.setDeliveryPreference)
  /* 「新会话默认权限」用的两个：同一个毛病，
     字段被读（`PermissionControl` 拿它当新会话的兜底值）、setter 全项目零调用。
     见下面「新会话默认权限」那一块的说明。 */
  const globalPermissionMode = useAgentStore(s => s.globalPermissionMode)
  const setDefaultPermissionMode = useAgentStore(s => s.setDefaultPermissionMode)

  return (
    <div className="wq-sf-form wq-general" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      {/* 书库位置放第一：换硬盘 / 换目录是"这套书到底在哪"的问题，比回车怎么发更靠前。
          下面一条分隔线把「存哪里」和「怎么发 / 权限」分开。 */}
      <div className="wq-sf-field">
        <BooksRootRow />
      </div>

      <div className="wq-sf-divider" role="separator" />

      {/* 助手名称：界面上的称呼，不写进系统提示词。
          默认「助手」，作者可以改成自己的叫法；留空/清空都回落到默认。 */}
      <div className="wq-dataRow">
        <div className="wq-dataRowText">
          <div className="wq-dataRowTitle">助手名称</div>
          <div className="wq-sf-hint">显示在右栏把手、状态栏、提问卡片与对话文案里</div>
        </div>
        <div className="wq-dataRowControl">
          <Input
            value={rawAssistantName}
            onChange={event => setAssistantName(event.target.value)}
            maxLength={12}
            placeholder={DEFAULT_ASSISTANT_NAME}
            aria-label="助手名称"
            style={{ width: 132 }}
          />
          <button type="button" className="wq-pr-action" onClick={resetAssistantName}>恢复默认</button>
        </div>
      </div>

      {/* 过程行只有一套行为：默认展开组头 + 步骤行（点组头收起），
          单步点开看详情，思考独立一行。 */}

      {/* 回车行为（EnterBehaviorRow）——写长段落的人需要"回车换行" */}
      <div className="wq-sf-field">
        <p className="wq-sf-label">回车行为</p>
        <ChoiceRow
          value={enterBehavior}
          onChange={(v) => setEnterBehavior(v as EnterBehavior)}
          options={[
            { value: 'send', label: '回车发送' },
            { value: 'newline', label: '回车换行' },
          ]}
        />
      </div>

      {/* ② 忙碌时的回车行为 */}
      <div className="wq-sf-field">
        <p className="wq-sf-label">忙碌时回车</p>
        <ChoiceRow
          value={busyEnter}
          onChange={(v) => setDeliveryPreference(v as DeliveryMode)}
          options={[
            { value: 'queue', label: '排队发送' },
            { value: 'steer', label: '插话发送' },
          ]}
        />
      </div>

      {/* ③ 新会话默认权限 */}
      <div className="wq-sf-field">
        <p className="wq-sf-label">新会话默认权限</p>
        <ChoiceRow
          value={globalPermissionMode}
          onChange={(v) => setDefaultPermissionMode(v as PermissionMode)}
          options={PERMISSION_ORDER.map((m) => ({ value: m, label: PERMISSION_PRESETS[m].label }))}
        />
      </div>

      <div className="wq-sf-divider" role="separator" />

      {/* 危险操作：不可撤销，所以独立成块 + danger 样式，与行为偏好之间再隔一条线。 */}
      <div className="wq-sf-field">
        <p className="wq-sf-label">危险操作</p>
        {/* 这里不能套 `.wq-ms-rowCard`（服务商卡片类）——
            它自带 `flex-direction: column`，和显式的 `flex-row` 同优先级、
            按源码顺序 column 赢了 → 名字和按钮上下堆、`items-center` 又把它们居中，
            框就又高又空。这是个横排动作行，不是卡片，语义本来就不该用那个类。
            去掉那个类，用显式的横排 + 收紧内边距（dangerButton 高 36px，配 10px 上下正好）。 */}
        <div className="flex items-center gap-3" style={{ padding: '10px 14px', border: '0.5px solid var(--dsw-alias-settings-card-stroke)', borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)' }}>
          <div className="min-w-0 flex-1">
            {/* 名字用 rowName（14px/500/主色），不用 ui-label */}
            <div className="wq-ms-rowName">清空所有对话</div>
            <div className="wq-sf-hint" style={{ marginTop: 2 }}>
              删除全部会话记录与消息，不可撤销。
            </div>
          </div>
          {/* dangerButton 规格：红字、无边框，背景只在 hover 出现。
             用裸 button —— <Button> 会带上自己的描边/高度，和这套规格打架。 */}
          <button
            type="button"
            className="wq-ms-dangerButton flex-shrink-0"
            onClick={async () => {
              const ok = await confirm('确定要清空所有对话记录？\n此操作不可撤销。', {
                title: '清空对话记录',
                confirmText: '确认清空',
                danger: true,
              })
              if (ok) useAgentStore.getState().resetAllConversations()
            }}
          >
            清空
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * 书库位置：书存在哪个文件夹。
 *
 * 从「提示词与人设」搬来它管的是"书和资料存哪"，
 * 和字号字体没关系，也不属于提示词；放在「通用 → 数据与位置」更容易找。
 * 一行：标题 + 说明 + 等宽路径（截断、title 全路径）+ 更改 / 用默认。
 * 不加分隔线，靠 `.wq-dataRow` 的上下留白和上一组分开。
 */
function BooksRootRow() {
  const [booksRoot, setBooksRoot] = useState('')
  useEffect(() => { host.invoke('wuqiao:get-books-dir').then((d: string) => setBooksRoot(d)).catch(() => {}) }, [])

  const pick = async () => {
    const res = await host.invoke('books:choose-root')
    if (res.canceled || !res.path) return
    const saved = await host.invoke('config:set', { booksRoot: res.path })
    if (saved?.success === false) return
    setBooksRoot(res.path)
  }
  const reset = async () => {
    await host.invoke('config:set', { booksRoot: null })
    try { setBooksRoot(await host.invoke('wuqiao:get-books-dir')) } catch { /* 读不到就留旧值 */ }
  }

  return (
    <div className="wq-dataRow">
      <div className="wq-dataRowText">
        <div className="wq-dataRowTitle">书库位置</div>
        <div className="wq-sf-hint">所有书稿、资料与导出都放在这个文件夹</div>
      </div>
      <div className="wq-dataRowControl">
        <span className="wq-dataRowPath" title={booksRoot || ''}>{booksRoot || '读取中…'}</span>
        <button type="button" className="wq-pr-action" onClick={() => void pick()}>更改</button>
        <button type="button" className="wq-pr-action" onClick={() => void reset()}>用默认</button>
      </div>
    </div>
  )
}

/**
 * 分段选择行（设置页里的"多选一"）。
 * 和 AgentHeader 的 MenuItem+✓ 是同一份状态，只是换成了设置页该有的形态：
 * 标签横排、选中态用强调色底 —— 一眼能看出当前选的是哪个。
 */
function ChoiceRow({ value, onChange, options }: {
  value: string
  onChange: (v: string) => void
  options: Array<{ value: string; label: string }>
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className="px-3 py-1.5 rounded-lg ui-label transition-colors"
            style={{
              border: '1px solid ' + (active ? 'var(--color-accent)' : 'var(--color-border)'),
              backgroundColor: active ? 'var(--color-accent)' : 'transparent',
              color: active ? '#fff' : 'var(--color-text-secondary)',
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
