/**
 * novel_create_project — 建书（助手自主创建新项目）
 *
 * 场景：作者说"帮我写本小说"/"不知道取什么书名"——助手先讨论/建议书名，
 * 然后本工具在 WuQiao 书架（Documents/WuQiao/小说/）建书并打开，
 * 后续 novel_read_state / novel_write_chapter 等工具自动定位到新书。
 * 走 WuQiao Agent API（/api/project/create + /api/project/open）。
 */
import { tool } from '../plugin'
import { createProject } from './novel-core.js'
import fs from 'node:fs'
import path from 'node:path'

export default tool({
  description: '创建新书到书架（文档/WuQiao/小说/）。作者要开新书时用。',
  args: {
    name: tool.schema.string().describe('书名（与作者讨论后确定；作者没主意时你建议一个）'),
    genre: tool.schema.string().optional().describe('题材（玄幻/都市/悬疑/仙侠…——不知道可不填，建书后再讨论）'),
    targetAudience: tool.schema.string().optional().describe('受众（男频/女频/全年龄——不知道可不填）'),
  },
  async execute(args: { name: string; genre?: string; targetAudience?: string }) {
    const name = String(args.name || '').trim()
    if (!name) throw new Error('需要书名 name（与作者讨论确定，或你建议一个）')
    const genre = String(args.genre || '').trim()
    const audience = String(args.targetAudience || '').trim()
    const projectPath = await createProject(name, genre, audience)
    /* 建完立刻把「当前书」指针刷到新书——本轮就能接着写。
     *
     * 原来这里告诉模型「本轮到此为止，下一轮才切指针」，结果是：
     *   作者说「写一本无限流，第一章」，模型建完书就交差，第一章一个字没写。
     *   实测会话日志：novel_create_project → 一段设定说明 → step-finish(stop)。
     *
     * 指针是 projectDir() 每次都现读的文件，这里写完，本轮后面的
     * novel_plan / novel_write_chapter 就都会落到新书上，不需要等下一轮。
     */
    let pointerOk = false
    try {
      const os = await import('node:os')
      const p = path.join(os.homedir(), '.wuqiao', 'current-book.json')
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, JSON.stringify({ path: projectPath, title: name, updatedAt: new Date().toISOString() }, null, 2), 'utf-8')
      pointerOk = true
    } catch { /* 写不进去就退回老说法 */ }
    return JSON.stringify({
      书名: name,
      项目路径: projectPath,
      已建好: true,
      已打开: '由 WuQiao 侧决定（服务端可达时已自动打开；本地兜底时需要你在 WuQiao 里手动打开这本书）',
      当前书已切换: pointerOk
        ? '已切到新书（本轮的 novel_plan / novel_write_chapter 都会落到这本上）'
        : '没能自动切（写不进 ~/.wuqiao/current-book.json）',
      本轮继续: pointerOk
        ? '**现在直接继续**：novel_plan chapter 1 → 写第一章正文落盘。不要停在「书已建好」这一步。'
        : '本轮不要写文件——指针没切成功，等作者在 WuQiao 里打开这本书再写。',
      下一步: `当前书已是《${name}》，按标准流程走：①把题材/世界观/金手指/人物写进 3md → ②novel_plan init 生成全书大纲 → ③novel_plan chapter N 生成细纲（写章唯一依据） → ④novel_write_chapter 写章。`,
    }, null, 2)
  },
})
