import type { LLMProvider } from './provider.interface'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { OpenAIProvider } from './openai-provider'
import { GeminiProvider } from './gemini-provider'

/**
 * 按协议选实现。openai 兼容协议与本地推理（ollama 等）走同一套 /v1 接口；
 * gemini 走原生协议。落盘数据里出现约定外的协议名时直接报错，不静默挑一个近似实现。
 */
export class LLMFactory {
  static getProvider(model: ModelProfile): LLMProvider {
    switch (model.protocol) {
      case 'gemini':
        return new GeminiProvider()
      case 'openai':
      case 'local':
        return new OpenAIProvider()
      default:
        throw new Error(`不支持的模型协议："${model.protocol}"`)
    }
  }
}
