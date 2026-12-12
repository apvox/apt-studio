import { PROVIDER_LABELS } from '../../../shared/provider-presets'

/** 服务商显示名：自定义的用它自己起的名字，内置的走映射表。 */
export function MODEL_PROVIDER_LABEL(p: string): string {
  return PROVIDER_LABELS[p as keyof typeof PROVIDER_LABELS] ?? p
}
