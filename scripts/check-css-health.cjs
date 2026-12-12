#!/usr/bin/env node
/**
 * CSS 健康检查（`npm run check:css`）。
 *
 * 这里只查两件向前才有意义、且**零误报**的事：
 *   1. 能不能解析：CSS 语法错会让整条规则静默失效，编辑器不报错，只有"样式没生效"。
 *   2. 变量是否悬空：`var(--typo)` 没写回退值、CSS 里没人定义、TS/TSX 里也没人设置，
 *      才报。写了回退值的不报（那是正常的降级写法）；由 JS/宿主注入的不报（有代码为证）。
 *
 * 重复选择器（同文件多处定义）**不查**：本项目分层覆盖是常态（:root 分批、
 * 动画补丁、Tailwind 式的后置修正），报了全是噪音，反而教人忽略这个门。
 *
 * 退出码：0 = 无问题；1 = 有问题（逐条打印位置）。
 */
const fs = require('fs')
const path = require('path')
const postcss = require('postcss')

const repoRoot = path.resolve(__dirname, '..')
const SRC = path.join(repoRoot, 'src')

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, exts, out)
    else if (exts.includes(path.extname(entry.name))) out.push(full)
  }
  return out
}

/** CSS 之外有人设置的变量名：TS/TSX 里出现过的 --token 一律算"运行期注入" */
function runtimeTokens() {
  const tokens = new Set()
  for (const file of walk(SRC, ['.ts', '.tsx'])) {
    const text = fs.readFileSync(file, 'utf-8')
    for (const match of text.matchAll(/['"`](--[\w-]+)['"`]/g)) tokens.add(match[1])
  }
  return tokens
}

const runtime = runtimeTokens()
const errors = []
const declared = new Set()
const dangling = []
let declCount = 0

for (const file of walk(SRC, ['.css'])) {
  const rel = path.relative(repoRoot, file)
  let root
  try {
    root = postcss.parse(fs.readFileSync(file, 'utf-8'), { from: file })
  } catch (error) {
    errors.push(`${rel}:${error.line || '?'}: 解析失败 —— ${error.reason || error.message}`)
    continue
  }
  root.walkDecls((decl) => {
    declCount++
    if (decl.prop.startsWith('--')) declared.add(decl.prop)
    // 只关心没有回退值的引用：`var(--x, red)` 本身就是合法的降级写法
    for (const match of decl.value.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      dangling.push({ token: match[1], at: `${rel}:${decl.source.start.line}` })
    }
  })
}

const reported = new Set()
for (const { token, at } of dangling) {
  if (declared.has(token) || runtime.has(token) || reported.has(token)) continue
  reported.add(token)
  const count = dangling.filter((item) => item.token === token).length
  errors.push(`${at}: var(${token}) 悬空 —— CSS 里没有定义、TS/TSX 里也没有代码设置它（共 ${count} 处引用）`)
}

console.log(`检查 CSS：${declCount} 条声明 / 自定义属性 ${declared.size} 个 / 运行期注入 ${runtime.size} 个`)
if (errors.length) {
  console.log(`未通过：${errors.length} 个问题`)
  for (const error of errors) console.log(`  ✗ ${error}`)
  process.exit(1)
}
console.log('通过：全部文件可解析 / 无悬空变量引用')
