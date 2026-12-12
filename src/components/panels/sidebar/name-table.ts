export type NameTable = { keep: string[]; ban: string[] }

/**
 * 解析 `小说资料/名字表.md`：两个二级标题 `## 保留` / `## 禁用`，一行一个名字。
 *
 * 教训实测）：不能拿 `text.split(new RegExp('^##\\s*保留$','m'))` 取「下一段」——
 *   它只在下一次**同名标题**出现时断开，所以「保留」那一段会一直吃到文件结尾，
 *   把「禁用」里的名字也收进来（实测 赵四 同时出现在两个表里）。
 *   正确做法：定位标题行 → 往后一直取到**下一个 `## ` 标题**为止。
 */
export function parseNameTable(text: string): NameTable {
  const grab = (title: string): string => {
    const re = new RegExp('^##\\s*' + title + '\\s*$', 'm')
    const m = re.exec(text)
    if (!m) return ''
    const rest = text.slice(m.index + m[0].length)
    const next = rest.search(/^##\s/m)
    return next >= 0 ? rest.slice(0, next) : rest
  }
  const lines = (body: string): string[] =>
    body
      .split(/\r?\n/)
      .map((x) => x.trim())
      .map((x) => x.replace(/^[-*]\s*/, ''))
      .filter((x) => x && !x.startsWith('#') && !x.startsWith('>') && !x.startsWith('<') && !x.startsWith('(') && !x.startsWith('（'))
  return { keep: lines(grab('保留')), ban: lines(grab('禁用')) }
}

/** 反写：保留在前、禁用在后的固定格式。空的就不写占位符（占位符会被解析回一个名字）。 */
export function buildNameTable(t: NameTable): string {
  const out: string[] = []
  // 空着的一节**不写**：没内容还留个标题，读回来就是个空壳。
  if (t.keep.length) out.push('## 保留', ...t.keep.map((n) => '- ' + n), '')
  if (t.ban.length) out.push('## 禁用', ...t.ban.map((n) => '- ' + n), '')
  return out.join('\n')
}
