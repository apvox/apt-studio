import { useEffect, useState } from 'react'
import ThemeSelect from '../ui/ThemeSelect'
import { Label } from '../ui/Label'
import { Input } from '../ui/Input'
import { Switch } from '../ui/Switch'
import { host } from '../../services/ipc-client'

export function ProxySection() {
  const [config, setConfig] = useState({ enabled: false, type: 'http' as 'http' | 'socks5', host: '', port: 7890 })

  useEffect(() => {
    host.invoke('config:get').then((c: { proxy?: { enabled: boolean; type: 'http' | 'socks5'; host: string; port: number } } | null) => { if (c?.proxy) setConfig(c.proxy) }).catch(() => {})
  }, [])

  // save 接收最新值：React state 异步，闭包里的旧 config 会导致"关了却保存开"
  const save = (next: typeof config) => { host.invoke('config:set', { proxy: next }) }

  return (
    <div className="wq-sf-form" style={{ maxWidth: 'calc(600px * var(--ui-scale, 1))' }}>
      <div className="flex items-center gap-3">
        <Switch on={config.enabled} onFlip={(v) => {
          const next = { ...config, enabled: v }
          setConfig(next)
          save(next)
        }} />
        <span className="ui-label" style={{ color: 'var(--color-text)' }}>启用代理</span>
      </div>
      {config.enabled && (
        <div className="space-y-3 p-3 rounded-xl" style={{ border: '0.5px solid var(--color-border)', backgroundColor: 'var(--color-panel)' }}>
          <div><Label className="ui-label">类型</Label>
            <ThemeSelect
              width={140}
              height={40}
              value={config.type}
              options={[{ value: 'http', label: 'HTTP' }, { value: 'socks5', label: 'SOCKS5' }]}
              onChange={(v) => {
                const next = { ...config, type: v as 'http' | 'socks5' }
                setConfig(next)
                save(next)
              }}
            />
          </div>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>
            <div className="col-span-2"><Label className="ui-label">主机</Label><Input value={config.host} onChange={e => {
              const next = { ...config, host: e.target.value }
              setConfig(next)
              save(next)
            }} placeholder="127.0.0.1" className="mt-1" /></div>
            <div><Label className="ui-label">端口</Label><Input type="number" value={config.port} onChange={e => {
              const next = { ...config, port: Number(e.target.value) }
              setConfig(next)
              save(next)
            }} className="mt-1" /></div>
          </div>
        </div>
      )}
    </div>
  )
}
