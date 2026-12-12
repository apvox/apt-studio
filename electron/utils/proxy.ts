/**
 * 代理环境变量注入（单一实现）
 *
 * 以前只有直连 LLM 的 llm:generate 会调用 applyProxyConfig()，
 * 而 agent 用的 wuqiao serve 是在 spawn 时继承 process.env 的——
 * 于是“设置里配了代理、助手却直连”的情况完全可能发生；代理改了也不会传给已启动的子进程。
 *
 * 现在：
 *   · 直连调用前用 applyProxyToEnv(process.env)
 *   · spawn wuqiao 前用 applyProxyToEnv(env)
 *   · 代理配置变化时重启 serve
 */
import { readJsonFile, GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG } from './config-utils'
import type { GlobalConfig } from '../../src/shared/ipc-channels'

const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const

export function proxyUrlFromConfig(): string | null {
  const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  if (!config.proxy?.enabled || !config.proxy.host) return null
  return config.proxy.type === 'socks5'
    ? `socks5://${config.proxy.host}:${config.proxy.port}`
    : `http://${config.proxy.host}:${config.proxy.port}`
}

/** 把代理写进指定 env；未启用时清掉，避免残留旧代理。 */
export function applyProxyToEnv(env: NodeJS.ProcessEnv): void {
  try {
    const proxyUrl = proxyUrlFromConfig()
    for (const key of PROXY_KEYS) {
      if (proxyUrl) env[key] = proxyUrl
      else delete env[key]
    }
  } catch {
    // 配置读不到就保持 env 原样；不要让代理配置阻塞启动
  }
}
