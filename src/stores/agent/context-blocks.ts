import type { InjectionBlock } from '../../components/panels/agent/ContextInjectionRow'
import { skillRegistry } from '../../services/agent/skill-registry'
import { toolRegistry } from '../../services/agent/tool-registry'
import { useEditorStore } from '../editor-store'
import { useProjectStore } from '../project-store'

/**
 * 每轮发给引擎的上下文装配，以及"会话被重建"时的记忆恢复。
 *
 * 边界很清楚：
 *   · 这里只产出**文本与结构化块**，不碰会话状态、不碰网络；
 *   · 注入什么由"引擎知不知道"决定 —— 引擎已经知道的事实（书路径、文件绝对路径）
 *     再写一遍只是烧 token，还会把对话刷成噪声。
 */

/**
 * 会话被重建时，用本地 transcript 补一段"我们之前说到哪了"。
 *
 * 触发面很宽（插话、手动停止、引擎会话失效），所以只做一个函数、不四处打补丁：
 * `wuqiaoSessionId` 一缺，引擎就是一张白纸，而本地消息还在，
 * 不补的话模型只能靠自己翻目录猜 —— 于是"写第三章"变成"接着写第 11 章"。
 *
 * 只拼进发出去的 prompt，不拼进界面上的用户消息：聊天记录不能被运维文本污染。
 * 只带 3 条、每条 200 字是刻意的 —— 这是恢复上下文，不是重放历史。
 */
export function buildContextRecap(messages: Array<{ role: string; content?: string }>): string {
  const asks = messages
    .filter(m => m.role === 'user' && (m.content ?? '').trim())
    .slice(-3)
    .map(m => (m.content ?? '').trim().slice(0, 200))
  if (asks.length === 0) return ''   // 一条用户消息都没有就不凭空造背景

  let inProgress = ''
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'assistant' && (m.content ?? '').trim()) {
      inProgress = (m.content ?? '').trim().slice(0, 200)
      break
    }
  }

  const lines = [
    '【引擎会话被重建 · 以下是恢复上下文用的记录，不是新指令】',
    '用户此前的要求（由早到晚）：',
    ...asks.map((a, i) => `${i + 1}. ${a}`),
  ]
  if (inProgress) lines.push('', `之前你正在处理：${inProgress}`)
  lines.push('', '【以上是背景。请接着完成用户此前的任务，并处理下面这条新消息：】', '')
  return lines.join('\n')
}

/** `/help`：命令清单按真实注册的工具/Skill 生成，不写死数字 */
export function buildHelpText(): string {
  const lines = [
    '## WuQiao AI 助手 — 帮助',
    '',
    '### 可用命令',
    '- `/clear` — 清空当前对话',
    '- `/new` — 开始新对话',
    '- `/help` — 显示此帮助信息',
    '- `/status` — 查看项目状态',
    '',
    '### @ 提及',
    '输入 `@` 可引用项目上下文：故事大纲、人物库、细纲、知识库等。',
    '',
    '### 可用工具',
    `当前已加载 **${toolRegistry.listAll().length}** 个工具、**${skillRegistry.listAll().length}** 个 Skill。`,
    '',
    '### Skill 命令',
    ...skillRegistry.listAll().map(s => `- \`/${s.descriptor.id}\` — ${s.descriptor.summary}`),
    '',
    '有任何创作问题，直接问我即可！',
  ]
  return lines.join('\n')
}

/**
 * 把"这一轮注入了什么"拆成结构化块，同时拼出发出去的正文。
 *
 * 结构化块是给界面看的（ContextInjectionRow）：用户要能核对
 * "它到底知不知道我在哪本书里、有没有收到我引用的那章"，而不是只有一段看不见的拼串。
 *
 * 注入原则：只补**引擎拿不到的运行时事实**。
 *   · @当前章节 → 引用正文（截 1500 字，Engine 读不到编辑器里的未保存内容）
 *   · @提及     → 只给"该先读什么"的指引，正文由工具自己去取，取不到会如实说
 *   · 当前工作区 → 书名 + 当前打开的文件名；只进 body（模型知道自己在哪本书），
 *     不进 blocks —— 界面上没有可看的内容，就不该出现一条可展开行
 * 「执行原则」不在这里：它是静态指令，已进 AGENTS.md 当稳定前缀（可缓存）。
 */
export function buildAgentContextBlocks(text: string): { blocks: InjectionBlock[]; body: string } {
  const blocks: InjectionBlock[] = []
  let body = text

  if (text.includes('@当前章节')) {
    const editor = useEditorStore.getState()
    const tab = editor.tabs.find(t => t.id === editor.activeTabId)
    const content = tab?.content?.trim()
    if (content) {
      const name = tab?.name || '当前章节'
      const excerpt = content.slice(0, 1500)
      blocks.push({
        source: '引用章节',
        summary: name + (content.length > 1500 ? '（截取前 1500 字）' : ''),
        body: excerpt,
      })
      body = text.replaceAll('@当前章节', `【${name}】\n${excerpt}`)
    }
  }

  const mentionHints: Record<string, string> = {
    '@上一章': '（先读上一章定稿，再答；用于衔接）',
    '@本章细纲': '（先读本章细纲再答：novel_plan）',
    '@角色卡': '（先读 人物库.md 里的角色卡再答）',
    '@故事架构': '（先读 故事架构/ 与卷纲再答）',
    '@项目文件': '（需要时用文件工具读本书目录里的文件）',
  }
  for (const [token, hint] of Object.entries(mentionHints)) {
    if (body.includes(token)) body = body.replaceAll(token, hint)
  }

  try {
    const project = useProjectStore.getState().currentProject
    const editor = useEditorStore.getState()
    const tab = editor.tabs.find(t => t.id === editor.activeTabId)
    const facts: string[] = []
    if (project?.name) facts.push(`当前小说：${project.name}`)
    if (tab?.name) facts.push(`当前打开文件：${tab.name}`)
    if (facts.length > 0) {
      /* 只拼进发出去的 body，**不 push 到 blocks**：
         界面上它是一个"点开只有一行当前小说"的零信息展开（截图里的「当前工作区 · 212」），
         用户要的是核对"注入了什么有内容的东西"，不是看一句书名。
         模型仍然收到这段（它需要知道自己在哪本书里）。 */
      body = `【当前工作区】\n${facts.join('\n')}\n\n${body}`
    }
  } catch { /* 拿不到工作区就不注入 */ }

  return { blocks, body }
}
