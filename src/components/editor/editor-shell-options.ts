/**
 * 编辑器的「自带界面件」开关表。
 *
 * 从 CodeMirrorEditor 抽出来单独放，只为一件事：它得能被单测直接 import，
 * 而不把 React / CodeMirror 组件树一起拽进 node 环境。
 *
 * 每项记两栏：`enabled` 是喂给 basicSetup 的取值，`why` 写清这个状态是**有意选的**——
 * 后来者看到一屏 false 才分得清哪些是主动关掉的、哪些是漏配。
 */
export const EDITOR_SHELL_OPTIONS = {
  lineNumbers: { enabled: false, why: '连续正文不挂代码式行号大纲' },
  foldGutter: { enabled: false, why: '折叠槽只服务代码层级，正文没有可折叠的块' },
  dropCursor: { enabled: false, why: '文件归属走页签体系，文内不拖入片段' },
  allowMultipleSelections: {
    enabled: true,
    why: '查找面板的「全部选中」要一次圈住所有命中——多选区关掉时那条命令只落到第一处（实测）。' +
      '矩形选择/十字准星已单独关掉，不会顺带激活多光标。',
  },
  indentOnInput: { enabled: false, why: 'Tab 已绑定中文首行缩进（tabIndentBinding），默认缩进会抢走这个键' },
  highlightActiveLine: { enabled: false, why: '长文里整行变色是一直钉在身上的刺眼焦点' },
  highlightActiveLineGutter: { enabled: false, why: '行号槽已经关掉，活动槽位高亮没有落点' },
  searchKeymap: { enabled: true, why: '查找替换键位保留，面板开合由 toggleSearch 包了一层焦点处理' },
  /* 这两个跟着 allowMultipleSelections 一起开关：多选区一开，basicSetup 默认装的
     Alt+拖拽矩形选择 / Alt 十字准星会跟着活过来，而正文写作不需要那套。
     只要「多选区」本身——查找面板的「全部选中」靠它才把每处命中都进选区。 */
  rectangularSelection: { enabled: false, why: '正文不按列选：Alt+拖拽会变成矩形选区，跟写作无关' },
  crosshairCursor: { enabled: false, why: '同上，Alt 按下时不该改变指针语义' },
} as const

export type ShellOptionKey = keyof typeof EDITOR_SHELL_OPTIONS
