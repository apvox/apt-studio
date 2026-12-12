// 直接路径 import（根导出类型有坑——CompoundedIcon 的 Mono 类型解析失败）
import DeepSeek from '@lobehub/icons/es/DeepSeek'
import OpenAI from '@lobehub/icons/es/OpenAI'
import Gemini from '@lobehub/icons/es/Gemini'
import Ollama from '@lobehub/icons/es/Ollama'
import Google from '@lobehub/icons/es/Google'
import Anthropic from '@lobehub/icons/es/Anthropic'
import type { ComponentType, ReactNode } from 'react'

/**
 * 服务商官方图标（LobeChat 同款——@lobehub/icons 官方品牌图标库）
 * 模型按钮/下拉分组/设置列表显示服务商图标（DeepSeek 鲸鱼/OpenAI 六边形等）
 * 未收录的服务商返回 null（fallback 无图标——不显示假图标）
 */
const PROVIDER_ICONS: Record<string, ComponentType<{ size?: number | string }>> = {
  deepseek: DeepSeek,
  openai: OpenAI,
  gemini: Gemini,
  ollama: Ollama,
  google: Google,
  anthropic: Anthropic,
}

export function ProviderIcon({ provider, size = 14, fallback }: { provider: string; size?: number; fallback?: ReactNode }) {
  const Icon = PROVIDER_ICONS[provider]
  if (!Icon) {
    /* fallback 接受 ReactNode：调用方可传 lucide 灰线图标。
       不用 emoji 兜底，它在深色主题里彩色不协调。
       原则：宁可返回 null，也不显示假图标。 */
    if (fallback) return <span className="leading-none inline-flex">{fallback}</span>
    return null
  }
  return <Icon size={size} />
}
