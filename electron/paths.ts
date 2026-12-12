/**
 * 工程内资源路径的**唯一真源**。
 *
 * 为什么单独一个文件：打包版和开发版的资源位置不同 —— `electron-builder.json5` 的
 * extraResources 把仓库里的 `resources-extra/*` 映射成 `resources/app/*`，
 * 而开发态直接读仓库。这个差异以前在 `wuqiao-manager.ts`
 * / `main.ts` 里各写了一遍，谁漏改一处，头上就是"打包后找不到 wuqiao.exe"。
 *
 * 约定（两边都要能算出来）：
 * - 开发 / 源码直发：`process.env.APP_ROOT`（main.ts 在模块加载期设置）下的仓库路径
 * - 打包后：`process.resourcesPath/app/...`
 *
 * 以后凡是"找资源目录/找二进制"，一律调这里，不要再自己拼 `process.resourcesPath`
 * 或 `APP_ROOT` —— ESM 里也没有 `__dirname` 可用。
 */
import path from 'node:path'
import { existsSync } from 'node:fs'

/** 工程根目录。APP_ROOT 由 main.ts 在加载期设置；未设时退回 cwd。 */
export function projectRoot(): string {
  return process.env.APP_ROOT || process.cwd()
}

/** 打包后的 extraResources 根（即 `<resources>/app`）。开发态返回空串。 */
function packagedAppDir(): string {
  return process.resourcesPath ? path.join(process.resourcesPath, 'app') : ''
}

/* 向量检索已下线（知识库改纯全文，见 kb-store.ts），不保留 llama-server / GGUF 路径。 */

/* 原生引擎是唯一路径：失败直接报错，不保留 spawn wuqiao.exe 的回退与候选函数。
   留着兜底只会让下一次改动又顺手写回一条。 */

/**
 * wuqiao 配置模板目录（AGENTS.md / tools / skills 那份"出厂设置"）。
 * 打包后是 `resources/app/wuqiao-default`，开发态是 `resources-extra/config/wuqiao`。
 */
export function factoryTemplateDir(): string {
  const candidates = [
    path.join(packagedAppDir(), 'wuqiao-default'),
    path.join(projectRoot(), 'resources-extra', 'config', 'wuqiao'),
  ]
  const hit = candidates.find((p) => p && existsSync(p))
  // 都找不到时返回打包路径（调用方的 existsSync 会处理并打日志）
  return hit ?? candidates[0]
}
