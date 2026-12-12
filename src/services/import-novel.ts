/**
 * import-novel.ts — 小说导入（3md 体系）
 * 重写：替代旧 import-workflow（写 DB 蓝图 + AI 推演——旧引擎残留）。
 * 新逻辑：导入 = 写 章节内容/第X章.md + 生成 3md 骨架（世界观/人物库/章节摘要）。
 * 不做 AI 推演设定——信任 markdown 原则，设定由助手/作者按需填充（钱花刀刃）。
 *
 * 落盘整套挪进主进程 `import:write-novel`。
 *   渲染层逐章 `fs:write-file` 时，第 30 章失败会留下前 29 章半成品，既不能回滚也
 *   无法分辨哪些是导入的；主进程现在先查重、写临时文件、逐个 rename，任一步失败
 *   就删掉本次新建的文件。
 */
import { host } from './ipc-client'
import { getAssistantName } from '../stores/assistant-store'

export interface ImportedChapter {
  ordinal: number
  title: string
  body: string
  chars?: number
}

export interface ImportCallbacks {
  onProgress?: (pct: number, msg: string) => void
}

/** 导入小说到 3md 项目 */
export async function importNovelToProject(
  projectPath: string,
  chapters: ImportedChapter[],
  callbacks?: ImportCallbacks,
): Promise<{ success: boolean; error?: string; written: number }> {
  const report = (pct: number, msg: string) => callbacks?.onProgress?.(pct, msg)
  report(5, `准备写入 ${chapters.length} 章…`)

  try {
    const r = (await host.invoke('import:write-novel', projectPath, chapters.map(ch => ({
      ordinal: ch.ordinal,
      title: ch.title,
      body: ch.body,
    })))) as { success?: boolean; written?: number; error?: string } | null

    if (!r?.success) {
      report(100, '导入未完成')
      return { success: false, error: r?.error || '导入失败（主进程未返回原因）', written: 0 }
    }
    report(100, '导入完成')
    return { success: true, written: r.written ?? 0 }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e), written: 0 }
  }
}

/** 预估导入成本（已简化——导入不再调 LLM，纯文件写入 ≈ 0 token） */
export function estimateImportCost(_totalWords: number, chapterCount: number): {
  estimatedTokens: number
  estimatedMinutes: number
  breakdown: string
} {
  return {
    estimatedTokens: 0,
    estimatedMinutes: 0,
    breakdown: ['· 纯文件导入：零 LLM 调用', `· ${chapterCount} 章直接写入章节内容/`, `· 设定由${getAssistantName()}与作者后续按需补充`].join('\n'),
  }
}
