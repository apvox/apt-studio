/**
 * wuqiao-manager — 助手引擎的启动/停止与配置同步（Electron main）
 *
 * 名字是历史遗留：这里早期真的 spawn 过 `wuqiao serve`，
 * 现在跑的是进程内的原生引擎（electron/engine/*，pi-agent-core + pi-ai）。
 *
 * 职责：
 * - 打开项目时启动原生引擎（起不来直接抛，不换引擎顶）
 * - 关闭项目/退出时停掉
 * - 配置（AGENTS.md / wuqiao.json / models.json）同步与漂移体检
 *
 * 架构：renderer 通过 HTTP 直接调引擎的本地 server（OpenAPI-ish + SSE），
 *       main 只负责生命周期。
 */
import { app } from 'electron'
import { existsSync, mkdirSync, cpSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync, readdirSync } from 'fs' // readdirSync: bootstrap 文件级同步用
import * as crypto from 'crypto'
import path from 'path'
import { wuqiaoProviderNames, isOpenRouterModel, normalizeBaseUrl, normalizeGeminiBaseUrl } from '../src/shared/model-utils'
import { factoryTemplateDir } from './paths'
import { startNativeEngine, stopNativeEngine, getNativeEnginePort } from './engine/manager'
import { resolveModelCapabilities } from './model-capabilities'

export { factoryTemplateDir }


let currentProjectPath: string | null = null
/** 引擎是否已经在跑（原生引擎在主进程内，没有子进程句柄）。 */
let nativeActive = false

// 双副本漂移体检（治根——不只是修这一次，是让它下次自己喊出来）
// 背景：bootstrapWuQiaoConfig 按「目录存在就整体跳过」保护老用户改动（:35-38），
//   所以出厂模板 resources-extra/config/wuqiao 对已装用户**永远不会**送达。
//   后果：写作规则长期漂移，修复静默消失，引擎毫不知情。
// 本函数：每次启动对「运行时份 / 出厂份」做一次 MD5 比对，有差异就打印醒目警告。
//   不自动覆盖（覆盖会吃掉作家自己的改动），只报告。报告 = 有人负责修。
//
// 只比对**运行时真读 live 的那几份**：AGENTS.md / prompts / skills。
//   tools/*.ts 不在名单里：运行时加载的是 engine-tools/*.cjs（build-engine-tools 从出厂
//   tools/ 预编译），live 里那份副本没有任何读取方。比对它只会制造两类错误结论——
//   「改了 live 的工具怎么没反应」和「这条警告要不要修」。
function md5Of(p: string): string | null {
  try { return crypto.createHash('md5').update(readFileSync(p)).digest('hex') } catch { return null }
}

/**
 * 「出厂模板在哪」的唯一真源。
 *
 * 两种布局：
 *   · 打包后：extraResources 放在 `resources/app/wuqiao-default`
 *   · 源码/dev：工程目录的 `resources-extra/config/wuqiao`
 * 所以列候选、取第一个真实存在的。路径只在这里写一次——不要另处再拼 `process.resourcesPath`，
 * 否则两处会独立漂移：一份对不上就整段跳过，配置里没有人设/工具/技能，而且不报错。
 */


export function auditConfigDrift(): number {
  try {
    const live = path.join(app.getPath('home'), '.config', 'wuqiao')
    // 出厂模板目录只从 factoryTemplateDir 取，不要在这里另拼路径（两份副本会独立漂移，dev 下双双失效）
    const repo = factoryTemplateDir()
    if (!existsSync(live) || !existsSync(repo)) return 0
    const tracked = ['AGENTS.md', 'skills/novel-style/SKILL.md',
      'skills/novel-style/references/forbidden.md', 'skills/novel-style/references/good-examples.md',
      'skills/novel-style/references/bad-examples.md', 'skills/novel-style/references/style-deep.md']
    const drift: string[] = []
    for (const rel of tracked) {
      const a = md5Of(path.join(live, rel)), b = md5Of(path.join(repo, rel))
      if (a && b && a !== b) {
        const newer = statSync(path.join(live, rel)).mtime > statSync(path.join(repo, rel)).mtime ? 'live' : 'repo'
        drift.push(`${rel}（较新的是 ${newer}）`)
      }
    }
    if (drift.length) {
      console.warn('')
      console.warn('='.repeat(72))
      console.warn(`⚠️ WuQiao 配置漂移体检：发现 ${drift.length} 处 live / 出厂模板 不一致`)
      for (const d of drift) console.warn(`   · ${d}`)
      console.warn('   这几份运行时真读 ~/.config/wuqiao（live）；出厂模板改了不会自己送到。')
      console.warn('   处理：改动写进 resources-extra/config/wuqiao，再 npm run sync 下发。')
      console.warn('='.repeat(72))
      console.warn('')
    }
    return drift.length
  } catch (e) {
    console.error('[wuqiao] 漂移体检失败（不阻塞启动）:', e)
    return 0
  }
}

// 能力内置（打包完整性——"打开即用无报错稳定版"）：
//   首次启动把内置人设/技能/写作工具复制到用户目录（~/.config/wuqiao/）
//   ——按哈希接管：新文件补入、WuQiao 写过的更新、用户改过的保留、出厂删掉的清理
const MANAGED_MANIFEST = '.wuqiao-managed.json'

function hashFile(file: string): string {
  return crypto.createHash('sha256').update(readFileSync(file)).digest('hex')
}

function readManagedManifest(dir: string): Record<string, string> {
  try {
    const raw = readFileSync(path.join(dir, MANAGED_MANIFEST), 'utf-8')
    const parsed = JSON.parse(raw) as { files?: Record<string, string> }
    return parsed.files && typeof parsed.files === 'object' ? parsed.files : {}
  } catch {
    return {}
  }
}

/**
 * 同步 WuQiao 自带文件（tools / skills），不是「只补缺失」。
 *
 * 规则（不吞用户改动，也不让升级永远送不到）：
 *   · 目标不存在 -> 复制，记为 WuQiao 管理；
 *   · 目标存在，且内容等于上次 WuQiao 写下的哈希 -> 用户没改过，安全覆盖为新版；
 *   · 目标存在，但上次哈希对不上（用户改过）-> 跳过，保留用户版本；
 *   · 没有上次哈希（老版本升级上来的）-> 只有内容与当前出厂文件完全一致才纳入管理，
 *     否则视为用户改动，不碰。
 *
 * 这样第一次升级只接管「没改过的文件」，之后每次升级都能正常更新；
 * 用户改过的文件永远保留。
 */
function syncManagedTree(srcDir: string, destDir: string): { added: number; updated: number; skipped: number } {
  const result = { added: 0, updated: 0, skipped: 0 }
  /* 被本地改动挡在升级之外的相对路径。静默跳过是这条机制最坏的一面：
     一次带外写入（手工编辑、备份还原、旧版同步脚本）之后，这个文件**再也不会**收到新版，
     而用户完全不知道。记下来，启动日志里点名。 */
  const diverged: string[] = []
  try {
    if (!existsSync(srcDir)) return result
    mkdirSync(destDir, { recursive: true })
    const managed = readManagedManifest(destDir)
    const seen = new Set<string>()
    const walk = (src: string, dest: string) => {
      for (const e of readdirSync(src, { withFileTypes: true })) {
        const sp = path.join(src, e.name)
        const dp = path.join(dest, e.name)
        if (e.isDirectory()) {
          mkdirSync(dp, { recursive: true })
          walk(sp, dp)
          continue
        }
        const rel = path.relative(srcDir, sp).replace(/\\/g, '/')
        seen.add(rel)
        const factoryHash = hashFile(sp)
        if (!existsSync(dp)) {
          cpSync(sp, dp)
          managed[rel] = factoryHash
          result.added++
          continue
        }
        const destHash = hashFile(dp)
        const previous = managed[rel]
        if (previous && destHash === previous) {
          // 用户没动过：只有出厂内容真的变了才覆盖，避免每次启动都重写一遍。
          if (factoryHash !== destHash) {
            cpSync(sp, dp)
            result.updated++
          }
          managed[rel] = factoryHash
        } else if (!previous && destHash === factoryHash) {
          // 老配置里已经是当前出厂版本：直接纳入管理，避免下次升级再判成“用户改动”
          managed[rel] = factoryHash
        } else if (previous && destHash === factoryHash) {
          /* 基线过期，但内容已经等于当前出厂版（典型：带外同步脚本先写进了新版）。
             以前这里落到"用户改过"，把一个字都没改的文件永久挡在升级之外。
             内容一致就直接对齐基线——安全，且升级通道马上恢复。 */
          managed[rel] = factoryHash
        } else {
          // 用户改过，或者老配置里内容与当前出厂版不同：不覆盖
          result.skipped++
          diverged.push(rel)
        }
      }
    }
    walk(srcDir, destDir)

    if (diverged.length) {
      const shown = diverged.slice(0, 12).join('、')
      console.warn(
        `[bootstrap] ${diverged.length} 个受管文件因本地改动未随出厂版升级（保留本地版，升级通道对该文件关闭）：`
        + shown + (diverged.length > 12 ? ' 等' : '')
        + '。想恢复出厂版：删掉该文件后重启。',
      )
    }

    // 出厂树里已经删掉的文件：只有当目标仍然是 WuQiao 上次写下的内容时才删。
    // 用户改过的文件保留，并移出清单，避免以后每次启动都把它当成“待清理孤儿”。
    for (const rel of Object.keys(managed)) {
      if (seen.has(rel)) continue
      const dp = path.join(destDir, rel)
      try {
        if (existsSync(dp) && hashFile(dp) === managed[rel]) unlinkSync(dp)
      } catch {
        // 目标不是普通文件 / 没权限：保留，交给用户处理
      }
      delete managed[rel]
    }

    writeFileSync(path.join(destDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
  } catch (err) {
    console.warn('[bootstrap] syncManagedTree 失败（不阻塞）:', srcDir, err)
  }
  return result
}

/**
 * 同步单个受管文件（目前只有根 AGENTS.md）。
 * 和 syncManagedTree 同一套哈希规则：WuQiao 写过的才更新，用户改过的不碰。
 */
function syncManagedFile(
  srcFile: string,
  destFile: string,
  manifestDir: string,
  rel: string,
): 'added' | 'updated' | 'skipped' {
  if (!existsSync(srcFile)) return 'skipped'
  const managed = readManagedManifest(manifestDir)
  const factoryHash = hashFile(srcFile)
  try {
    if (!existsSync(destFile)) {
      mkdirSync(path.dirname(destFile), { recursive: true })
      cpSync(srcFile, destFile)
      managed[rel] = factoryHash
      writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
      return 'added'
    }
    const destHash = hashFile(destFile)
    const previous = managed[rel]
    if (previous && destHash === previous) {
      if (factoryHash !== destHash) {
        cpSync(srcFile, destFile)
        managed[rel] = factoryHash
        writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
        return 'updated'
      }
      managed[rel] = factoryHash
      writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
      return 'skipped'
    }
    if (!previous && destHash === factoryHash) {
      // 老配置里已经是当前出厂版本：纳入管理，以后才能正常升级。
      managed[rel] = factoryHash
      writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
      return 'skipped'
    }
    if (previous && destHash === factoryHash) {
      // 基线过期但内容等于当前出厂版（带外写入）：对齐基线，恢复升级通道。
      managed[rel] = factoryHash
      writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
      return 'skipped'
    }
    // 用户改过：保留，并移出管理清单。
    if (previous) {
      console.warn(`[bootstrap] ${rel} 本地已改动，保留本地版；该文件不会随出厂版升级（删掉后重启可恢复出厂版）`)
      delete managed[rel]
      writeFileSync(path.join(manifestDir, MANAGED_MANIFEST), JSON.stringify({ version: 1, files: managed }, null, 2))
    }
    return 'skipped'
  } catch (err) {
    console.warn('[bootstrap] syncManagedFile 失败（不阻塞）:', destFile, err)
    return 'skipped'
  }
}

export function bootstrapWuQiaoConfig(): void {
  /* 修「源码直发后 AI 不正常」的第二个根因。
   *
   * 两种模式都要 bootstrap。那句「dev 直接用开发机的 ~/.config/wuqiao」
   * 只对**开发机**成立（配置早就在），**对源码直发的收件人不成立**：
   *   他机器上 `~/.config/wuqiao` 是空的，而 dev 模式**整段跳过** →
   *     · AGENTS.md（助手人设 + 完整工作流纪律）= 没有
   *     · skills/（novel-style 文风技能）= 没有
   *   → wuqiao 起来后既没人设也没有文风技能，AI 等于残废。
   *
   * 写作工具不在这条链上：运行时加载 engine-tools/*.cjs（build-engine-tools 从出厂 tools/
   * 预编译）。所以 live 里**不再镜像 tools/**——那份副本没有任何读取方，只会被当成
   * 「改了这里就生效」白改一场，同时让漂移体检报出无从判断的差异。
   *
   * 修法：**两种模式都 bootstrap**，只是"源目录"不同：
   *   · 打包后：extraResources 映射成 resources/app/wuqiao-default
   *   · dev/源码：工程目录里的 resources-extra/config/wuqiao
   * 下面的同步逻辑按文件哈希接管：WuQiao 写过的才更新，用户改过的保留；
   *   出厂删掉的文件也会清理。 */
  const src = factoryTemplateDir()
  const dest = path.join(app.getPath('home'), '.config', 'wuqiao')
  try {
    if (!existsSync(src)) {
      console.warn('[bootstrap] 找不到内置 wuqiao 配置模板，跳过: ' + src)
      return
    }
    // 文件级同步：不是“目录在就整体跳过”。目录级判断只解决了首次安装，
    // 老用户升级时 skills/ 早就存在，新增技能和修过的技能都送不达。
    mkdirSync(dest, { recursive: true })
    const agentsSync = syncManagedFile(
      path.join(src, 'AGENTS.md'),
      path.join(dest, 'AGENTS.md'),
      dest,
      'AGENTS.md',
    )
    if (agentsSync !== 'skipped') {
      console.log('[bootstrap] AGENTS.md ' + (agentsSync === 'added' ? '已补入' : '已更新'))
    }
    auditConfigDrift()

    // 目录级同步：逐文件比对哈希，升级能到、用户改动不吞、出厂删掉的孤儿也清理。

    //       novel_pacing / novel-metrics / novel_poison / novel_restore / baselines  **完全缺失**


    const skillsSync = syncManagedTree(path.join(src, 'skills'), path.join(dest, 'skills'))
    if (skillsSync.added || skillsSync.updated) {
      console.log(
        '[bootstrap] 内置文件同步：skills +' + skillsSync.added + ' ~' + skillsSync.updated +
        '（跳过用户改动 ' + skillsSync.skipped + '）'
      )
    }
    console.log('[bootstrap] wuqiao 人设/技能已就绪（WuQiao 管理文件按哈希更新，用户改动保留）')
  } catch (e) {
    // 稳定版原则：初始化失败静默降级（人设缺失提示——不崩）
    console.error('[bootstrap] wuqiao 配置初始化失败:', e)
  }
}

// 能力内置（打包完整性）：serve 启动前确保 wuqiao.json 存在（新用户无配置）
//   从 models.json 同步 provider（apiKey/baseURL——配置一处：WuQiao 设置里填——wuqiao.json 自动生成——不双写）
//   稳定版原则：同步失败静默（serve 起来——调用时提示配置——不崩）
// 根治（用户：对话切 kimi 报 500——硬编码 deepseek 分支漏 kimi）：
//   通用遍历 models.json 全部有 key 模型 → 按 baseURL 推断 provider（任意 OpenAI 兼容端点都同步——
//   wuqiao 官方支持自定义 provider baseURL；LiteLLM Channels 同款模板化——加新服务商零分支）
export function ensureWuQiaoConfig(): boolean {
  try {
    const home = app.getPath('home')
    const modelsPath = path.join(home, '.wuqiao', 'models.json')
    const wuqiaoDir = path.join(home, '.config', 'wuqiao')
    const wuqiaoPath = path.join(wuqiaoDir, 'wuqiao.json')
    if (!existsSync(modelsPath)) return false
    // 类型里补 `contextWindow`（下面要按它算工具输出的字节上限）
    // models.json 可能是旧版平铺数组，也可能是新版 { providers, models } 对象。
    const rawConfig = JSON.parse(readFileSync(modelsPath, 'utf-8')) as unknown
    const models = (Array.isArray(rawConfig)
      ? rawConfig
      : (rawConfig && typeof rawConfig === 'object' && Array.isArray((rawConfig as { models?: unknown }).models)
        ? (rawConfig as { models: unknown[] }).models
        : [])) as Array<{ provider?: string; protocol?: string; apiKey?: string; baseUrl?: string; modelName?: string; temperature?: number; contextWindow?: number; maxTokens?: number; providerLabel?: string }>
    if (!Array.isArray(models)) return false
    // 细节修复：本地模型（ollama 等）无 apiKey——过滤条件去掉 apiKey，否则本地模型不进配置→对话切换 500
    const usable = models.filter(m => m.baseUrl && m.modelName)
    if (!usable.length) return false // 无模型——serve 起来——调用时提示配置（不崩）
    const before = existsSync(wuqiaoPath) ? readFileSync(wuqiaoPath, 'utf-8') : ''
    const existing = existsSync(wuqiaoPath)
      ? JSON.parse(before)
      : { provider: {} }
    if (!existing.provider) existing.provider = {}
    if (!existing.agent) existing.agent = {}

    // 通用 provider 名推断：共享函数（src/shared/model-utils——与 agent-store 同一逻辑，防两处不一致→500）

    // 温度：设置面板的值写进 agent 配置；写章温度固定 0.8（novel-core 硬编码，不接设置，防误调坏质量）
    // 模型：agent.wuqiao.model 必须指向用户配置的模型。写死具体模型名会得到 500「模型未配置」误报。
    if (!existing.agent) existing.agent = {}
    // 通用遍历：全部有 baseUrl 模型 → provider（deepseek 带思考 variants；其他模型默认配置——wuqiao 任意 provider 支持）
    // primary=默认对话模型：优先有 key 的（本地模型无 key 也能用但默认对话应选可用的）
    /* 同一个域名可能配了多把 key（例：apinebula 上一个 gemini、一个 gpt）。
     *  只按域名命名会把它们挤进同一个 provider，`options.apiKey` 被后写的那条覆盖，
     *  先配的模型拿错 key。规则：第一把 key 叫 `custom-<host>`，之后每把新 key 追加 `-2`、`-3`，
     *  顺序按 models.json 排列。已有名字保持不变，不改用户已选过的模型。 */
    const wantedModels = new Map<string, Set<string>>()

    const primary = usable.find(m => m.apiKey) || usable[0]
    /* 命名规则（providerLabel 优先，其次域名 + key 序号）收在 model-utils：
     *  写配置和发消息取 providerID 必须是同一份结果，否则一边是 `custom-gemini`、
     *  另一边是 `custom-apinebula.ai`，wuqiao 报 ProviderModelNotFoundError。
     *  整张表一次算完，两处共用，避免有状态函数被多调一次占号。 */
    const providerNames = wuqiaoProviderNames(usable)
    const providerNameByModel = new Map<typeof usable[number], string>()
    usable.forEach((m, i) => providerNameByModel.set(m, providerNames[i]))
    const primaryName = providerNameByModel.get(primary)!
    const primaryTemp = typeof primary.temperature === 'number' && primary.temperature > 0 && primary.temperature <= 2 ? primary.temperature : 1.2
    existing.agent.wuqiao = {
      ...(existing.agent.wuqiao || {}),
      model: `${primaryName}/${primary.modelName}`,
      temperature: primaryTemp,
    }

    /* 工具输出上限：一次工具调用就能吃掉小窗口的一大块，必须按窗口比例设闸。
     *
     * 换算：1 token ≈ 3.6 字节（从 wuqiao.db 的样本量出来的稳定值）。
     * 规则：单次工具输出最多占窗口 6%，夹在 12KB~120KB。
     *   写死固定 KB 对大窗口浪费、对小窗口仍然致命，所以必须跟着 contextWindow 走。
     * 判据：工具输出是素材不是结论，模型可以带 offset/limit 再读；300KB 的目录列表里 99% 是噪声。
     * 派生值：窗口变了重算 `max_bytes`，`max_lines` 保留用户值；
     *   模型没声明 contextWindow 时不写这个键，让 wuqiao 用自己的默认，不编数。
     * 字段名来自 wuqiao 官方 SDK 配置 schema：`tool_output?: { max_lines?, max_bytes? }`。 */
    {
      const BYTES_PER_TOKEN = 3.6        // 1 token ≈ 3.6 字节（从 wuqiao.db 样本量的稳定值）
      const BUDGET = 0.06                // 单次工具输出最多占窗口的比例
      const LO = 12_000, HI = 120_000    // 夹紧：太小会读不下正常文件，太大就失去意义
      // 窗口优先用用户显式值；没填就查 wuqiao 的真实模型目录（不猜）。
      const primaryCaps = resolveModelCapabilities(primary)
      const primaryContext = primary.contextWindow ?? primaryCaps.contextWindow
      // wuqiao.json 是派生文件；模型换了，这个上限也要跟着窗口走，不能永远停在 27648。
      // 窗口真拿不到时不编一个 50k 的兜底值——删掉这个键，让 wuqiao 用它自己的默认。
      if (primaryContext) {
        const cap = Math.round(primaryContext * BUDGET * BYTES_PER_TOKEN)
        existing.tool_output = {
          max_bytes: Math.min(HI, Math.max(LO, cap)),
          max_lines: existing.tool_output?.max_lines ?? 2_000,
        }
      } else {
        delete existing.tool_output
      }
    }

    /* 自动压缩关掉：压完会补 "Continue..."，助手会当催更。插件也不写进 config——
       原生引擎没有 wuqiao 插件运行环境，写进去只会静默失效。 */
    existing.compaction = { ...(existing.compaction as Record<string, unknown> | undefined), auto: false }
    for (const m of usable) {
      if (!m.modelName) continue // 类型收窄（TS2538：filter 未收窄 undefined）
      const pname = providerNameByModel.get(m)!
      const caps = resolveModelCapabilities(m)
      const nativeGemini = m.protocol === 'gemini'
      const desiredNpm = nativeGemini ? '@ai-sdk/google' : '@ai-sdk/openai-compatible'
      if (!existing.provider[pname]) {
        // 显式声明 npm：自定义 provider 漏写 SDK 包最容易出错。
        //   deepseek 是内置 provider（免 npm）；kimi/custom-* 显式声明，避免默认行为变化。
        //   protocol='gemini' 必须走原生 @ai-sdk/google：它的端点是
        //   `/v1beta/models/...:generateContent`，不是 OpenAI 兼容的 `/v1/chat/completions`。
        existing.provider[pname] = pname === 'deepseek'
          ? { options: {}, models: {} }
          : { npm: desiredNpm, options: {}, models: {} }
      }
      const provider = existing.provider[pname]
      if (!provider.options) provider.options = {}
      if (pname === 'deepseek') delete provider.npm
      else if (provider.npm !== desiredNpm) provider.npm = desiredNpm
      // 旧的 32000 是按 provider 写死的；现在由每个模型的 limit.output / 用户 maxTokens 决定。
      delete provider.options.maxOutputTokens
      provider.options.apiKey = m.apiKey
      if (!wantedModels.has(pname)) wantedModels.set(pname, new Set())
      wantedModels.get(pname)!.add(m.modelName)
      /* baseURL 规则按协议分：
       *   · openai 兼容：@ai-sdk/openai-compatible 在 baseURL 后拼 `/chat/completions`，
       *     裸域名补 `/v1`；部分端点直接拼 `/chat/completions` 会返回 405。
       *   · Gemini 原生：@ai-sdk/google 拼 `/v1beta/models/...:generateContent`，裸域名补 `/v1beta`。 */
      provider.options.baseURL = nativeGemini
        ? normalizeGeminiBaseUrl(m.baseUrl || '')
        : normalizeBaseUrl(m.baseUrl || '')
      if (pname === 'deepseek') {
        // 思考控制（DeepSeek thinking mode + wuqiao variants：强度独立于模式与模型）：
        //   四档：off=关闭思考 / low / high（默认）/ max
        // interleaved：deepseek-v4 的 reasoning_content 需要该配置才能正确渲染，
        //   否则思考内容会被当正文显示，tool call 也会报错。
        // 关闭思考走 variant off；body 方案在 1.18.x 被忽略，会返回空 content。
        existing.provider[pname].models[m.modelName] = {
          interleaved: { field: 'reasoning_content' },
          variants: {
            off: { thinking: { type: 'disabled' } },
            low: { reasoningEffort: 'low' },
            high: { reasoningEffort: 'high' },
            max: { reasoningEffort: 'max' },
          },
        }
      } else if (isOpenRouterModel(m)) {
        // OpenRouter 系的变体（此前这里走 else 分支 = 什么都不配，
        //   于是那个思考档菜单对 OpenRouter 模型一次都没生效过——实测确认）。
        //   按「模型自己声明的 supported_efforts」生成变体名（变体档名跟随模型声明，不写死映射表）：
        //   声明了哪些就配哪些，不写死。理由是模型之间差异很大——
        //     space-bunny-alpha: { mandatory:true, supported_efforts:["max","xhigh","high","medium","low"] }
        //   它思考关不掉，配 off 只会让界面显示一个点了就 400 的按钮。
        //   声明拿不到时退回 low/medium/high（保守：不给 off，OpenRouter 多数推理模型是 mandatory）。
        //   值是 OpenRouter/OpenAI 通用的 reasoning_effort 拼写；本字段已确认在
        //   该模型 supported_parameters 里，且实测传 low 生效（思考 10914→1498 字，47s→14s）。
        const declared: string[] = Array.isArray((m as { reasoning?: { supported_efforts?: string[] } }).reasoning?.supported_efforts)
          ? (m as { reasoning: { supported_efforts: string[] } }).reasoning.supported_efforts
          : []
        const levels = declared.length
          ? declared.filter((lv) => lv !== 'none' && lv !== 'off')
          : ['low', 'medium', 'high']
        const variants: Record<string, unknown> = {}
        for (const lv of levels) variants[lv] = { reasoningEffort: lv }
        existing.provider[pname].models[m.modelName] = Object.keys(variants).length ? { variants } : {}
      } else {
        // 其他模型默认配置（kimi-k3 始终思考无需 variants；其他 OpenAI 兼容端点用默认）
        existing.provider[pname].models[m.modelName] = {}
      }
      /* 能力落盘：wuqiao 用 model.limit 判断上下文/输出上限，bili 之前也靠它。
       * 只有 context 和 output 都拿到时才写（schema 要求两个字段都在）；缺一个就留空，
       * 由调用方按“未声明”处理，不补编出来的值。 */
      if (caps.contextWindow && caps.outputLimit) {
        provider.models[m.modelName].limit = {
          context: caps.contextWindow,
          output: caps.outputLimit,
        }
      }
    }
    /* 剪掉陈旧模型：models.json 删了 / 改了 provider 的模型，旧条目会一直留在
     * wuqiao.json 里——表现是模型选择器里出现「已经删掉的模型」，点它 404。 */
    const assignedModelNames = new Set(
      usable.map(m => m.modelName).filter((n): n is string => Boolean(n))
    )
    for (const [pname, prov] of Object.entries(existing.provider)) {
      const provider = prov as { models?: Record<string, unknown> }
      if (!provider.models) continue
      const keep = wantedModels.get(pname)
      for (const name of Object.keys(provider.models)) {
        const stale = keep ? !keep.has(name) : assignedModelNames.has(name)
        if (stale) delete provider.models[name]
      }
    }
    /* 再删掉整条已经没人要的 provider（models.json 里已经没有模型落在它下面）。
     * 只删我们生成的那种名字（custom-* 与旧的 apinebula），deepseek/kimi/openrouter 可能是手配的，不动。 */
    for (const name of Object.keys(existing.provider)) {
      if (wantedModels.has(name)) continue
      if (name.startsWith('custom-') || name === 'apinebula') {
        const prov = existing.provider[name] as { models?: Record<string, unknown> }
        if (prov && (!prov.models || Object.keys(prov.models).length === 0)) delete existing.provider[name]
      }
    }
    mkdirSync(wuqiaoDir, { recursive: true })
    const after = JSON.stringify(existing, null, 2)
    // 返回配置是否真的变了：wuqiao serve 只在启动时读一次 wuqiao.json。
    // 换了 key 但不重启，serve 仍发旧 key，会报 Authentication Fails，
    // 看起来像档位故障，实际是配置没生效。
    // 调用方（saveModelConfigs）据此决定是否重启；没变就不重启，避免打断对话。
    const changed = after !== before
    if (changed) {
      // 原子写：直接覆盖 wuqiao.json 时，写到一半崩掉会留下半个 JSON，
      // 下次启动解析必然抛错并被外层吞掉，配置从此修不回来。与 config-utils 同一套 temp+rename。
      const tmpPath = `${wuqiaoPath}.${Date.now()}.tmp`
      try {
        writeFileSync(tmpPath, after, 'utf-8')
        renameSync(tmpPath, wuqiaoPath)
      } catch (e2) {
        try { unlinkSync(tmpPath) } catch { /* 清理失败忽略 */ }
        console.error('[wuqiao] 配置写入失败（保留原文件）:', e2)
        return false
      }
    }
    return changed
  } catch (e) {
    console.error('[wuqiao] 配置同步失败（静默——不崩）:', e)
    return false
  }
}

/**
 * 配置变更后重启 serve（wuqiao 不热加载配置——不重启等于没改）。
 * serve 没在跑时什么都不做（下次启动时自然生效）。
 * 2.5s 去抖：设置面板一次操作可能连写多次 models.json（保存 + 删旧模型），
 * 每次都重启会把用户正在进行的对话打断好几次——去抖后只重启一次。
 * 已知代价：重启会中断进行中的那一轮。可接受——不重启就会「改了配置却用旧配置」，
 *   表现为换 key 后一直认证失败，切换档位也无效。
 */
/** 退出前必须撤掉待触发的重启定时器——不然退出流程跑完，它又把 wuqiao 启起来了。 */
export function cancelPendingServeRestart(): void {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
}

let restartTimer: ReturnType<typeof setTimeout> | null = null
export function restartWuQiaoServeIfRunning(): void {
  if (!nativeActive || !currentProjectPath) return
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    restartTimer = null
    const dir = currentProjectPath
    if (!dir || !nativeActive) return
    console.log('[wuqiao] 配置已变 → 重启 serve（wuqiao 不热加载配置）')
    void (async () => {
      await stopWuQiaoServe()
      await startWuQiaoServe(dir)
    })()
  }, 2500)
}

/**
 * 启动原生引擎（项目目录）。
 *
 * 只有这一条路：启动失败就 throw，由调用方把错误显示给用户。
 * 不允许静默回退到另一个引擎——那样同一个 bug 会有两套行为，日志也看不出实际跑的是哪个引擎。
 */
export async function startWuQiaoServe(projectPath: string): Promise<{ port: number }> {
  // 原生引擎不读 wuqiao.json，但系统提示词（AGENTS.md / agent.wuqiao.prompt）仍在这里。
  // 保证配置文件存在且是最新的，否则原生会话会拿到空人设。
  ensureWuQiaoConfig()

  // 同一个项目已经在跑：直接复用端口（切书时 manager 会自己关旧引擎）
  if (nativeActive && currentProjectPath === projectPath) {
    const port = getNativeEnginePort()
    if (port) return { port }
  }

  const result = await startNativeEngine(projectPath)
  nativeActive = true
  currentProjectPath = projectPath
  return result
}

/** 停止当前引擎 */
export async function stopWuQiaoServe(): Promise<void> {
  nativeActive = false
  currentProjectPath = null
  await stopNativeEngine()
}

/** 当前引擎进程 PID。
 *  原生引擎跑在主进程里，没有子进程可杀——返回 0，调用方据此跳过 taskkill。 */
export function getServePid(): number {
  return 0
}

/** 当前引擎端口（没起就 0） */
export function getServePort(): number {
  return nativeActive ? getNativeEnginePort() : 0
}

// 退出清理已统一到 main.ts before-quit(await 标准模式)——此处删双监听器(原 async 不等待会残留)