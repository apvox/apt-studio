/**
 * Node 侧的最小解析 hook —— 只为验证脚本服务，不参与构建。
 *
 * 为什么需要：WuQiao 用的是 TS 的 `moduleResolution: bundler`，
 * 源码里的 import 一律**不带扩展名**（`from './ipc-client'`）。
 * Node 的 ESM 解析器不认这种写法，直接报 ERR_MODULE_NOT_FOUND。
 * Vite 打包时会补上扩展名，Node 不会。
 *
 * 这个 hook 只做一件事：解析失败时，依次试 `.ts` / `.tsx` / `/index.ts`。
 * 不碰 node_modules 里的包（那些本来就带 main/exports）。
 */
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SUFFIXES = ['.ts', '.tsx', '/index.ts', '/index.tsx']

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (err) {
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) throw err
    const parent = context.parentURL ?? pathToFileURL(process.cwd() + '/').href
    const base = new URL(specifier, parent)
    const basePath = fileURLToPath(base)
    for (const suffix of SUFFIXES) {
      const candidate = basePath + suffix
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context)
      }
    }
    throw err
  }
}
