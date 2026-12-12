import { tool } from '../plugin'
import { z } from 'zod'
import fs from 'node:fs'
import path from 'node:path'
import { projectDir, chapterDir, getChapterPlan, readStyleAnchor, deepseek, rolePrompt, boardAppend, listChapterNumbers, readChapterText } from './novel-core.js'

/**
 * novel_review —— 读者视角盲评
 *
 * 为什么要有它：现在的体检全是"规则命中"，写完那点反馈还是模型自己给的——
 * 同一段上下文、同一个模型评自己写的稿，等于白评（LLM-as-judge 的自偏好，
 * 盲评时才消失）。
 *
 * 所以这里做三件事把它变"盲"：
 *   ① 只喂正文 + 语感锚点样本，**不喂细纲**（不告诉它本来想写什么）；
 *   ② 不问"写得好不好"，问三个具体的读者反应；
 *   ③ 每条必须带原文片段，不许总结剧情。
 *
 * 一次调用、几百字输出；不写文件、不改稿。
 */
export const NovelReview = tool({
  description: '读者视角盲评一章：只给正文和语感锚点，不给细纲。返回三条带原文的判断（哪段会跳读 / 哪句出戏 / 想不想看下一章）。用来发现"自己评自己"看不出的问题。',
  args: {
    chapter: z.number().optional().describe('章号；省略则取最新一章'),
  },
  async execute(params) {
    const dir = projectDir()
    const chDir = chapterDir()
    const chapters = listChapterNumbers(dir)
    if (!chapters.length) return '章节内容/ 里还没有正文。'
    /* 指定章号但不存在时不再悄悄换成最新章：盲评结果会挂到错的章号上，
       作者看不出这一步被换过。 */
    if (params.chapter != null && !chapters.includes(params.chapter)) {
      return `第${params.chapter}章不存在，现有章号：${chapters.join('、')}。要评哪一章请用现有章号。`
    }
    const n = params.chapter ?? chapters[chapters.length - 1]
    const body = readChapterText(n, dir)
    if (body.replace(/\s/g, '').length < 200) return `第${n}章正文太短（${body.length} 字），没有可评的东西。`

    const anchor = (() => {
      try {
        const r = readStyleAnchor(dir)
        return r && r.text ? r.text.slice(0, 1200) : ''
      } catch { return '' }
    })()

    const system = [
      '你是一个普通读者，不是编辑，不是作者。你只读过下面这一段正文。',
      '你没有看过大纲、细纲、人物设定，所以不要猜"作者本来想写什么"。',
      '只回答三件事，每件一行，必须引用原文片段（≤30 字）：',
      '① 哪一段你会跳过（写出开头几个字）',
      '② 哪一句让你出戏或觉得假（写出那句）',
      '③ 看完这一段，你想不想点下一章（想/不想 + 一句理由）',
      '不要总结剧情，不要夸，不要建议修改。没有就说「没有」。',
    ].join('\n').concat(rolePrompt('review') ? '\n\n' + rolePrompt('review') : '')

    const prompt = [
      anchor ? `【读者平时读的东西大概长这样，用来对比语感】\n${anchor}\n` : '',
      `【正文】\n${body.slice(0, 6000)}`,
    ].filter(Boolean).join('\n')

    const out = await deepseek({ system, prompt, maxTokens: 700, temperature: 0.4, purpose: 'review' })
    const text = String(out || '').trim()
    if (!text) return `第${n}章：评审没有返回内容（可能是超时或额度），稍后再试。`
    boardAppend(dir, { from: '评审', key: 'review', chapter: n, text: text.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' / ').slice(0, 300) })
  return `第${n}章 读者视角（只看了正文和语感样本，没看细纲）\n${text}`
  },
})
