/**
 * 渲染进程 ⇄ 主进程 的唯一契约。
 *
 * 组织方式：**一张表同时承担"类型"和"运行时清单"两种角色**。
 * 旧写法里，通道名在类型声明里写一遍、在运行时白名单里再抄一遍、在 preload 里还有第三份，
 * 三份靠人和一个正则脚本对齐——只要有一次没人跑脚本，就出现"界面上点了没反应"。
 * 现在的做法是：下面三张 `*_CONTRACT` 表是唯一一份数据，
 *   · 类型层用 `typeof 表` 推出每条通道的参数/返回值（`InvokeMap` / `PushMap` / `CastMap`）；
 *   · 运行时层用 `Object.keys(表)` 得到白名单（`INVOKE_CHANNELS` / `PUSH_CHANNELS` / `CAST_CHANNELS`）。
 * 于是"声明了但没进白名单""白名单里有但没类型"这两种漂移在结构上就不可能发生，
 * 不需要任何一方去追另一方。`scripts/check-ipc-channels.cjs` 只剩下它真正该管的事：
 * 清单里的每条通道，主进程有没有真的挂上处理器。
 *
 * 三条书写规矩：
 *   ① 表的键写成 `'域:动作'` 全小写、一行一条。门禁脚本按这个形状枚举，写成别的形状它数不到。
 *   ② 键在文件里只能出现一次。三张表都是对象字面量，重复键会被 TS 直接判错（不用等运行时）。
 *   ③ 值一律是 `call<…>()` / `push<…>()` 造出来的 `null`——表只用来表述契约，
 *      任何代码都不许读它的值，它没有值。
 *
 * 域的划分跟"主进程里谁负责处理"走，不跟"渲染层哪个页面在用"走：
 * 一个域一个处理者是稳定的，一个页面用几个域是会变的。
 */

import type { ProviderId } from './provider-presets'
import type { NumberField, ProjectCoreData, TextField } from './project-core'
import type { LlmCallRecord } from './llm-calls'

// ══════════════════════════════════════════════════════════════════════
// 一、表元素
// ══════════════════════════════════════════════════════════════════════

/** 请求-应答通道：调用方给一串实参，主进程给一个返回值。 */
export type Call<Args extends unknown[], Result> = { args: Args; return: Result }

/** 推送通道：主进程主动广播，载荷只有一个值（要传多个字段就自己包成对象）。 */
export type Push<Payload> = { payload: Payload }

const call = <Args extends unknown[], Result>(): Call<Args, Result> => null as unknown as Call<Args, Result>
const push = <Payload>(): Push<Payload> => null as unknown as Push<Payload>

// ══════════════════════════════════════════════════════════════════════
// 二、payload / 结果类型
// ══════════════════════════════════════════════════════════════════════

/** 成败二元结果；失败时 `error` 是可以直接念给用户的一句话。 */
export interface OkResult {
  success: boolean
  error?: string
}

export interface DiagResult {
  ok: boolean
  error?: string
}

/**
 * 代理连接参数（不含开关）。
 * 字段名与 config.json 里的一致，老配置文件原样能读；换命名要连带迁移，不值当。
 */
export interface ProxyLink {
  type: 'http' | 'socks5'
  host: string
  port: number
}

/** 代理设置 = 开关 + 连接参数；关掉时保留端点，用户下次开不用重填 */
export interface ProxySettings extends ProxyLink {
  enabled: boolean
}

/**
 * config.json 的内容。
 *
 * 这里刻意**不**收主题、界面字体、编辑区字号、自动保存间隔：
 * 它们各有唯一的持有者（主题在 theme-store，字号在编辑区组件，落盘节奏在自动保存钩子），
 * 在 config 里再放一份只会制造第二种说法——排查时会先查错地方。
 */
export interface GlobalConfig {
  defaultModelId: string | null
  /** 自定义书库根目录；留空 = 用平台默认位置 */
  booksRoot?: string | null
  /** 更新清单地址（可选）。清单形状见 updater；没接服务器时留空是正常状态，不是错误。 */
  updateUrl?: string | null
  proxy?: ProxySettings
  /**
   * 章节回收站保留天数：> 0 = 超过这么多天的自动清掉，0 = 永不自动清。
   * 只影响自动清理；用户点「清空」永远是真清。
   */
  chapterTrashRetentionDays?: number
}

export interface BookInfo {
  name: string
  path: string
  /** 这本书设过封面。图另行取，避免书架列表被图片撑重 */
  cover?: boolean
}

/** 书架一行需要的全部计数。一次算完，免得列表里三处数字来自三个时刻。 */
export interface BookStats {
  path: string
  chapters: number
  words: number
  todayWords: number
  /** 真正写过字的本地日期 `Y-M-D`；连续写作天数只认它 */
  writeDays: string[]
  /** 卷纲里规划到的最大章号；没写区间时为 null */
  planned: number | null
  updatedAt: string
  /** 有章节读失败：words 是偏小的部分和，书架不能当确定字数显示 */
  wordsIncomplete?: boolean
}

export interface RecentProjectEntry {
  name: string
  path: string
  updatedAt: string
}

/** 新建一本书需要的全部输入：书名、书库根，以及最初两项配置 */
export interface ProjectCreateConfig {
  name: string
  path: string
  genre: string
  targetAudience: string
}

/** 书源库（下载好的参考书 / 榜单）。目录位置由主进程决定，渲染层不需要知道。 */
export interface SourceFile {
  name: string
  path: string
  size: number
  chars: number
  mtime: number
}

/** 设置 → 技能 的一行 */
export interface SkillEntry {
  /** 目录名。开关与删除都用它，不是 frontmatter 里的展示名 */
  id: string
  name: string
  description: string
  enabled: boolean
}

/** 写模型配置的结果。`revision` 必须被调用方记住并回传，否则连续第二笔会被自己判成冲突。 */
export interface ModelSaveResult {
  success: boolean
  revision?: string
  /** 磁盘版本与 expectedRevision 不符，这次没有写 */
  conflict?: boolean
  error?: string
}

/** 端点目录里的一条候选模型（尚未落进本地配置时用） */
export interface CatalogModel {
  id: string
  name: string
  reasoning?: ModelProfile['reasoning']
  contextWindow?: number
  maxTokens?: number
  /** 只填上游明确声明过的类型；拿不到就不填 */
  input?: Array<'text' | 'image'>
}

export interface FetchModelsResult {
  success: boolean
  models: CatalogModel[]
  error?: string
  /** 端点回了 200 但没有目录能力。与"根本没问到"是两件事，处置不同 */
  emptyCatalog?: boolean
}

export interface ImportedChapterPayload {
  ordinal: number
  title: string
  body: string
  chars: number
}

/** 一章一行。`volume` 是 volumes 的下标，null = 落在卷区间之外。 */
export interface ChapterRow {
  n: number
  file: string
  /** 磁盘上的绝对路径（正斜杠）。旧书的章可能就躺在书根，不能按目录硬拼 */
  path: string
  /** 作家起的章名；没起就是空串 */
  title: string
  /** 去空白后的字符数，与 books:stats 同一口径 */
  words: number
  mtimeMs: number
  volume: number | null
  lint: { pass: boolean; date: string; warnings: number } | null
  /** 读文件失败的原因；缺省 = 读成功（或本来就是空章）。界面据此显示「统计失败」，不显示 0 字 */
  readError?: string
}

export interface VolumeRow {
  index: number
  /** 「第一卷」 */
  title: string
  /** 《》里的名字；没写就是空串 */
  name: string
  from: number | null
  to: number | null
  chapters: number
  words: number
  /** 这一卷范围内有章节读失败：合计不完整，界面显示「—」而不是偏小的确定值 */
  wordsIncomplete?: boolean
}

/**
 * 章节清单：字数、卷归属、体检结果在同一次返回里给齐。
 * 分三次取会出现"树里的字数与卷归属对不上"——三个数字来自三个时刻。
 */
export interface ChaptersListResult {
  ok: boolean
  error?: string
  chapters: ChapterRow[]
  volumes: VolumeRow[]
  totalWords: number
  todayWords: number
  /** 全书范围内有章节读失败：totalWords 是部分和，状态栏/统计页不能当确定值 */
  wordsIncomplete?: boolean
}

export interface TrashItem {
  name: string
  bookName: string
  deletedAt: string
  path: string
  chapters: number
  /** null = 有章节读失败或文件已不在；界面显示「—」，不要回退成 0 字 */
  words: number | null
}

/** 章节回收站里的一项。trashName 是带时间戳的真实文件名，恢复/删除按它定位 */
export interface ChapterTrashItem {
  trashName: string
  originalFile: string
  title: string
  deletedAt: string
  size: number
  chapterNumber: number | null
}

/**
 * 一本书「是谁」：标识、落盘位置、两个时间戳。
 * 最近项目列表、窗口标题、锁文件都只需要这一层，不该顺手把设定也带过去。
 */
export interface BookIdentity {
  id: string
  name: string
  path: string
  createdAt: string
  updatedAt: string
}

/**
 * 一本书「写到哪了」：创作设定与角色状态。
 * 设定和身份的生命周期不一样——改设定不该动时间戳，搬目录不该动设定。
 */
export interface BookWritingState {
  novelConfig: NovelConfig
  characterStates: string
}

/**
 * 打开一本书时拿到的完整快照 = 身份 + 写作状态。
 * 两层合成同一个扁平对象：数据库列与落盘 JSON 保持原样，
 * 渲染层按需要取哪一层，读起来不用在一个大接口里翻找。
 */
export type ProjectData = BookIdentity & BookWritingState

/**
 * 创作设定。
 *
 * 字段集直接取自 `project-core` 的列名表——那边既是 SQL 的列名真相源，
 * 也是这组设定的真相源。这里不再抄第二遍，省掉"新增一个设定字段、两边漏改一处"的事故。
 * 身份列（书名、角色状态）在 `BookIdentity` / `BookWritingState` 上有各自的位置，
 * 不重复出现在设定里。
 *
 * 全部可选：设定是渐进填写的，没填的字段在落盘时按空串处理。
 */
export type NovelConfig = Omit<
  Partial<Record<TextField, string>> & Partial<Record<NumberField, number>>,
  'projectName' | 'characterStates'
>

/**
 * 列目录时每个节点的共同部分：名字、路径、时间戳。
 * 时间戳只有按日期聚合的统计才用得上，单独拆出来，树节点的形状就只剩"类型 + 子节点"。
 */
export interface FsEntryMeta {
  name: string
  path: string
  /** 毫秒时间戳。写作统计按日期聚合时要用 */
  mtimeMs?: number
}

/** 目录树节点：一次列目录给出整棵树，渲染层不用再逐层请求 */
export interface FileNode extends FsEntryMeta {
  isDir: boolean
  children?: FileNode[]
}

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** 采样与流式控制：决定"生成多少、怎么吐" */
export interface LlmSampling {
  temperature?: number
  maxTokens?: number
  stream?: boolean
}

/** 输出形态：结构化还是散文、要不要开思考 */
export interface LlmOutputShape {
  responseFormat?: { type: 'json_object' | 'text' }
  thinking?: boolean
}

/** 一次生成请求：模型、消息，加上两组可调旋钮 */
export interface LLMRequest extends LlmSampling, LlmOutputShape {
  modelId: string
  messages: ChatMessagePayload[]
}

/** 上游用量计数：输入 / 输出 / 合计。各家字段名不同，统一收敛到这三个 */
export interface TokenCounts {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** 契约名。统计与展示都引用同一形状，别名即可，不再抄第二份 */
export type TokenUsage = TokenCounts

/** 生成成功：正文必有，用量可能缺（部分上游不回 usage）。 */
export interface LLMAnswer {
  success: true
  content: string
  usage?: TokenUsage
}

/** 生成失败：原因必有，正文固定空串，调用方只判 `success` 就能分流出两条路。 */
export interface LLMFault {
  success: false
  content: ''
  error: string
}

/**
 * 一次直连生成的返回。
 *
 * 用判别联合（而不是 `success: boolean` + 两个可选字段）的原因是：
 * 后者允许"成功但没正文""失败但没说原因"这两组状态成立，调用方只能靠肉眼兜。
 * 联合之后这两种状态在编译期就不存在。
 */
export type LLMResponse = LLMAnswer | LLMFault

/**
 * 一条已安装的模型。
 *
 * baseUrl / apiKey 的事实源是 ProviderConfig（通过 providerId 指向）；
 * 模型上仍保留一份，是给运行时和旧数据兜底，保存提供商时会同步刷新。
 */
/** 凭证与端点：换 key、换中转地址，不该牵动模型这一侧的任何参数 */
export interface ProviderCredentials {
  apiKey: string
  baseUrl: string
}

/** 模型自带的生成默认值：新会话从这里起步，会话里再覆盖 */
export interface ModelDefaults {
  temperature: number
  /** undefined = 用提供商默认值 */
  maxTokens?: number
}

export interface ModelProfile extends ProviderCredentials, ModelDefaults {
  id: string
  name: string
  /** 用户自己起的提供商名字；只有 provider === 'custom' 时有意义 */
  providerLabel?: string
  provider: ProviderId
  protocol: 'openai' | 'gemini' | 'local'
  modelName: string
  purposes: Array<'generation' | 'refinement' | 'summary'>
  /**
   * 上游声明的思考能力（拉模型目录时一并存下）。
   * 有它就按模型算该露出哪几档；没有就退回协议默认推断。
   */
  reasoning?: {
    /** true = 思考关不掉。这时不能给「不思考」档，传了会被上游 400 拒 */
    mandatory?: boolean
    /** 支持的档位，如 ['max','xhigh','high','medium','low'] */
    supported_efforts?: string[]
    /** 不指定时模型自己用哪档 */
    default_effort?: string
  }
  /**
   * 上下文窗口（token）。状态栏的占用圆环拿它当分母。
   * 没有这个字段就整个不显示——不猜、不按协议默认编一个。
   */
  contextWindow?: number
  /**
   * 用户声明的可接受输入类型（覆盖端点目录里的声明）。
   * 至少保留一种；全不勾时退回「文本」。
   */
  input?: Array<'text' | 'image'>
  /** 所属提供商实体的 id；旧数据没有时按 provider + baseUrl 自动迁移 */
  providerId?: string
  /**
   * 这条记录的来源：catalog = 从端点目录勾选添加，user = 手填 ID。
   * 省略 = 老数据，来源未知，界面不显示来源标记。
   * 它只用于展示，**不参与"能不能删"的判断**——配置是平铺的一层，没有可恢复的基线。
   */
  origin?: 'catalog' | 'user'
}

/**
 * 提供商（端点 + 凭证 + 名字）。
 *
 * 提供商是独立落盘实体，模型通过 `providerId` 指向它：模型删空后配置仍在，
 * 后面加模型直接复用同一把密钥和端点。
 */
export interface ProviderConfig extends ProviderCredentials {
  id: string
  provider: ProviderId
  protocol: ModelProfile['protocol']
  /** 自定义服务商的名字；内置服务商留空 */
  providerLabel?: string
  /** 这个提供商出现在哪些配置分节；删空模型后仍保留，避免空卡跑到别的分节 */
  purposes: ModelProfile['purposes']
}

/** models.json 的新格式；读到旧版平铺数组时会自动迁移 */
export interface ModelConfigFile {
  version: 1
  providers: ProviderConfig[]
  models: ModelProfile[]
}

// ══════════════════════════════════════════════════════════════════════
// 三、请求-应答表
// ══════════════════════════════════════════════════════════════════════

export const INVOKE_CONTRACT = {
  // ── 窗口生命周期 ─────────────────────────────────────────────
  /** 关窗握手：渲染层把未落盘的正文与会话写完再回执，主进程收到才真正销毁窗口 */
  'window:close-ready': call<[], boolean>(),

  // ── 配置 ────────────────────────────────────────────────────
  'config:get': call<[], GlobalConfig>(),
  'config:set': call<[patch: Partial<GlobalConfig>], OkResult>(),
  'config:get-wuqiao-home': call<[], string>(),
  /**
   * 检查更新：拉 config.json 里的 updateUrl 清单。
   * 放在主进程而不是渲染层 fetch：生产 CSP 的 connect-src 只留 'self' 与本地回环，
   *   不给任意 https 开口子（清单地址是用户可配的，等于给渲染层一个任意出网通道）。
   */
  'app:check-update': call<
    [],
    { ok: boolean; current: string; latest?: string; notes?: string; url?: string; error?: string }
  >(),

  // ── 书架（书 = 一个目录） ────────────────────────────────────
  'books:list': call<[], BookInfo[]>(),
  'books:import': call<[externalPath: string], { success: boolean; path?: string; error?: string }>(),
  'books:stats': call<[bookPaths: string[]], BookStats[]>(),
  /** trashedTo：移进 `.wuqiao-trash/<时间戳>-<书名>` 的位置。删书不真删，只挪 */
  'books:delete': call<[bookPath: string], { success: boolean; error?: string; trashedTo?: string }>(),
  /** 改书名 = 改目录名。正开着的那本不给改：Windows 下 db 句柄还在，rename 会 EBUSY */
  'books:rename': call<[bookPath: string, name: string], { success: boolean; path?: string; error?: string }>(),
  'books:set-cover': call<[bookPath: string], { success: boolean; canceled?: boolean; error?: string }>(),
  'books:clear-cover': call<[bookPath: string], OkResult>(),
  'books:covers': call<[bookPaths: string[]], Record<string, string>>(),
  'books:choose-root': call<[], { canceled: boolean; path?: string }>(),
  'file:delete': call<[projectPath: string, fileName: string], OkResult>(),
  'project:watch-start': call<[projectPath: string], boolean>(),
  'project:watch-stop': call<[projectPath: string], boolean>(),
  /** 用资源管理器打开书目录本身。路径必须是存在的、且在书库内——openPath 能启动任意程序 */
  'project:reveal': call<[projectPath: string], OkResult>(),
  /** 只写渲染层诊断日志；file 是逻辑名，主进程自己决定落在哪个文件 */
  'diag:log': call<[file: string, line: string], { ok: boolean }>(),
  'project:set-current-book': call<[projectPath: string], { ok: boolean; error?: string }>(),
  'project:create': call<
    [config: ProjectCreateConfig],
    { success: boolean; projectId: string; projectPath?: string; error?: string }
  >(),
  'project:open': call<[projectPath: string], { success: boolean; project: ProjectData | null; error?: string }>(),
  'project:save': call<[projectId: string, data: Partial<ProjectData>], OkResult>(),
  'project:recent-list': call<[], RecentProjectEntry[]>(),
  'project:recent-remove': call<[projectPath: string], RecentProjectEntry[]>(),
  'wuqiao:get-books-dir': call<[], string>(),
  'wuqiao:suggest-names': call<[kind: 'book' | 'person'], string[]>(),
  'dialog:select-folder': call<[], string | null>(),

  // ── 稿件：章节 / 卷 / 回收站 ─────────────────────────────────
  'chapters:list': call<[projectPath: string], ChaptersListResult>(),
  /** 从「现有最大章号 + 1」开始建空章。已存在的章号跳过，不覆盖 */
  'chapter:create': call<
    [projectPath: string, count?: number],
    { success: boolean; chapter?: number; file?: string; created?: number[]; path?: string; error?: string }
  >(),
  /** 删章：文件、章名、体检、账本（摘要/时间线/世界观）一起删。章号是身份，不留孤儿元数据 */
  'chapter:delete': call<
    [projectPath: string, n: number],
    {
      success: boolean
      /** 删掉的文件名（同一章的变体可能多个）—— 主进程一直返回数组，这里以前写成 string */
      deleted?: string[]
      /** 移进本书回收站的相对位置（`.wuqiao-trash/chapters/…`）；删错了还能捞回来 */
      trashed?: string[]
      /** 销掉的账目条数：时间线行 + 摘要节，world 是世界观的节数（0/1） */
      ledger?: { entries: number; world: number }
      /** 删除成功但账没销干净时的说明（渲染进程要显示，别当成功静默掉） */
      warning?: string
      error?: string
    }
  >(),
  /** 改章名只动元数据，不碰文件与正文；传空串 = 清除 */
  'chapter:rename': call<[projectPath: string, n: number, title: string], { success: boolean; title?: string; error?: string }>(),
  /** 章节回收站：列出被删的章。retentionDays 一并带回，界面不必再查一次配置 */
  'chapter:trash-list': call<
    [projectPath: string],
    { ok: boolean; items: ChapterTrashItem[]; retentionDays: number; error?: string }
  >(),
  /** 恢复一章：原章号空闲就按原名回去；已被占用则排到末尾新开一章 */
  'chapter:trash-restore': call<
    [projectPath: string, trashName: string],
    { success: boolean; restoredAs?: string; renamed?: boolean; renumbered?: boolean; title?: string; error?: string }
  >(),
  /** 从回收站永久删除一项（不可恢复，界面必须二次确认） */
  'chapter:trash-delete': call<[projectPath: string, trashName: string], OkResult>(),
  /** 清空回收站；retentionDays > 0 时只清早于 N 天前的，0 = 全清 */
  'chapter:trash-empty': call<
    [projectPath: string, retentionDays?: number],
    { success: boolean; removed?: number; kept?: number; error?: string }
  >(),
  /** 新建卷 = 往卷纲追加一个 `## 第二卷《名字》（第31-60章）` 标题，区间必须写全 */
  'volume:create': call<
    [projectPath: string, input: { name?: string; from?: number; to?: number }],
    { success: boolean; heading?: string; index?: number; from?: number; to?: number; path?: string; error?: string }
  >(),
  /** 改卷只重写标题行。from/to 传 null = 这一卷还没规划区间 */
  'volume:update': call<
    [projectPath: string, index: number, input: { name?: string; from?: number | null; to?: number | null }],
    { success: boolean; heading?: string; error?: string }
  >(),
  /** 删卷：标题行连同这一卷下面的正文块一起删；章节文件不动，落到「未分卷」 */
  'volume:delete': call<[projectPath: string, index: number], { success: boolean; removed?: string; removedChars?: number; error?: string }>(),
  'trash:list': call<[], { ok: boolean; items: TrashItem[] }>(),
  'trash:restore': call<[trashName: string], { success: boolean; path?: string; error?: string }>(),
  'trash:purge': call<[trashName: string], OkResult>(),

  // ── 素材：参考书 / 榜单 / 语感样本 ───────────────────────────
  /** 素材面板导入参考书：弹框与拷贝都留在主进程——渲染层读不了桌面文件 */
  'materials:import-books': call<[], { success: boolean; canceled?: boolean; copied?: string[]; failed?: string[]; error?: string }>(),
  /** 导入语感样本，同上：读文件、拷文件只能主进程做 */
  'samples:import': call<[bookPath: string], { success: boolean; canceled?: boolean; copied?: string[]; failed?: string[]; error?: string }>(),
  'source:list': call<[kind: 'book' | 'rank'], { dir: string; files: SourceFile[]; error?: string }>(),
  'source:import': call<[kind: 'book' | 'rank', paths: string[]], { added: number; skipped: number; dir: string; error?: string }>(),
  'source:reveal': call<[kind: 'book' | 'rank'], { success: boolean; dir: string; error?: string }>(),

  // ── 文件系统 ────────────────────────────────────────────────
  'fs:read-file': call<[filePath: string], { success: boolean; content: string; error?: string }>(),
  'fs:read-file-base64': call<[filePath: string], { success: boolean; content: string; error?: string }>(),
  /** 文本写盘，按 UTF-8 */
  'fs:write-file': call<[filePath: string, content: string], OkResult>(),
  /**
   * 二进制写盘，内容用 base64 搬运。
   * 不能拿 `fs:write-file` 凑合：那条按 UTF-8 落盘，
   * 一个 0x80 以上的字节经字符串中转会被编成 2~3 字节，写出来的 ZIP 直接解不开。
   */
  'fs:write-file-binary': call<[filePath: string, base64: string], { success: boolean; error?: string; bytes?: number }>(),
  'fs:list-dir': call<[dirPath: string], FileNode[]>(),
  'fs:mkdir': call<[dirPath: string], OkResult>(),
  'fs:check-exists': call<[filePath: string], boolean>(),
  /** 把提示词源码写回仓库内路径（设置页的「改真源」用），相对路径由调用方给 */
  'prompt:write-repo': call<[rel: string, content: string], { success: boolean; path?: string; error?: string }>(),
  /**
   * 读仓库里那份提示词真源（设置页「恢复默认」用）。
   * 渲染层读不了仓库路径（不在写盘白名单里），所以由主进程读；
   * 打包后没有仓库，退回安装目录里的出厂模板。
   */
  'prompt:read-repo': call<[rel: string], { success: boolean; content: string; error?: string }>(),

  // ── 技能 ────────────────────────────────────────────────────
  /**
   * 删技能目录。不复用 `file:delete`：那条的校验域是"某个项目内的文件"，
   * 技能在全局配置目录下、而且是目录，语义与校验域都不同。
   */
  'skill:delete': call<[name: string], OkResult>(),
  /**
   * 技能开关的语义是「这个技能进不进可用清单」：不搬目录、不改 SKILL.md。
   * 停用的不进系统提示，`skill_read` 也读不到——否则开关只是界面上好看。
   * 状态落 `skills-state.json`，可逆、可备份。生效时机是下一轮对话（系统提示每轮重算）。
   */
  'skills:list': call<[], SkillEntry[]>(),
  'skills:set-enabled': call<[id: string, enabled: boolean], OkResult>(),
  /** 全部启用（「恢复默认」） */
  'skills:reset': call<[], OkResult>(),

  // ── 模型与生成 ──────────────────────────────────────────────
  'llm:generate': call<[request: LLMRequest], LLMResponse>(),
  'llm:generate-stream': call<[requestId: string, request: LLMRequest], { requestId: string; started: boolean }>(),
  'llm:cancel': call<[requestId: string], { success: boolean }>(),
  'llm:list-models': call<[], ModelProfile[]>(),
  /** 提供商实体：即使模型删空也仍在列表里，URL/密钥不丢 */
  'llm:list-providers': call<[], ProviderConfig[]>(),
  /** 打开 models.json。不收参数：路径由主进程算，渲染侧没法指定要打开什么 */
  'llm:open-models-config': call<[], OkResult>(),
  /** 读当前版本号，作为后续每次写入的基线 */
  'llm:models-revision': call<[], string>(),
  'llm:save-model': call<[model: ModelProfile, expectedRevision?: string], ModelSaveResult>(),
  'llm:save-provider': call<[provider: ProviderConfig, expectedRevision?: string], ModelSaveResult>(),
  'llm:delete-model': call<[modelId: string, expectedRevision?: string], ModelSaveResult>(),
  'llm:delete-provider': call<[providerId: string, expectedRevision?: string], ModelSaveResult>(),
  'llm:set-default-model': call<[modelId: string | null], OkResult>(),
  'llm:get-default-model': call<[], string | null>(),
  'llm:fetch-models': call<[model: { baseUrl: string; apiKey: string; protocol?: ModelProfile['protocol'] }], FetchModelsResult>(),
  'llm:test-connection': call<[model: ModelProfile], OkResult>(),

  // ── 数据库（只剩 project_core 与 llm_calls；设定/章节/伏笔都在书目录文件里） ──
  'db:close': call<[], { success: boolean }>(),
  'db:project-core-get': call<[], ProjectCoreData | null>(),
  'db:project-core-update': call<[data: Partial<ProjectCoreData>], OkResult>(),
  'db:log-llm-call': call<[call: LlmCallRecord], { success: boolean }>(),
  /** 不传 conversationId = 清空全部（「清空所有对话」用） */
  'db:delete-llm-calls': call<[conversationId?: string], { success: boolean }>(),

  // ── 知识库（纯全文，无向量） ─────────────────────────────────
  'kb:search': call<[query: string, topK?: number], Array<{ text: string; score: number; fileName: string }>>(),
  'kb:stats': call<[], { documentCount: number; totalChunks: number }>(),
  'kb:clean-orphans': call<[], { removed: number; error?: string }>(),
  /** 通用选文件框；返回用户选中的绝对路径列表，取消给空数组 */
  'dialog:open-file': call<[options?: { filters?: Array<{ name: string; extensions: string[] }> }], string[]>(),

  // ── 导入 ────────────────────────────────────────────────────
  'dialog:select-novel-files': call<[], string[] | null>(),
  'import:split-chapters': call<
    [filePaths: string[], options?: { separator?: string }],
    { success: boolean; chapters: ImportedChapterPayload[]; totalWords: number; error?: string }
  >(),
  /** 整批落盘（查重、写临时文件、rename、失败回滚）。渲染层不再逐章 fs:write-file */
  'import:write-novel': call<
    [projectPath: string, chapters: Array<{ ordinal: number; title?: string; body: string }>],
    { success: boolean; written: number; error?: string }
  >(),

  // ── 锁屏 ────────────────────────────────────────────────────
  'lock:set-password': call<[password: string], OkResult>(),
  'lock:change-password': call<[oldPassword: string, newPassword: string], OkResult>(),
  'lock:verify-password': call<[password: string], OkResult>(),
  'lock:has-password': call<[], boolean>(),
  'lock:clear-password': call<[password: string], OkResult>(),
  'lock:get-auto-lock-minutes': call<[], number>(),
  'lock:set-auto-lock-minutes': call<[minutes: number], OkResult>(),

  // ── 导出 ────────────────────────────────────────────────────
  /**
   * 会话导出走**窄通道**：主进程自己弹保存框、自己写盘。
   * 不能拼 `dialog:select-folder` + `fs:write-file-binary` —— 那两条的语义是"程序决定路径"，
   * 写盘白名单只放行应用目录、项目目录和临时目录，用户选到桌面会吃 Access denied。
   * 用户在保存框里点确定，这个动作本身就是授权。
   * 取消不是失败：`{ ok:false, canceled:true }`，调用方不该弹错误。
   */
  'session:export-zip': call<[options: { defaultFileName: string; base64: string }], { ok: true; path: string } | { ok: false; canceled?: boolean; error?: string }>(),
  'export:epub-save': call<
    [
      options: {
        outputPath: string
        title: string
        genre: string
        subGenre: string
        author?: string
        chapters: Array<{ number: number; title: string; content: string }>
        characterList: string
        /** 书封面 JPEG 的 base64（不含 data: 前缀）；有就打包成封面页 */
        coverBase64?: string
      },
    ],
    { success: boolean; path?: string; error?: string }
  >(),

  // ── 终端（底部「命令」面板的 PTY） ───────────────────────────
  'terminal:create': call<
    [opts?: { cwd?: string; cols?: number; rows?: number }],
    { success: boolean; id?: string; shell?: string; cwd?: string; error?: string }
  >(),
  'terminal:write': call<[id: string, data: string], OkResult>(),
  'terminal:resize': call<[id: string, cols: number, rows: number], { success: boolean }>(),
  'terminal:dispose': call<[id: string], { success: boolean }>(),

  // ── 引擎生命周期（进程内原生引擎的兼容 HTTP 服务） ─────────────
  'wuqiao:start': call<[projectPath: string], { ok: boolean; port?: number }>(),
  'wuqiao:stop': call<[], { ok: boolean }>(),
  'wuqiao:get-port': call<[], number>(),
  /** 本地 HTTP 的鉴权 token。渲染层每个请求都要带 x-agent-token */
  'wuqiao:get-token': call<[], string>(),
} as const

// ══════════════════════════════════════════════════════════════════════
// 四、推送表（主进程 → 渲染进程）
// ══════════════════════════════════════════════════════════════════════

export const PUSH_CONTRACT = {
  'llm:stream-chunk': push<{ requestId: string; chunk: string }>(),
  'llm:stream-done': push<{ requestId: string; fullText: string; usage?: TokenUsage }>(),
  'llm:stream-error': push<{ requestId: string; error: string }>(),
  /**
   * 项目文件被外部改动（编辑器之外的人/工具写的）。
   * 消费方读 `path`；不带项目路径的那种版本不存在，别为它留分支。
   */
  'fs:project-changed': push<{ path: string; projectPath: string }>(),
  /**
   * models.json 被改动（自己写的也算）。渲染侧收到就重载模型列表——
   * 重载不写盘，所以不会成环。
   */
  'llm:models-changed': push<{ revision: string; self?: boolean }>(),
  /** PTY 原始输出，含 ANSI 转义，由 xterm 自己解析 */
  'terminal:data': push<{ id: string; data: string }>(),
  'terminal:exit': push<{ id: string; exitCode: number }>(),
  /** 主进程即将关窗：渲染层把未保存的正文与会话落盘后回 `window:close-ready` */
  'app:before-close': push<Record<string, never>>(),
} as const

// ══════════════════════════════════════════════════════════════════════
// 五、单向发送表（渲染进程 → 主进程，不等回复）
// ══════════════════════════════════════════════════════════════════════

export const CAST_CONTRACT = {
  'window:minimize': call<[], void>(),
  'window:maximize': call<[], void>(),
  'window:close': call<[], void>(),
} as const

// ══════════════════════════════════════════════════════════════════════
// 六、派生：类型与运行时清单
// ══════════════════════════════════════════════════════════════════════

export type InvokeMap = typeof INVOKE_CONTRACT
export type PushMap = typeof PUSH_CONTRACT
export type CastMap = typeof CAST_CONTRACT

export type InvokeChannel = keyof InvokeMap
export type PushChannel = keyof PushMap
export type CastChannel = keyof CastMap

/** 一条 invoke 通道的实参元组 */
export type InvokeArgs<C extends InvokeChannel> = InvokeMap[C]['args']
/** 一条 invoke 通道的返回值 */
export type InvokeReturn<C extends InvokeChannel> = InvokeMap[C]['return']
/** 一条推送通道的载荷 */
export type PushPayload<C extends PushChannel> = PushMap[C]['payload']
/** 一条单向发送通道的实参元组 */
export type CastArgs<C extends CastChannel> = CastMap[C]['args']

/** preload 白名单的来源。键的顺序 = 声明顺序，不需要另外维护一份。 */
export const INVOKE_CHANNELS: InvokeChannel[] = Object.keys(INVOKE_CONTRACT) as InvokeChannel[]
export const PUSH_CHANNELS: PushChannel[] = Object.keys(PUSH_CONTRACT) as PushChannel[]
export const CAST_CHANNELS: CastChannel[] = Object.keys(CAST_CONTRACT) as CastChannel[]
