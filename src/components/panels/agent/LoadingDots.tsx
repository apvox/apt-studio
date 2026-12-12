/**
 * 三个点跳动的运行指示。
 *
 * 这是本项目原来的加载动效：点与点之间只有 0.2s 的相位差，
 * 通过上下 1px 位移 + 透明度变化表示“还在跑”。不转圈、不换图标。
 * 动效关闭时由 CSS 统一压成静态三点。
 */
export default function LoadingDots({ className }: { className?: string }) {
  return (
    <span className={`step-loading-dots${className ? ` ${className}` : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}
