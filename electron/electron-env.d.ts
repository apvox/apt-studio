/// <reference types="vite-plugin-electron/electron-env" />

/** 构建期由 vite 注入的路径常量；字段单独成接口，NodeJS 命名空间只做挂载 */
interface BuildInjectedEnv {
  /** 打包根（dist 与 dist-electron 的父目录） */
  APP_ROOT: string
  /** dist/ 或 public/ */
  VITE_PUBLIC: string
}

declare namespace NodeJS {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- 只为合并全局 ProcessEnv
  interface ProcessEnv extends BuildInjectedEnv {}
}