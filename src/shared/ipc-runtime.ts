/**
 * preload 的白名单来源。
 *
 * 这里是契约表被"编译"成运行时集合的唯一一处：preload 只认这三个 Set，
 * 页面拿到的 `invokeRenderer` 能力不会超出它们。
 *
 * 为什么单独成一个模块、而不在 preload 里 `new Set(INVOKE_CHANNELS)`：
 * preload 的职责是"把 IPC 能力挂到 window 上并且拦住越界调用"，
 * 白名单的决定权属于契约层；一旦把这件事挪进 preload，
 * 想加一条通道就得同时改契约和 preload，又回到"两处要人记得同步"的老路上。
 */
import { INVOKE_CHANNELS, PUSH_CHANNELS, CAST_CHANNELS } from './ipc-channels'

/** 渲染进程可以请求主进程的通道 */
export const invokeWhitelist: ReadonlySet<string> = new Set(INVOKE_CHANNELS)

/** 主进程可以推给渲染进程的通道 */
export const pushWhitelist: ReadonlySet<string> = new Set(PUSH_CHANNELS)

/** 渲染进程可以单向发给主进程的通道 */
export const castWhitelist: ReadonlySet<string> = new Set(CAST_CHANNELS)
