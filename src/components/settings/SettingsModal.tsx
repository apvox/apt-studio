import { useState, useEffect } from 'react'
import {
  X, Settings2, Cpu, Type, MessageSquare, Users, Eye, Puzzle, Globe, Shield, Keyboard,
} from 'lucide-react'
import { useLLMStore } from '../../stores/llm-store'
import { GeneralSection } from './GeneralSection'
import { LLMSection } from './LlmSection'
import { ProxySection } from './ProxySection'
import { EditorSection } from './EditorSection'
import { AppearanceSection } from './AppearanceSection'
import { SecuritySection } from './SecuritySection'
import { PromptsSection } from './PromptsSection'
import { SkillsSection } from './SkillsSection'
import { ShortcutsSection } from './ShortcutsSection'
import NameTableSection from './NameTableSection'

// 分节清单：左侧导航项的数据结构

type SettingsSection = 'general' | 'llm' | 'plugins' | 'shortcuts' | 'proxy' | 'editor' | 'appearance' | 'prompts' | 'security' | 'names'

/** 左侧导航的一个分节：身份、标题、图标与一句说明 */
interface SectionEntry {
  description: string
  icon: React.ReactNode
  id: SettingsSection
  label: string
}

/**
 * 设置的分节。
 * 不做分组小标题，十项按"最常改的在上"平铺；每项说明压到一句。
 * 顺序判据：日常打开设置大多是为了改前几项；模型、代理、安全很少动，压到后面。
 */
const SECTIONS: SectionEntry[] = [
  { id: 'general', label: '通用', icon: <Settings2 size={16} />, description: '书库位置、回车行为' },
  /* 模型放第二位：配一次之后平时主要是查看当前用的模型；
     提供商信息很少改，落在这一节底部。 */
  { id: 'llm', label: '生成模型', icon: <Cpu size={16} />, description: '服务商与模型' },
  { id: 'editor', label: '编辑器', icon: <Type size={16} />, description: '字号与字体' },
  { id: 'prompts', label: '提示词与人设', icon: <MessageSquare size={16} />, description: '人设、写作要求、高级提示词' },
  { id: 'names', label: '名字表', icon: <Users size={16} />, description: '禁用名字' },
  { id: 'appearance', label: '外观', icon: <Eye size={16} />, description: '主题' },
  { id: 'plugins', label: '技能', icon: <Puzzle size={16} />, description: '启用与停用' },
  { id: 'shortcuts', label: '快捷键', icon: <Keyboard size={16} />, description: '查看与改键' },
  /* 代理、安全：装一次基本不再动，压到最后 */
    { id: 'proxy', label: '网络代理', icon: <Globe size={16} />, description: 'HTTP / SOCKS5' },
  { id: 'security', label: '安全', icon: <Shield size={16} />, description: '锁屏密码' },
]

// 弹窗主体：状态、空模型行清理与布局渲染

interface SettingsModalProps {
  onClose: () => void
  open: boolean
}

export default function SettingsModal({ open, onClose }: SettingsModalProps) {
  /* 默认选中「通用」：打开设置最常见的目的是改行为/外观，
     不是每次都要看模型配置。 */
  const [section, setSection] = useState<SettingsSection>('general')

  /* 关闭时丢弃还没填的模型行：添加模型会先追加一条空模型，用户不填就留在 store 里，
     模型切换器按用途过滤后下拉里会出现一条空白项。
     为什么在这里清理、不在 store 里过滤：设置页必须看得见那条空行才能填它，
     所以只在"离开编辑界面"这个时刻丢弃。
     判据 `modelName.trim() === ''`：这是模型能不能发出去的最小条件
     （空字符串 = 连调哪个模型都不知道）。
     放在早退之前 —— hook 必须无条件执行（`if (!open) return null` 之后就跑不到了）。 */
  useEffect(() => {
    if (open) return
    const empties = useLLMStore.getState().models.filter((m) => m.modelName.trim() === '')
    for (const m of empties) void useLLMStore.getState().removeModel(m.id)
  }, [open])

  if (!open) return null

  return (
    <div
      className="wuqiao-modal-mask fixed inset-0 z-50 flex items-center justify-center"
      data-wuqiao-modal
      style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      {/* 设置外壳：面板尺寸、圆角、背景与阴影由 `.wq-sr-panel` 统一定义，这里不再内联手算。 */}
      <div className="wq-sr-panel wuqiao-modal-panel">
        {/* 左侧导航 */}
        <aside className="wq-sr-nav">
          {/* 导航标题是一行 16px/24 · 500 的文字，不带图标 */}
          <div className="wq-sr-navTitle">设置</div>
          {/* 导航项外面包一层 .navList（flex column · gap 4px） */}
          <div className="wq-sr-navList">
          {SECTIONS.map((s) => (
            <div key={s.id}>
              <button onClick={() => setSection(s.id)}
                className={'wq-sr-navCell' + (section === s.id ? ' wq-sr-active' : '')}>
                <span className="wq-sr-navIcon">{s.icon}</span>
                <span className="wq-sr-navLabel">{s.label}</span>
              </button>
            </div>
          ))}
          </div>
        </aside>

        {/* 右侧内容区 */}
        <div className="wq-sr-content">
          <div className="wq-sr-header">
            {/* 头部固定 54px 高，里面只放动作和关闭按钮；分节标题由各分节自己在内容区渲染。
                标题和说明不能塞进这个 54px 的盒子，否则总高超限、文字溢出重叠。 */}
            <div className="wq-sr-actions">
            <button onClick={onClose} className="wq-sr-close">
              <X size={16} />
            </button>
            </div>
          </div>
          <div className="wq-sr-options">
            {/* 分节标题由各分节自己渲染（h2.title + p.intro 在 section 容器最前面）。
                外壳不再代渲一份 —— 否则就是双重标题。 */}
            {section === 'general' && <GeneralSection />}
            {section === 'llm' && <LLMSection purposes={['generation', 'refinement', 'summary']} purposeLabel="生成模型" />}
            {section === 'plugins' && <SkillsSection />}
            {section === 'shortcuts' && <ShortcutsSection />}
            {section === 'proxy' && <ProxySection />}
            {section === 'editor' && <EditorSection />}
            {section === 'appearance' && <AppearanceSection />}
            {section === 'prompts' && <PromptsSection />}
            {section === 'security' && <SecuritySection />}
        {section === 'names' && <NameTableSection />}
          </div>
        </div>
      </div>
    </div>
  )
}
