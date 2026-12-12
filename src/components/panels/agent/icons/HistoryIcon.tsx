/**
 * 历史记录图标：回绕箭头（左上角折返）+ 表盘指针。
 *
 * 从 AgentHeader 抽出来单独成件的原因：头部工具栏里这个图标和新建、收起按钮
 * 并排，原本视口尺寸、描边粗细、圆角线头全内联在头部 JSX 里；抽件之后这些
 * 绘制参数只在这一处收口，头部只负责把按钮摆好。造型沿用最初那组路径，不改画。
 */
export function HistoryIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </svg>
  )
}
