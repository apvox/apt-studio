/**
 * 类名拼接：先由 clsx 把条件值拍平，再交给 tailwind-merge 处理冲突
 * （后者让"后写的类覆盖先写的同类"，组件外部传 className 才不会失效）。
 *
 * 两个底层库都是宽松许可的独立依赖（MIT），此处只做一次串联调用，无派生逻辑。
 */
import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
