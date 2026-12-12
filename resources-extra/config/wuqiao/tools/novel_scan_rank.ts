/**
 * novel_scan_rank — 扫榜（榜单文本 → 题材趋势分析）
 *
 * 场景：作家想知道"现在什么题材热、书名怎么起、简介怎么写"。
 * 数据来源：作家自己粘贴的榜单（书名 + 标签 + 简介）。**不抓站**——
 *   站点反爬、结构每月都变，抓取脚本维护成本远高于让作家粘一次。
 * 产出：`<书>/扫榜/分析-<日期>.md`（纯文件，人可改）。
 * 成本：1 次 LLM。
 *
 * 只分析形态，不推荐"抄哪本"：榜单是市场信号，不是写作模板。
 */
import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { deepseek, projectDir, resolveSourceFile, listSources, writeFileSafe } from './novel-core.js'

const SYSTEM =
  '你是网文市场分析编辑。你只看榜单文本里能证明的东西：题材分布、书名结构、简介写法、标签组合。' +
  '不预测"哪本会火"，不推荐"抄哪一本"，不给空话。每条结论后面标依据（几本里几本符合）。'

export default tool({
  description:
    '扫榜：把粘贴的榜单文本（书名/标签/简介）做成题材趋势分析。不抓站，作家粘一次即可。' +
    '产出 <书>/扫榜/分析-日期.md。',
  args: {
    text: { type: 'string', description: '榜单正文（书名 + 标签 + 简介，一行一本或自然粘贴）' },
    path: { type: 'string', description: '或者给一个 txt/md 路径（相对书目录）。text 与 path 二选一' },
    focus: { type: 'string', description: '题材 / 书名 / 简介 / 标签 / 全部（默认 全部）' },
  },
  async execute(args: { text?: string; path?: string; focus?: string }) {
    const focus = (args.focus || '全部').trim()

    let raw = (args.text || '').trim()
    if (!raw && args.path) {
      /* 路径 / 文件名 / 只写日期（如「榜单-」）都认：书源库在 <书库根>/书源/榜单/ */
      const p = resolveSourceFile(args.path, 'rank')
      if (!p) {
        const avail = listSources('rank')
        throw new Error(
          `找不到榜单文件：${args.path}` +
          (avail.length ? `\n书源库里现在有：${avail.join('、')}` : '\n书源库（书源/榜单/）还是空的，或直接用 text 粘一段'),
        )
      }
      raw = fs.readFileSync(p, 'utf-8')
    }
    if (!raw) throw new Error('没有榜单内容：传 text（直接粘）或 path（书源库里的 txt/md）')

    const prompt = `下面是 ${focus === '全部' ? '一份榜单' : `榜单里关于「${focus}」的部分`}，共 ${raw.length} 字。

${raw.slice(0, 12000)}

请输出 Markdown，按这些节写（每条结论标依据，例如"12 本里 9 本是"）：

## 题材分布
| 题材 | 本数 | 占比 | 代表标签 |

## 书名结构
- 平均几个字、最常见的句式（"我+动词+了+名词" / "重生之X" / "从X开始"…）
- 标点与符号的使用（问号/感叹号/省略号），各几本
- 举 3 个最有代表性的（原样引用，别改写）

## 简介写法
- 第一句在做什么（抛设定 / 抛冲突 / 抛人设 / 抛悬念），各几本
- 前 100 字里出现"爽点承诺"（打脸/升级/获宝）的有几本
- 举 2 个结构最好的（原样引用前 50 字）

## 标签组合
- 高频标签 TOP 10（出现次数）
- 什么样的组合一起出现（如"系统+赘婿+打脸"）
- 有没有"新出现的标签"（只出现 1-2 次但很具体）

## 现在能学的一条
（从上面数据推出的一条可执行建议，具体到"下一本书按这个起名/写简介"，不要写"要创新"这种空话）

## 别再写的
（榜单里明显过剩、已经烂了的组合）`

    const report = (await deepseek({ system: SYSTEM, prompt, maxTokens: 4000, purpose: 'review' })).trim()

    const outDir = path.join(projectDir(), '扫榜')
    fs.mkdirSync(outDir, { recursive: true })
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    /* 同一天跑两次不覆盖：前一份分析是花钱换来的，静默丢掉最亏。 */
    let outFile = path.join(outDir, `分析-${stamp}.md`)
    let seq = 2
    while (fs.existsSync(outFile)) outFile = path.join(outDir, `分析-${stamp}-${seq++}.md`)
    writeFileSafe(outFile, `# 榜单分析（${stamp}）\n\n> 焦点：${focus}　样本：${raw.length} 字\n\n${report}\n`)

    return JSON.stringify({
      结果: '分析完成',
      文件: outFile,
      样本字数: raw.length,
      报告预览: report.slice(0, 500) + (report.length > 500 ? '…' : ''),
      下一步: '把分析里的"书名结构"和"简介写法"拿去改自己的书名/简介；题材趋势只当参考，别照着抄一本。',
    }, null, 2)
  },
})
