import { useEffect, useRef, useState, type RefObject } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useCompositionGuard } from '../panels/agent/input-composition'
import { host } from '../../services/ipc-client'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Label } from '../ui/Label'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle } from '../ui/Dialog'

type ProjectDialogProps = Readonly<{ open: boolean; onClose: () => void }>

/** 主进程的重复目录报错带了绝对路径，弹窗里只留用户能改的那一句 */
function readableCreateError(message: string): string {
  if (message.includes('同名目录已存在')) return '同名作品已存在，请换一个名字。'
  return message
}

/**
 * 新建作品：只有书名和创建键。
 * 不给随机书名（兜底名进了书库就是垃圾），不给占位提示，不解释存到哪。
 */
export default function NewProjectDialog(props: ProjectDialogProps) {
  const { open, onClose } = props
  const buildProject = useProjectStore(state => state.buildProject)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  /* 锁必须同步：state 要等下一次渲染才变成 true，双击的两次 click 会同时看到旧值 */
  const submittingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 每次打开都从空名字开始
  useEffect(() => {
    if (open) {
      setName('')
      setError('')
    }
  }, [open])

  const create = async () => {
    if (submittingRef.current) return
    const trimmed = name.trim()
    if (!trimmed) return
    submittingRef.current = true
    setCreating(true)
    setError('')
    try {
      const booksDir = await host.invoke('wuqiao:get-books-dir').catch(() => '')
      const created = await buildProject(
        { name: trimmed, path: booksDir || '', genre: '', targetAudience: '' },
        {
          report: message => {
            setError(readableCreateError(message))
            requestAnimationFrame(() => inputRef.current?.focus())
          },
        }
      )
      if (created) onClose()
    } finally {
      submittingRef.current = false
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent className="max-w-[380px]">
        <DialogHeader>
          <DialogTitle>新建作品</DialogTitle>
        </DialogHeader>

        <NameField
          value={name}
          inputRef={inputRef}
          error={error}
          onChange={next => {
            setName(next)
            if (error) setError('')
          }}
          onSubmit={() => void create()}
        />

        <DialogFooterActions
          creating={creating}
          confirmDisabled={!name.trim()}
          onClose={onClose}
          onCreate={create}
        />
      </DialogContent>
    </Dialog>
  )
}

/** 书名输入格：标签、错误提示、受控输入与回车提交收在这一层，弹窗壳只负责开合 */
function NameField({
  value,
  inputRef,
  error,
  onChange,
  onSubmit,
}: {
  value: string
  inputRef: RefObject<HTMLInputElement | null>
  error: string
  onChange: (next: string) => void
  onSubmit: () => void
}) {
  const errorId = 'wq-new-book-name-error'
  /* 中文输入法组词时按回车是上屏选词，不是"创建"（见 input-composition.ts） */
  const guard = useCompositionGuard()
  return (
    <div className="px-5 py-2">
      <Label htmlFor="wq-new-book-name">作品名称</Label>
      <Input
        ref={inputRef}
        id="wq-new-book-name"
        value={value}
        autoFocus
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        className={error ? 'border-[var(--color-error)]' : undefined}
        onChange={event => onChange(event.target.value)}
        {...guard.compositionHandlers}
        onKeyDown={event => {
          if (guard.isGuarded(event)) return
          if (event.key === 'Enter') onSubmit()
        }}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 ui-label text-[var(--color-error)]">
          {error}
        </p>
      )}
    </div>
  )
}

/** 弹窗底部动作：取消走幽灵钮，创建钮在空名或提交中时不可点 */
function DialogFooterActions({
  creating,
  confirmDisabled,
  onClose,
  onCreate,
}: {
  creating: boolean
  confirmDisabled: boolean
  onClose: () => void
  onCreate: () => void
}) {
  return (
    <DialogFooter>
      <Button variant="ghost" onClick={onClose}>
        取消
      </Button>
      <Button onClick={onCreate} disabled={confirmDisabled || creating}>
        {creating ? '创建中…' : '创建'}
      </Button>
    </DialogFooter>
  )
}
