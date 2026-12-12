/**
 * 有并发上限的异步 map。
 *
 * 书稿统计那类活是「几百上千次读盘」：串行 await 会把 SSD 也拖成好几秒，
 * 全量 Promise.all 又容易把杀毒/网盘同步打满（而且一次开几千个句柄）。
 * 统一从这里取一个折中的并发数，不要每个控制器各写一份。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length)
  if (items.length === 0) return out
  let next = 0
  const worker = async () => {
    let i = next++
    while (i < items.length) {
      out[i] = await fn(items[i], i)
      i = next++
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
  )
  return out
}
