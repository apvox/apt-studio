/**
 * 产物卡片：agent 建了/改了文件、起了工作流时显示，点一下直接跳过去。
 */
import { FileText, Pencil, Play, ExternalLink } from 'lucide-react'
import type { ToolArtifact } from '../../../services/agent/tool-registry'
import { useEditorStore } from '../../../stores/editor-store'
import { host } from '../../../services/ipc-client'

interface Props {
  artifact: ToolArtifact
}

const ICONS = {
  file_created: FileText,
  /* 「已修改」以前用 FolderOpen——一条改动文件记成文件夹图标，
     几张卡叠在底部就像一堆莫名出现的文件夹，点开还不是文件。
     改动就是改动：用笔，不用文件夹。 */
  file_modified: Pencil,
  workflow_started: Play,
  tab_opened: ExternalLink,
} as const

const LABELS: Record<ToolArtifact['type'], string> = {
  file_created: '新建文件',
  file_modified: '已修改',
  workflow_started: '工作流',
  tab_opened: '已打开',
}

/** 读取失败时给用户的解释：临时文件说临时文件，别让人去查相对路径 */
function failureNote(path: string, reason: string, outsideProject: boolean): string {
  if (outsideProject) {
    return [
      `⚠ 读取失败：${reason}`,
      '',
      `路径：${path}`,
      '',
      '**这是一个临时文件**（不在当前项目目录里）。',
      'agent 排查问题时常在 %TEMP% 下写临时脚本，系统清理后文件就没了。',
      '卡片只是如实记录"它当时写过这个"，不是 bug。要留证据的话，让它写进项目目录。',
    ].join('\n')
  }
  return [
    `⚠ 读取失败：${reason}`,
    '',
    `路径：${path}`,
    '',
    '可能原因：',
    '· 文件不在当前项目目录下（相对路径解析错了）',
    '· 文件已被移动或删除',
    '· 主进程拒绝了越界访问',
  ].join('\n')
}

export default function ArtifactCard({ artifact }: Props) {
  const { type, name, path, outsideProject } = artifact
  const Icon = ICONS[type] ?? FileText

  const open = async () => {
    if (!path || type === 'workflow_started') return

    let content = ''
    let error = ''
    try {
      const result = await host.invoke('fs:read-file', path)
      if (result.success) content = result.content
      else error = result.error || '未知原因'
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }

    if (error) console.error('[ArtifactCard] 读取失败:', path, error)

    useEditorStore.getState().openTab({
      // 用路径当 id：同一份文件点两次不会再开两个页签
      id: `artifact-${path}`,
      name,
      type: 'chapter',
      filePath: path,
      content: error ? failureNote(path, error, !!outsideProject) : content,
    })
  }

  return (
    <div
      className={outsideProject ? 'artifact-card opacity-75' : 'artifact-card'}
      onClick={open}
      title={outsideProject ? `${path}\n\n⚠ 临时文件（不在当前项目内），可能已被系统清理` : path}
    >
      <div className="artifact-icon">
        <Icon size={13} />
      </div>
      <span className="artifact-name">{name}</span>
      <span className="artifact-type">{outsideProject ? '临时文件' : LABELS[type]}</span>
    </div>
  )
}
