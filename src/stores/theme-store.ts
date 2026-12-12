import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { Moon, ScrollText, Sun } from 'lucide-react'
import { host } from '../services/ipc-client'

/* ════════════════════════════════════════════════════════════════
 * 一、数据表（纯值：不读 DOM、不碰 store）
 *
 * 为什么单独一层：主题与字体的候选清单是"事实"，展示派生表（名字/色块/图标/深浅）
 * 全部由这一张表长出来。加主题只改这一段，不会再有几张平行表漏改一处就静默出错。
 * 真实配色写在 CSS 的 `html.<theme>` 规则里，这里的 color 只用于标题栏与设置页色块。
 * ════════════════════════════════════════════════════════════════
 */

type ThemeMeta = {
  name: string
  color: string
  icon: typeof Sun
  dark: boolean
}

const THEME_TABLE = {
  dark: { name: '默认', color: '#1e1f22', icon: Moon, dark: true },
  light: { name: '亮色', color: '#f7f9fc', icon: Sun, dark: false },
  'mojing-paper': { name: '墨镜纸', color: '#f4ecd8', icon: ScrollText, dark: false },
  'ink-paper': { name: '墨纸', color: '#f5f0e6', icon: ScrollText, dark: false },
  'mist-mountain': { name: '烟霞', color: '#e8f0f4', icon: ScrollText, dark: false },
  'bamboo-grove': { name: '竹林', color: '#e8f2e6', icon: ScrollText, dark: false },
  'crimson-dusk': { name: '胭脂', color: '#f2e4dc', icon: ScrollText, dark: false },
  'night-ink': { name: '夜墨', color: '#0c1420', icon: Moon, dark: true },
} as const satisfies Record<string, ThemeMeta>

export type Theme = keyof typeof THEME_TABLE

export const THEME_ORDER = Object.keys(THEME_TABLE) as Theme[]

function pluck<K extends keyof ThemeMeta>(key: K): Record<Theme, ThemeMeta[K]> {
  const out = {} as Record<Theme, ThemeMeta[K]>
  for (const theme of THEME_ORDER) out[theme] = THEME_TABLE[theme][key]
  return out
}

export const THEME_NAMES = pluck('name')
export const THEME_COLORS = pluck('color')
export const THEME_ICONS = pluck('icon')
/** 全量表而非使用处写 `t === 'dark' || …`：漏登记会编译报错，不会静默当浅色 */
export const THEME_IS_DARK = pluck('dark')

export type FontId = 'inter' | 'noto-sans-sc' | 'lxgw-wenkai' | 'noto-serif-sc' | 'system'

/** 字体候选项：标识 / 中文名 / 拉丁名 / 说明 / 字体栈 / 预览样句 */
export interface FontFace {
  key: FontId
  /** 界面主标签（中文名） */
  name: string
  /** 拉丁字形名，英文环境对照用 */
  latin: string
  /** 选用说明 */
  note: string
  /** 实际写进 CSS 变量的 font-family 栈 */
  stack: string
  /** 预览样句：中英混排，能看出两种字形的差别 */
  sample: string
}

/** 种子行：与 FontFace 字段一一对应，登记时只填值，不重复铺字段骨架 */
type FontSeed = [key: FontId, name: string, latin: string, note: string, stack: string, sample: string]

const FONT_SEEDS: FontSeed[] = [
  [
    'inter',
    'Inter',
    'Inter',
    '现代 UI 字形，英文排版干净，界面默认选用',
    "'Inter', system-ui, sans-serif",
    'Aa Bb 段落 012',
  ],
  [
    'noto-sans-sc',
    '思源黑体',
    'Noto Sans SC',
    '黑体一路，中英文兼顾，版面简洁现代',
    "'Noto Sans SC', sans-serif",
    '黑体 Sans 样稿',
  ],
  [
    'lxgw-wenkai',
    '霞鹜文楷',
    'LXGW WenKai',
    '楷体一路，温润舒展，最适合中文长篇',
    "'LXGW WenKai', serif",
    '月明船笛参差起',
  ],
  [
    'noto-serif-sc',
    '思源宋体',
    'Noto Serif SC',
    '字形端正，印刷质感强，适合正式文稿',
    "'Noto Serif SC', serif",
    '旧事随流水 012',
  ],
  [
    'system',
    '系统默认',
    'System UI',
    '跟随本机自带字形，不外挂字体文件',
    'system-ui, -apple-system, sans-serif',
    'Aa Bb 系统 012',
  ],
]

export const FONT_OPTIONS: FontFace[] = FONT_SEEDS.map(
  ([key, name, latin, note, stack, sample]) => ({ key, name, latin, note, stack, sample })
)

/** key → 字体栈，派生自上表，不另抄一份映射 */
const FONT_FAMILY = new Map(FONT_OPTIONS.map(font => [font.key, font.stack]))
const familyOf = (font: FontId): string | undefined => FONT_FAMILY.get(font)

// ── 缩放档位 ─────────────────────────────────────────────────

const ZOOM_STEP = 0.05
const ZOOM_MIN = 0.7
const ZOOM_MAX = 1.5

const clampZoom = (value: number) => +Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)).toFixed(2)

// ── 选择归一 ──────────────────────────────────────────────────

/** 首次启动跟随系统，避免深夜打开时白屏刺眼 */
function systemPreferredTheme(): Theme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark'
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

/** 存档值归一：system 跟随系统，galaxy/paper/night 是旧 ID，未知值落默认暗色 */
function normalizeTheme(theme: string): Theme {
  switch (theme) {
    case 'system':
      return systemPreferredTheme()
    case 'galaxy':
      return 'night-ink'
    case 'paper':
      return 'mojing-paper'
    case 'night':
      return 'dark'
    default:
      return (theme in THEME_TABLE ? theme : 'dark') as Theme
  }
}

/* ════════════════════════════════════════════════════════════════
 * 二、DOM 写入器（只把当前值落到 document 根；不记选择、不持久化）
 *
 * 为什么单独一层：选择与持久化属于状态层，而"把变量写进根元素、切 class、
 * 管过渡锁定"是渲染层的副作用。两层分开后，store 动作不再直接操作 DOM 细节。
 * ════════════════════════════════════════════════════════════════
 */

type TransitionHandle = { finished: Promise<void>; skipTransition: () => void }
type TransitionDocument = Document & {
  startViewTransition?: (update: () => void) => TransitionHandle
}

/** dark 是 :root 的默认值，不加 class */
function writeThemeClass(theme: Theme): void {
  const root = document.documentElement
  root.classList.remove(...THEME_ORDER)
  if (theme !== 'dark') root.classList.add(theme)
}

const SWAP_CLASS = 'wq-theme-swap'
const SWAP_RELEASE_MS = 400

/**
 * 换主题过渡的全部易变状态：忙闲、当前快照、结算订阅者、掐过渡的定时器。
 * 为什么收成一个对象：两阶段锁定只靠这一份状态，不再有散在各处的 flag 互相等。
 */
const transition = {
  busy: false,
  handle: null as TransitionHandle | null,
  listeners: new Set<() => void>(),
  timer: null as ReturnType<typeof setTimeout> | null,
}

/** 换主题彻底结束后触发的长期订阅；每次换主题都会回调，返回退订函数 */
export function onThemeRendered(fn: () => void): () => void {
  transition.listeners.add(fn)
  return () => {
    transition.listeners.delete(fn)
  }
}

/** 换主题的淡入/快照冻结是否还在进行 */
export function isThemeTransitionLocked(): boolean {
  return transition.busy
}

/**
 * 阶段二（解锁）：忙闲置回 false，清空当前快照，再逐个通知结算订阅者。
 * 单个订阅者炸了不能连累其它人。
 */
function releaseTransition(): void {
  transition.busy = false
  transition.handle = null
  for (const fn of [...transition.listeners]) {
    try {
      fn()
    } catch {
      // 忽略
    }
  }
}

/**
 * 掐掉全树颜色过渡（CSS 见 index.css 的 .wq-theme-swap）。
 *
 * 为什么必须掐：studio.css / Tailwind 的 transition-colors 给上百个节点各挂了一条
 * 120–180ms 的 background-color / color 过渡。主题一换，它们不是"变一次色"，
 * 而是连续 120ms 每帧重绘这几十上百个节点，而 VT 的冻结窗口正好落在里面。
 * 掐掉之后：新主题一次性算完画完，过渡只由那张快照负责。
 *
 * 400ms 窗口 = VT 淡入 170ms + 重绘 + 一帧余量；过了窗口就放开，
 * 平时的悬停 / 选中该有的过渡一点没少。
 */
function armSwapClass(): void {
  const root = document.documentElement
  root.classList.add(SWAP_CLASS)
  if (transition.timer) clearTimeout(transition.timer)
  transition.timer = setTimeout(() => {
    transition.timer = null
    root.classList.remove(SWAP_CLASS)
  }, SWAP_RELEASE_MS)
}

/**
 * 换主题的唯一入口，两阶段：
 *   阶段一（锁定 + 写入）：先掐颜色过渡、置忙，再把 class 写进根元素；
 *   阶段二（解锁）：快照淡入结束（或不支持 VT / 启动直写）后才解锁并通知订阅者。
 *
 * animate 只在用户主动换主题且动效开启时为 true。用 View Transitions 合成两张快照，
 * 而不是给每个节点加 transition：颜色散在几千个节点上，逐个插值会把渐变和
 * 阴影也算一遍，反而更卡。
 */
function commitTheme(theme: Theme, animate: boolean): void {
  const doc = document as TransitionDocument

  if (animate) {
    armSwapClass()
    transition.busy = true
  }

  if (!animate || typeof doc.startViewTransition !== 'function') {
    writeThemeClass(theme)
    if (animate) releaseTransition()
    return
  }

  if (transition.handle) {
    // 连续点主题：先收掉上一张快照，别叠两层；已结束的过渡再 skip 会抛，忽略
    try {
      transition.handle.skipTransition()
    } catch {
      // 忽略
    }
    transition.handle = null
  }

  try {
    const handle = doc.startViewTransition(() => writeThemeClass(theme))
    transition.handle = handle
    void handle.finished.finally(() => {
      // 只有"当前这一张"才有权宣告结束：连续点击时旧的 finished 会晚到，
      // 它一收尾就把新那次的重活提前放出来，等于白等。
      if (transition.handle === handle) releaseTransition()
    })
  } catch {
    // 页面隐藏/销毁时 VT 会拒绝启动，但颜色必须照常切过去
    writeThemeClass(theme)
    releaseTransition()
  }
}

const rootStyle = () => document.documentElement.style

/**
 * 编辑区缩放只作用于 `--ui-editor-scale`。
 *
 * 为什么不用 webFrame 全局缩放：那会把视口 CSS 宽度缩成 W/z，而面板下限是固定像素，
 * 于是放大时侧栏占比必然变大，且被顶上去的百分比会写回布局状态、缩回来不恢复。
 * 换成字号轴后视口尺寸不动，这三个问题在物理上不可能发生。
 *
 * 首次必须同步写：等下一帧会让编辑器先按 1.0 排一遍版再跳，看起来就是「打开时撑一下」。
 * 之后用 rAF 合帧，拖缩放条时一帧只写最后那个值。
 */
const scaleState = {
  applied: false,
  pending: null as number | null,
  raf: 0,
  legacyFactorCleared: false,
}

function writeEditorScale(zoom: number): void {
  if (!scaleState.applied) {
    scaleState.applied = true
    rootStyle().setProperty('--ui-editor-scale', String(zoom))
  } else {
    scaleState.pending = zoom
    if (!scaleState.raf) {
      scaleState.raf = requestAnimationFrame(() => {
        scaleState.raf = 0
        if (scaleState.pending === null) return
        rootStyle().setProperty('--ui-editor-scale', String(scaleState.pending))
        scaleState.pending = null
      })
    }
  }

  // Chromium 按 origin 持久化 zoom level，不主动清零的话，之前用过全局缩放的用户
  // 升级后视口仍是缩小的；只清一次。窗口已销毁等情况忽略。
  if (host.online && !scaleState.legacyFactorCleared) {
    scaleState.legacyFactorCleared = true
    try {
      host.zoom.setFactor(1)
    } catch {
      // 忽略
    }
  }
}

/** 编辑区字号与缩放是两个轴：字号是「多大字」，缩放是「整体推远推近」 */
function writeEditorFontSize(px: number): void {
  rootStyle().setProperty('--ui-editor-font', `${px}px`)
}

function writeFontVariable(variable: string, font: FontId): void {
  const family = familyOf(font)
  if (family) rootStyle().setProperty(variable, family)
}

/**
 * 界面动效开关落到 `<html data-motion>`。
 *
 * CSS 侧只认这一个属性：`html[data-motion="off"]` 把动画/过渡关掉。
 * 不用 `prefers-reduced-motion` 是因为本机系统设置恒为 reduce（MinAnimate=0），
 * 用它等于让所有动效在用户的机器上永远不生效。
 *
 * 用 dataset 而不是 class：类名会被主题切换、全树 class 操作碰到，
 * 属性只属于这一件事，不会和别的状态混在一起。
 */
function writeMotion(on: boolean): void {
  document.documentElement.dataset.motion = on ? 'on' : 'off'
}

/* ════════════════════════════════════════════════════════════════
 * 三、状态层（记住选择 / 明暗 / 字号 / 缩放 + 持久化）
 *
 * store 只持有事实与动作，所有 DOM 改动都委托给第二节的写入器；
 * 动作命名按"改什么"组织：apply* 落选择，resizeZoom 改档位，rehydrate 冷启动回填。
 * ════════════════════════════════════════════════════════════════
 */

interface ThemeState {
  theme: Theme
  /** 归一后的实际生效主题（'system' 等历史值在这里解析掉） */
  resolvedTheme: Theme
  zoom: number
  writingFont: FontId
  /** 编辑区字号真源；config.json 里那份没人读，已废弃 */
  editorFontSize: number
  uiFont: FontId

  applyTheme: (theme: Theme) => void
  rehydrate: () => void
  resizeZoom: (zoom: number) => void
  stepZoomIn: () => void
  stepZoomOut: () => void
  resetZoom: () => void
  applyWritingFont: (font: FontId) => void
  applyEditorFontSize: (px: number) => void
  applyUiFont: (font: FontId) => void
  /** 应用内「界面动效」开关；默认开，**不跟随系统 reduced-motion** */
  motion: boolean
  applyMotion: (on: boolean) => void
}

/** 落盘到 localStorage 的字段清单；键名即老用户存档里的字段，一个都不能改 */
const PERSIST_KEYS = ['theme', 'zoom', 'writingFont', 'uiFont', 'editorFontSize', 'motion'] as const

const initialTheme = systemPreferredTheme()

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: initialTheme,
      resolvedTheme: initialTheme,
      zoom: 1,
      writingFont: 'lxgw-wenkai',
      editorFontSize: 16,
      uiFont: 'inter',
      /**
       * 默认开。
       *
       * 为什么不读系统 `prefers-reduced-motion`：本机 Windows 的 MinAnimate=0 会让
       * 这个媒体查询恒为 true，"尊重系统设置"等于把界面动效全部关掉——用户看到的是
       * "做没做动效完全没区别"。所以动效由应用内的开关决定，不替系统做决定。
       */
      motion: true,

      applyTheme: theme => {
        const resolved = normalizeTheme(theme)
        set({ theme, resolvedTheme: resolved })
        // 只有主动换主题才做交叉淡化；启动时不做，否则首屏会闪。
        // 动效关掉时不启动 View Transition，主题直接一次性写死——开关必须有可见差别。
        commitTheme(resolved, get().motion)
      },

      rehydrate: () => {
        const state = get()
        const theme = normalizeTheme(state.theme)
        set({ theme, resolvedTheme: theme })
        commitTheme(theme, false)
        writeEditorScale(state.zoom)
        writeFontVariable('--font-writing', state.writingFont)
        writeFontVariable('--font-sans', state.uiFont)
        writeEditorFontSize(state.editorFontSize)
        writeMotion(state.motion)
      },

      stepZoomIn: () => {
        const next = clampZoom(get().zoom + ZOOM_STEP)
        set({ zoom: next })
        writeEditorScale(next)
      },

      stepZoomOut: () => {
        const next = clampZoom(get().zoom - ZOOM_STEP)
        set({ zoom: next })
        writeEditorScale(next)
      },

      resetZoom: () => {
        set({ zoom: 1 })
        writeEditorScale(1)
      },

      resizeZoom: zoom => {
        const next = clampZoom(zoom)
        set({ zoom: next })
        writeEditorScale(next)
      },

      applyWritingFont: font => {
        set({ writingFont: font })
        writeFontVariable('--font-writing', font)
      },

      applyEditorFontSize: px => {
        const next = Math.max(12, Math.min(24, Math.round(px)))
        set({ editorFontSize: next })
        writeEditorFontSize(next)
      },

      applyUiFont: font => {
        set({ uiFont: font })
        writeFontVariable('--font-sans', font)
      },

      applyMotion: on => {
        set({ motion: on })
        writeMotion(on)
      },
    }),
    {
      name: 'wuqiao-theme',
      partialize: state =>
        Object.fromEntries(PERSIST_KEYS.map(key => [key, state[key]])) as Partial<ThemeState>,
    }
  )
)

/* ── 旧缩放档位的一次性迁移 ────────────────────────────────────
 * 旧版 'wuqiao-zoom-level'（-3~3 档位）折算成比例，读完即删。
 * 换算关系是 Electron 的 factor = 1.2^level。
 * localStorage 只在这一个辅助函数里读写，收敛成一处。
 */

const LEGACY_ZOOM_KEY = 'wuqiao-zoom-level'

function readLegacyZoomLevel(): number | null {
  try {
    const raw = localStorage.getItem(LEGACY_ZOOM_KEY)
    if (raw === null) return null
    localStorage.removeItem(LEGACY_ZOOM_KEY)
    const level = Number.parseFloat(raw)
    if (!Number.isFinite(level) || level === 0) return null
    return level
  } catch {
    // 隐私模式下 localStorage 会抛，忽略
    return null
  }
}

export function migrateLegacyZoomLevel(): void {
  const level = readLegacyZoomLevel()
  if (level === null) return
  useThemeStore.getState().resizeZoom(clampZoom(1.2 ** level))
}
