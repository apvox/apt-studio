/**
 * FadingPanel — 带面板"弹出"动画的 Panel 包装。
 *
 * 为什么要包一层：`panel-slide` 这个 class 一旦在面板挂载之后才加上，
 * 浏览器会把动画当成"此刻开始"，进场结束 600ms 后所有面板会集体滑一下。
 * 这里在挂载那一刻把 animate 固定下来（useState 的初始值只读一次），
 * 进场时已有的面板永远不补动画，之后新开/重开的面板才滑入。
 */
import { useState, type ComponentProps } from 'react'
import { Panel } from 'react-resizable-panels'

type FadingPanelProps = ComponentProps<typeof Panel> & {
  animate: boolean
  fixedScale?: boolean
}

export default function FadingPanel({
  animate,
  fixedScale = true,
  className,
  children,
  ...rest
}: FadingPanelProps) {
  const [fadeAtMount] = useState(animate)
  const cls = [fixedScale ? 'wuqiao-fixed-scale' : '', fadeAtMount ? 'panel-slide' : '', className]
    .filter(Boolean)
    .join(' ')
  return (
    <Panel {...rest} className={cls}>
      {children}
    </Panel>
  )
}
