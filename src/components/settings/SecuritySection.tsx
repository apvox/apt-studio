import { useState } from 'react'
import { Lock, Unlock } from 'lucide-react'
import { useLockStore } from '../../stores/lock-store'
import ThemeSelect from '../ui/ThemeSelect'
import { Input } from '../ui/Input'
import { Button } from '../ui/Button'

const AUTO_LOCK_OPTIONS = [
  { value: 0, label: '关闭' }, { value: 1, label: '1 分钟' }, { value: 3, label: '3 分钟' },
  { value: 5, label: '5 分钟' }, { value: 10, label: '10 分钟' }, { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' }, { value: 60, label: '1 小时' },
]

export function SecuritySection() {
  const hasPassword = useLockStore((s) => s.hasPassword)
  const autoLockMinutes = useLockStore((s) => s.autoLockMinutes)
  const setPassword = useLockStore((s) => s.setPassword)
  const changePassword = useLockStore((s) => s.changePassword)
  const clearPassword = useLockStore((s) => s.clearPassword)
  const setAutoLockMinutes = useLockStore((s) => s.setAutoLockMinutes)
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const handleSetPassword = async () => {
    setError(''); setSuccess('')
    if (newPwd.length < 4) { setError('密码至少4位'); return }
    if (newPwd !== confirmPwd) { setError('两次密码不一致'); return }
    /* store 返回的是 {success,error}，不是布尔——直接 if (result) 永远为真，
       失败也会显示「密码已设置」。 */
    const result = await setPassword(newPwd)
    if (result.success) { setSuccess('密码已设置'); setNewPwd(''); setConfirmPwd('') }
    else setError(result.error || '设置失败')
  }

  const handleChangePassword = async () => {
    setError(''); setSuccess('')
    if (!oldPwd) { setError('请输入旧密码'); return }
    if (newPwd.length < 4) { setError('新密码至少4位'); return }
    if (newPwd !== confirmPwd) { setError('两次密码不一致'); return }
    const result = await changePassword(oldPwd, newPwd)
    if (result.success) { setSuccess('密码已修改'); setOldPwd(''); setNewPwd(''); setConfirmPwd('') }
    else setError(result.error || '修改失败')
  }

  const handleClearPassword = async () => {
    setError(''); setSuccess('')
    if (!oldPwd) { setError('请输入密码验证'); return }
    const result = await clearPassword(oldPwd)
    if (result.success) { setSuccess('密码已移除'); setOldPwd('') }
    else setError(result.error || '清除失败')
  }

  return (
    <div className="wq-sf-form" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      {/* 自动锁屏 */}
      <div className="p-3 rounded-xl space-y-2" style={{ border: '0.5px solid var(--color-border)', backgroundColor: 'var(--color-panel)' }}>
        <div className="flex items-center gap-2">
          <Lock size={14} style={{ color: 'var(--color-text-muted)' }} />
          <span className="ui-label font-medium" style={{ color: 'var(--color-text)' }}>自动锁屏</span>
        </div>
        <ThemeSelect
          width={200}
          height={40}
          value={String(autoLockMinutes)}
          options={AUTO_LOCK_OPTIONS.map((o) => ({ value: String(o.value), label: o.label }))}
          onChange={(v) => setAutoLockMinutes(Number(v))}
        />
      </div>

      {/* 密码管理 */}
      <div className="p-3 rounded-xl space-y-3" style={{ border: '0.5px solid var(--color-border)', backgroundColor: 'var(--color-panel)' }}>
        <div className="flex items-center gap-2">
          {hasPassword ? <Unlock size={14} style={{ color: 'var(--color-success, #22c55e)' }} /> : <Lock size={14} style={{ color: 'var(--color-text-muted)' }} />}
          <span className="ui-label font-medium" style={{ color: 'var(--color-text)' }}>{hasPassword ? '已设置密码' : '未设置密码'}</span>
        </div>

        {!hasPassword ? (
          <div className="space-y-2">
            <Input type="password" value={newPwd} onChange={e => setNewPwd(e.target.value)} placeholder="新密码" className="ui-label" style={{ height: 44 }} />
            <Input type="password" value={confirmPwd} onChange={e => setConfirmPwd(e.target.value)} placeholder="确认密码" className="ui-label" style={{ height: 44 }} />
            <Button size="sm" style={{ height: 44, borderRadius: 12, padding: '0 18px' }} onClick={handleSetPassword}>设置密码</Button>
          </div>
        ) : (
          <div className="space-y-2">
            <Input type="password" value={oldPwd} onChange={e => setOldPwd(e.target.value)} placeholder="当前密码" className="ui-label" style={{ height: 44 }} />
            <Input type="password" value={newPwd} onChange={e => setNewPwd(e.target.value)} placeholder="新密码（修改时填写）" className="ui-label" style={{ height: 44 }} />
            <Input type="password" value={confirmPwd} onChange={e => setConfirmPwd(e.target.value)} placeholder="确认新密码" className="ui-label" style={{ height: 44 }} />
            <div className="flex gap-2">
              <Button size="sm" onClick={handleChangePassword}>修改密码</Button>
              <Button size="sm" variant="outline" onClick={handleClearPassword}>移除密码</Button>
            </div>
          </div>
        )}

        {error && <p className="ui-label" style={{ color: 'var(--color-error, #ef4444)' }}>{error}</p>}
        {success && <p className="ui-label" style={{ color: 'var(--color-success, #22c55e)' }}>{success}</p>}
      </div>
    </div>
  )
}
