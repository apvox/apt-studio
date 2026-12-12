/**
 * novel-core — 助手小说工具共享核心（V60 大翻新）
 *
 * 纯 Node 文件操作 + DeepSeek API 直调——不依赖 Electron/DB。
 * 文件约定（文件系统即状态，不另建数据库）：
 *   <项目>/小说资料/世界观.md、人物库.md、章节摘要.md
 *   <项目>/章节内容/第X章.md
 *
 * 由 ~/.config/wuqiao/tools/ 下的 novel-* 工具调用。
 */

const fs = require('fs')
const path = require('path')

// ===== LLM 配置（模型切换——OpenAI 兼容标准：换 baseURL+apiKey+model 三个字符串即可） =====
// 预设 deepseek/kimi 开箱即用；任意 OpenAI 兼容端点用 NOVEL_LLM_URL + NOVEL_LLM_MODEL 覆盖（无需改代码）
// thinking 是 DeepSeek/kimi 扩展字段（disabled 时 temperature 才生效）；其他兼容端点忽略未知字段，无害
const LLM_CHOICE = process.env.NOVEL_LLM || 'deepseek'
const LLM_ENDPOINTS = {
  // temperature=模型默认写章温度（调用方不指定时使用；官方强约束模型忽略此值——见 deepseekOnce 温度逻辑）
  // 实测：api.deepseek.com 收到 `deepseek-chat` 会**静默改派成 deepseek-flash**
  //   （响应体里 "model":"deepseek-flash"）——旧名字没报错，只是名不副实，会让人以为在用别的模型。
  //   这里改成现在的真名，行为和之前完全一样，只是不再撒谎。deepseek-reasoner 同样被改派成 flash。
  deepseek: { url: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-flash', temperature: 0.8 },
  kimi: { url: 'https://api.moonshot.cn/v1/chat/completions', model: 'kimi-k2.6' },
}
/** 写作用模型：用户在「设置 → AI 生成模型」里标了 writing 的那一个（models.json）。
 *  没标就用预设（deepseek-chat）。这样"正文用哪个模型"是用户能看见、能改的一件事——
 *  以前正文模型藏在代码常量里，UI 上切模型只切了助手对话，正文还是 deepseek-chat。 */
function readWritingModel() {
  try {
    const p = path.join(require('os').homedir(), '.wuqiao', 'models.json')
    const list = JSON.parse(fs.readFileSync(p, 'utf-8'))
    const m = Array.isArray(list) ? list.find(x => x && x.writing === true && x.baseUrl && x.modelName) : null
    return m || null
  } catch { return null }
}
/** 用途 → 模型 的分配表（`~/.wuqiao/model-roles.json`）。
 *  多模型分工：以前正文模型藏在代码常量里，UI 上切模型只切了助手对话，
 *  正文还是另一个模型——"谁干哪件事"作家看不见也改不了。
 *  现在这张表把 writing / outline / summary / review 四个用途分开，
 *  每个用途可以指向 models.json 里的任意一个模型；没配的用途回落到 writing。
 *  写在这里而不是写死在代码里，是为了让设置页能读、能改。 */
const MODEL_ROLES = ['writing', 'outline', 'summary', 'review']

/** 把"基础地址"补成完整的 chat completions 端点。
 *  修真 bug：models.json 里的 baseUrl 是用户填的，可能是
 *  `https://api.deepseek.com` / `https://api.deepseek.com/v1` / 完整端点三种形态之一。
 *  以前 resolveLLM 直接拿它当 url 用，用户填了裸域名就少了 `/v1/chat/completions`，
 *  结果每次调用都是 404 Not Found，而界面上看不出来（工具返回一句"外部 API 404"）。
 *  拆书工具第一次跑就撞上了这个。三种形态都认，让作家不用懂路径。 */
function chatUrl(base) {
  const b = String(base || '').trim().replace(/\/+$/, '')
  if (!b) return ''
  if (/\/chat\/completions$/i.test(b)) return b
  if (/\/v\d+$/i.test(b)) return `${b}/chat/completions`
  return `${b}/v1/chat/completions`
}

function readModelRoles() {
  const j = readJsonCached(path.join(require('os').homedir(), '.wuqiao', 'model-roles.json'))
  return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {}
}

function readModels() {
  const list = readJsonCached(path.join(require('os').homedir(), '.wuqiao', 'models.json'))
  return Array.isArray(list) ? list : []
}

/* ===== 读盘缓存 =====
 * resolveLLM 是**每次模型调用**都要走一遍的（写一章可能十几次），
 * 而它要读 models.json / model-roles.json / config.json 三份文件。
 * 写 30 章 = 上百次 JSON.parse + Windows 冷读。
 * 这里按 mtime+size 失效：文件没变就不重复解析，改了立刻能读到新值
 * （设置里一保存 mtime 就变，不需要重启、也不会读到旧缓存）。 */
const _jsonCache = new Map()
function readJsonCached(p) {
  try {
    const st = fs.statSync(p)
    const hit = _jsonCache.get(p)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value
    const value = JSON.parse(fs.readFileSync(p, 'utf-8'))
    _jsonCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, value })
    return value
  } catch { return null }
}

/** 「默认模型」：设置里/助手输入框里选的那一个（~/.wuqiao/config.json 的 defaultModelId）。
 *  这是**人和书共用的唯一口径**：助手对话用它，写章也用它。
 *  以前写章只认 models.json 里手写的 writing:true 老标记——而现在的界面根本不写那个标记，
 *  于是「助手用 A 模型聊，正文却派给 deepseek-flash」这种错位在界面上完全看不出来。 */
function readDefaultModelId() {
  const cfg = readJsonCached(path.join(require('os').homedir(), '.wuqiao', 'config.json'))
  return (cfg && typeof cfg === 'object' && typeof cfg.defaultModelId === 'string') ? cfg.defaultModelId : ''
}

function modelById(id) {
  if (!id) return null
  const list = readModels()
  return list.find(m => m && (m.id === id || m.name === id || m.modelName === id)) || null
}

/** 按用途取模型：roles[purpose] → roles.writing → **默认模型** → models.json 的 writing:true（老标记）→ 预设。
 *  返回值形状和以前一样（url/model/temperature/apiKey），只是模型可能按用途换了。 */
function resolveLLM(purpose) {
  const role = purpose || 'writing'
  const roles = readModelRoles()
  const byRole = modelById(roles[role])
  const byWritingRole = byRole ? null : modelById(roles.writing)
  const byDefault = (byRole || byWritingRole) ? null : modelById(readDefaultModelId())
  const own = byRole || byWritingRole || byDefault || readWritingModel()
  const source = byRole ? 'role' : byWritingRole ? 'writing-role' : byDefault ? 'default' : own ? 'legacy-writing' : 'preset'
  const preset = LLM_ENDPOINTS[LLM_CHOICE]
  return {
    url: chatUrl(process.env.NOVEL_LLM_URL || (own && own.baseUrl) || preset?.url || ''),
    model: process.env.NOVEL_LLM_MODEL || (own && own.modelName) || preset?.model || LLM_CHOICE,
    temperature: (own && typeof own.temperature === 'number') ? own.temperature : preset?.temperature,
    apiKey: own && own.apiKey,
    purpose: role,
    source,
    modelName: own && own.name,
    /* 单个模型可以在 models.json 里写 timeoutMs 覆盖；没写就是 120 秒。
     *  为什么要它：有的中转/上游首字节能卡到 90 秒以上（实测某家中转 gemini 直接 524），
     *  没有超时的话 fetch 会一直挂着，整轮对话跟着冻住——那不是慢，是死等。 */
    timeoutMs: (own && typeof own.timeoutMs === 'number' && own.timeoutMs > 0) ? own.timeoutMs : 120000,
  }
}
/** key 通用读取：LLM_API_KEY > <LLM_CHOICE>_API_KEY（如 KIMI_API_KEY）> models.json 写作模型 > wuqiao.json provider.<name>.options.apiKey */
function getLLMKey() {
  if (process.env.LLM_API_KEY) return process.env.LLM_API_KEY
  const specific = process.env[`${LLM_CHOICE.toUpperCase()}_API_KEY`]
  if (specific) return specific
  const own = readWritingModel()
  if (own && own.apiKey) return own.apiKey
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(require('os').homedir(), '.config/wuqiao/wuqiao.json'), 'utf-8'))
    return cfg.provider?.[LLM_CHOICE]?.options?.apiKey || ''
  } catch { return '' }
}

/** 调用 DeepSeek（支持流式，返回完整文本）
 * 截断处理：finish_reason=length 时自动把 maxTokens ×1.5 重试
 *   （最多 2 次, cap 32000——不再让用户"减小目标字数后重试"；正文神圣=重试重新生成完整内容，不拼接残章）
 */
async function deepseek(opts = {}) {
  const { maxTokens = 4000 } = opts
  let currentMax = maxTokens
  const RETRIES = 2
  for (let i = 0; i <= RETRIES; i++) {
    try {
      return await deepseekOnce({ ...opts, maxTokens: currentMax })
    } catch (e) {
      if (e && e.__truncated && i < RETRIES) {
        currentMax = Math.min(32000, Math.round(currentMax * 1.5))
        continue
      }
      throw e
    }
  }
}

/** 单次 DeepSeek 调用（内部——deepseek 包装自动截断重试；调用方只用 deepseek）
 * V4 截断根治thinking mode 默认开启且 reasoning 计入 max_tokens——
 *   不显式禁用时正文会被 reasoning 挤占截断（HTTP 200 但 content 不完整）。
 *   默认 thinking=false（显式禁用，temperature 才生效、正文完整）；需要思考的调用传 true。
 * finish_reason 检测：输出被 max_tokens 截断（finish_reason=length）时抛 __truncated 标记错误——
 *   deepseek 包装捕获后自动扩上限重试；绝不让调用方保存残章（"文件截断"根治）。 */
async function deepseekOnce({ system, prompt, temperature, maxTokens = 4000, onDelta, thinking = false, purpose } = {}) {
  const llm = resolveLLM(purpose)
  /* 排障开关：NOVEL_LLM_TRACE=1 时把「这次是谁派给哪个模型」打到 stderr。
     多模型分工之后，"为什么这章是另一个模型写的"必须能一眼看出来，
     否则配了 roles 却不生效时，只能靠猜。 */
  if (process.env.NOVEL_LLM_TRACE) {
    console.error(`[llm] purpose=${llm.purpose} model=${llm.model} url=${llm.url} source=${llm.source}`)
  }
  /* 多模型分工之后，「谁干活」和「用谁的 key」必须对上：
     摘要/评审可能指向另一家，拿写作模型的 key 去打另一家的端点就是 401。 */
  const LLM_KEY = llm.apiKey || getLLMKey()
  if (!LLM_KEY) throw new Error(`${LLM_CHOICE} API key 未配置（env ${LLM_CHOICE.toUpperCase()}_API_KEY 或 wuqiao.json provider.${LLM_CHOICE}.options.apiKey）`)
  const stream = typeof onDelta === 'function'
  // 温度按模型适配，不做全局硬编码：
  //   ① 始终思考模型（kimi-k3/k2.7-code）→ 不传 temperature（思考模型无温度概念，传了可能报错）
  //   ② kimi-k2.5/k2.6 官方强约束（platform.kimi.com）：思考模式固定 1.0 / 非思考固定 0.6，其他值报错
  //   ③ 其他模型：调用方显式值 > 模型预设（LLM_ENDPOINTS.temperature）> 0.8
  const alwaysThinking = /k3|k2\.7/i.test(llm.model)
  const kimiConstrained = /kimi/i.test(llm.model) && /k2\.5|k2\.6/i.test(llm.model)
  const body = {
    model: llm.model,
    messages: [
      { role: 'system', content: system || '你是资深中文网文作者。' },
      { role: 'user', content: prompt },
    ],
    max_tokens: maxTokens,
    stream,
    ...(alwaysThinking ? {} : { thinking: thinking ? { type: 'enabled' } : { type: 'disabled' } }),
  }
  if (!alwaysThinking) {
    if (kimiConstrained) body.temperature = thinking ? 1.0 : 0.6
    // ③ 其他模型：**调用方显式值 > 模型预设 > 0.8**
    //    以前这里只写了 `llm.temperature ?? 0.8`，调用方传的 temperature 被静默丢掉 →
    //    摘要(0.3)/状态提取(0.3)/大纲(0.7) 全部变成 0.8，稳定性诉求作废。
    else body.temperature = typeof temperature === 'number' ? temperature : (llm.temperature ?? 0.8)
  }
  // 指数退避重试（DeepSeek 高峰 429/5xx/网络抖动——挂机连写稳定性地基）
  //   权威实践：Retry 5 次、backoff 0.5s 起 ×2（腾讯云 DeepSeek 实战）
  const MAX_ATTEMPTS = 5
  let res = null
  let lastErr = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      res = await fetch(llm.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_KEY}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout((llm && llm.timeoutMs) || 120000),
      })
      if (res.ok) break
      lastErr = `${LLM_CHOICE} API ${res.status}: ${(await res.text()).slice(0, 300)}`
      const retryable = res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504
      if (!retryable) throw new Error(lastErr) // 4xx 非限流（400/401/422）不重试
    } catch (e) {
      if (e instanceof TypeError) { lastErr = `网络错误: ${e.message}` } // fetch 网络异常（TypeError）
      else throw e
    }
    if (attempt < MAX_ATTEMPTS) {
      const backoff = 500 * Math.pow(2, attempt - 1)
      await new Promise(r => setTimeout(r, backoff))
    }
  }
  if (!res || !res.ok) throw new Error(lastErr || `${LLM_CHOICE} API 请求失败`)
  if (!stream) {
    const data = await res.json()
    const choice = data.choices?.[0]
    if (choice?.finish_reason === 'length') {
      const err = new Error(`输出被 max_tokens 截断（finish_reason=length，已输出 ${(choice.message?.content || '').length} 字）——自动扩上限重试中`)
      err.__truncated = true
      throw err
    }
    let content = choice?.message?.content || ''
    content = content.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim()
    return content
  }
  // V61: 流式——边接收边回调（写章进度）；V4: reasoning_content 与 content 分离——只累积 content
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let acc = ''
  let truncated = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() || ''
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const payload = t.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        const j = JSON.parse(payload)
        const chunk = j.choices?.[0]?.delta?.content || ''
        if (chunk) {
          acc += chunk
          onDelta(acc)
        }
        if (j.choices?.[0]?.finish_reason === 'length') truncated = true
      } catch { /* 跳过坏行 */ }
    }
  }
  if (truncated) {
    const err = new Error(`输出被 max_tokens 截断（流式 finish_reason=length，已输出 ${acc.length} 字）——自动扩上限重试中`)
    err.__truncated = true
    throw err
  }
  return acc
}

// ===== 项目路径 =====
/**
 * 判断一个目录「像不像一本书」——三处兼容（此前只认「有小说资料/」，
 * 导致早期手摆的书（旧结构：章节直接在根目录）被引擎当成空白新书，listChapters 返回 0）。
 * 认这三种：①标准结构 小说资料/ + 章节内容/　②早期结构 根目录直接放新书第N章.md
 * ③半成品 有小说资料/ 或 有章节内容/ 任一
 *
 * 修 bug（隔离性测试抓到）：**书的子目录会被误认成书**
 *
 *   问题：`章节内容` 目录本身里面有 `第N章.md`，于是第三判据命中 →
 *        projectDir() 把 `章节内容` 当成书 →
 *        章节读写正常（chapterDir 的 legacy 分支也对），
 *        但 `小说资料/` 全读不到（它在上一级）→ 细纲/大纲/人物库/伏笔/时间线全空。
 *   实测：cwd 停在某本书的章节目录里 → readPlan() 返回空。
 *
 *   修法：目录名本身是 `章节内容` 的，**一律不当书** —— 它就是章节目录，不是书。
 *        老结构（章节直接在书根）的目录名不叫「章节内容」，所以不受影响。
 */
function looksLikeNovel(dir) {
  if (!dir) return false
  try {
    // 强判据：有小说资料/ 或 章节内容/ 子目录 → 这就是书
    if (fs.existsSync(path.join(dir, '小说资料')) || fs.existsSync(path.join(dir, '章节内容'))) return true
    // `章节内容` 自己不是书（它是书里的一个文件夹）
    const base = path.basename(dir).toLowerCase()
    if (base === '章节内容' || base === '小说资料') return false
    // 弱判据：根目录直接放 第N章.md（老结构）
    return fs.readdirSync(dir).some((f) => /^(?:新书)?第\d+章.*\.md$/.test(f))
  } catch { return false }
}

/**
 * 找不到当前书时不再静默落到"最近打开的第一本"。
 * 原来这里是：cwd 不像书 → 读 recent-projects.json → 返回第一本像书的目录。
 * 后果：wuqiao serve 从别的目录启动时，所有工具（写章/回灌/伏笔/摘要）
 * 都作用在一本跟用户当前意图毫不相干的书上，而且**每一步都返回成功**。
 * 现在只保留"同目录或子目录"这一条安全的回退，其余情况显式报错——
 * 工具报错 AI 看得见，总比写错书看不见强。
 */
function projectDir() {
  /* 测试/脚本专用：设置 WUQIAO_BOOK_DIR 后只使用它，不读指针文件。
   *
   * current-book.json 指向应用当前打开的书，优先级高于 cwd。离线测试若不设
   * 该变量，且应用正开着某本书，写入会落到那本书上。测试一律：
   * WUQIAO_BOOK_DIR=<测试书目录>。
   */
  const forced = process.env.WUQIAO_BOOK_DIR
  if (forced) {
    if (looksLikeNovel(forced)) return path.resolve(forced)
    throw new Error('WUQIAO_BOOK_DIR 指向的不是一本书：' + forced)
  }

  /* 第二优先：当前工作目录本身就是一本书 → 就用它，别管指针。
   *
   * 为什么把 cwd 提到指针前面：应用的 serve cwd 固定是"书库根"，不是书目录，
   * 所以应用里不会命中这一条、行为不变；而离线脚本/测试一般是 cd 进某本书再跑，
   * 命中这一条就不会被指针拽到作者正开着的那本书上去（已经误伤过两次）。
   */
  try {
    if (looksLikeNovel(process.cwd())) return path.resolve(process.cwd())
  } catch { /* 忽略 */ }

  // 其次：WuQiao 写的「当前书」指针文件。
  //
  // 为什么加：换书原来要 kill serve 再重启（cwd 变了才能读到新书），
  // 而重启会打断正在跑的一轮、丢掉会话。改成：
  //   serve 的 cwd 固定 = 书库根目录（不随书变），
  //   换书时只写这一个文件（毫秒级），工具每次现读。
  //
  // 判据从严：文件里写的路径必须**真的像书**，否则忽略它继续走老逻辑
  // （不能因为指针文件写坏就悄悄落到别的书上去）。
  try {
    const cbinfo = JSON.parse(fs.readFileSync(path.join(require('os').homedir(), '.wuqiao', 'current-book.json'), 'utf-8'))
    const p = cbinfo?.path
    if (p && looksLikeNovel(p)) return path.resolve(p)
  } catch { /* 没有指针文件或读不了 → 走老逻辑 */ }

  // 其次：serve 的 cwd（cwd 固定成书库根时这条不命中，但保留给直接 cd 进书目录的场景）
  const cwd = process.cwd()
  if (looksLikeNovel(cwd)) return cwd

  // 新增：往上找最近的「像书」的祖先（最多 3 层）
  //
  //   为什么加：在书的**子目录**里跑工具很常见（章节内容/、小说资料/、
  //   或者用户在书里开了个终端 cd 进去了）。原来只认 cwd 本身 + recent 列表，
  //   子目录里一跑就读不到细纲/人物库（它们在上一级），而且 recent 里没这本书时直接报错。
  //
  //   安全前提：只有「真的像书」的祖先才返回（有 小说资料/ 或 章节内容/ 子目录），
  //   3 层以内找不到就继续走下面的 recent 兜底，再不行才报错。
  //   —— 不会因为往上找就落到一本不相干的书上（判据跟正常打开同一套）。
  try {
    let dir = cwd
    for (let i = 0; i < 3; i++) {
      const parent = path.dirname(dir)
      if (parent === dir) break // 到盘根了
      dir = parent
      if (looksLikeNovel(dir)) return dir
    }
  } catch { /* 往上找失败就继续 */ }

  // 迁移残留回退：只接受 recent 里【包含】cwd 的书（即 cwd 是那本书的子目录）。
  // 必须是子目录关系——否则 recent 里第一本书会被当成当前书，这是跨书写入的直接来源。
  try {
    const recent = JSON.parse(fs.readFileSync(path.join(require('os').homedir(), '.wuqiao', 'recent-projects.json'), 'utf-8'))
    for (const item of recent) {
      const p = item?.path
      if (!p || !looksLikeNovel(p)) continue
      const rel = path.relative(path.resolve(p), path.resolve(cwd))
      // rel 非空、不以 .. 开头 = cwd 在这本书里面
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return p
    }
  } catch { /* 无 recent 或不可读 */ }

  throw new Error(
    `找不到当前操作的小说目录（cwd=${cwd} 既不是书目录，也不是任何一本已打开书的子目录）。\n`
    + `为了避免把章节写进别的书，这里直接报错而不是猜一本。\n`
    + `请在 WuQiao 里先打开要写的那本书，再让助手动手。`
  )
}
/**
 * 书源库：**下载好的整本书**与**榜单快照**放这儿，拆书 / 扫榜直接取。
 *
 * 为什么要有库，而不是每次让作者找文件：
 *   拆书、扫榜是反复动作（每开一本新书都要看榜、看对标）。素材得待在一个固定地方，
 *   工具按书名就能找到；靠每次弹文件对话框，等于把"资料管理"推给作者。
 *
 * 位置：`<书库根>/书源/参考书/`、`<书库根>/书源/榜单/`（跨书复用，不跟着某一本书走）。
 * 书库根从书路径反推：默认结构是 `<书库根>/小说/<书名>`，所以往上两级。
 */
function sourceDirs(kind) {
  const dir = projectDir()
  const out = [path.join(dir, kind === 'book' ? '参考书' : '扫榜')]
  try {
    const root = path.dirname(path.dirname(dir))
    out.push(path.join(root, '书源', kind === 'book' ? '参考书' : '榜单'))
  } catch { /* 反推失败就只认书内目录 */ }
  return out
}

/**
 * 把一个「路径 / 文件名 / 书名」解析成真实文件。
 *
 * 支持四种写法（作者不会记绝对路径）：
 *   ① 绝对路径　② 相对书目录　③ 相对书源库　④ 只写书名（不带扩展名，前缀匹配）
 * 返回 null 表示找不到 —— 调用方负责报错，并且要把「库里现在有什么」列出来。
 */
function resolveSourceFile(nameOrPath, kind) {
  const raw = String(nameOrPath || '').trim()
  if (!raw) return null
  if (path.isAbsolute(raw)) return fs.existsSync(raw) ? raw : null

  const tries = [path.join(projectDir(), raw), ...sourceDirs(kind).map(d => path.join(d, raw))]
  for (const p of tries) {
    try { if (fs.existsSync(p) && fs.statSync(p).isFile()) return p } catch { /* 下一个 */ }
  }

  const base = path.basename(raw).replace(/\.(txt|md)$/i, '')
  for (const d of sourceDirs(kind)) {
    try {
      const hit = fs.readdirSync(d).find(f => {
        const stem = f.replace(/\.(txt|md)$/i, '')
        return stem === base || stem.startsWith(base)
      })
      if (hit) return path.join(d, hit)
    } catch { /* 目录不存在就跳过 */ }
  }
  return null
}

/** 书源库里现有的文件（报错时列给作者看，别只说"文件不存在"） */
function listSources(kind) {
  const out = []
  for (const d of sourceDirs(kind)) {
    try {
      for (const f of fs.readdirSync(d)) {
        // 说明文件不是书源（和主进程 source-controller 的过滤保持一致）
        if (/\.(txt|md)$/i.test(f) && !/^(说明|书源说明|readme)/i.test(f)) out.push(f)
      }
    } catch { /* 跳过 */ }
  }
  return out
}

function novelInfoDir(dir = projectDir()) {
  return path.join(dir, '小说资料')
}
/**
 * 章节目录——三处兼容：
 * 有 章节内容/ 就用标准目录；没有但根目录直接躺着章节（旧书结构），就用根目录。
 * 写新章一律仍写进 章节内容/（saveChapter 自建），不往根目录里新增章节文件，
 * 免得把「老结构」越撑越大也越难迁。
 */
function chapterDir(dir = projectDir()) {
  const std = path.join(dir, '章节内容')
  if (fs.existsSync(std)) return std
  try {
    const legacy = fs.readdirSync(dir).some((f) => /^(?:新书)?第\d+章.*\.md$/.test(f))
    if (legacy) return dir
  } catch { /* 读不到就当没有 */ }
  return std
}

// ===== 3md 读写 =====
function readFileSafe(p) {
  try {
    const t = fs.readFileSync(p, 'utf-8')
    /* 去掉 UTF-8 BOM。Windows 记事本、不少编辑器默认带 BOM，
     * 而 BOM 会贴在文件最前面，`^## 第N章` 这种带 m 标志的行首锚点就匹配不上——
     * 表现是"细纲是空的"，写章被拦，人却明明看见文件里有内容。
     * 这里统一剥掉，所有 md 读取都受益。 */
    return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t
  } catch { return '' }
}
function writeFileSafe(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  /* 同目录临时文件 + rename。直接 writeFileSync 时进程被杀/断电会留下半截正文，
     而这几个文件（章节 / 世界观 / 人物库 / 章节摘要）都没有第二份真源。 */
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmp, content, 'utf-8')
    fs.renameSync(tmp, p)
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch { /* 清理失败忽略 */ }
    throw e
  }
}

/**
 * 写回前的严格读——防"读失败当空文件"这一类静默毁数据。
 *
 * readFileSafe 一律 catch 成 ''。对只读场景没问题，对"读完再整段改写"的回灌路径是灾难：
 * 文件被占用 / OneDrive 或微信同步锁 / 权限变动 → 读抛错 → 拿到空串 →
 * writebackCharacters 拿空串把所有角色当新人重写、upsertSummary 拿空串把整份章节摘要覆盖 →
 * 人物库/章节摘要当场清空，而且**返回成功**，AI 以为写回完了。
 * 这里区分三种情况：正常读、文件不存在（首次创建，正常）、读失败（必须中止写回）。
 */
function readForWriteback(p) {
  if (!fs.existsSync(p)) return { ok: true, text: '', missing: true }
  try {
    return { ok: true, text: fs.readFileSync(p, 'utf-8'), missing: false }
  } catch (e) {
    return { ok: false, text: '', missing: false, error: e }
  }
}

/**
 * 改账本之前先留一份底 —— `<书>/.wuqiao/backup/<文件名>-<时间戳>.bak`
 *
 * 为什么：章节摘要 / 时间线 / 世界观 / 人物库 / 伏笔这五份都在 `小说资料/` 下，
 * 没有第二份真源，也不在 git 里。销账（删章、重写）是"删内容"的动作，
 * 一旦删错就是永久丢失——正文有 `.backup/`，账本以前一份都没有。
 *
 * 备份失败不阻塞主流程（磁盘满时写不出备份，但也不能因此连正文都不写），
 * 返回 null 让调用方自己决定要不要提示。
 */
function backupInfoFile(file, dir = projectDir()) {
  try {
    if (!fs.existsSync(file)) return null
    const dst = path.join(dir, '.wuqiao', 'backup')
    fs.mkdirSync(dst, { recursive: true })
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const uniq = Math.random().toString(36).slice(2, 6)
    const target = path.join(dst, `${path.basename(file)}-${ts}-${uniq}.bak`)
    fs.copyFileSync(file, target)
    return target
  } catch {
    return null
  }
}

/**
 * 章节摘要里「第 N 章」那一节的边界 —— 摘要的读、写、销账共用这一份判据。
 *
 * 以前 upsertSummary 只认 `### 第N章`，retractChapterState 认 `#{1,4} 第N章`：
 * 同一份文件两套口径，`## 第N章` 那种写法在 upsert 眼里"不存在" →
 * 重写一章会追加出第二块，而不是替换。这里统一成"任何级别标题 + 章号"。
 */
function summaryBlockRe(n) {
  return new RegExp('^#{1,4}\\s*第' + Number(n) + '章[^\\n]*\\n[\\s\\S]*?(?=^#{1,4}\\s*第\\d+章|(?![\\s\\S]))', 'm')
}

/** 读 3md（世界观/人物库/章节摘要） */
function read3md(dir = projectDir()) {
  const base = novelInfoDir(dir)
  return {
    worldbuilding: readFileSafe(path.join(base, '世界观.md')),
    characters: readFileSafe(path.join(base, '人物库.md')),
    summary: readFileSafe(path.join(base, '章节摘要.md')),
  }
}

// ===== 伏笔档案（Phase B 伏笔管理 =====
/** 伏笔文件路径 */
function foreshadowFile(dir = projectDir()) {
  return path.join(novelInfoDir(dir), '伏笔.md')
}
/**
 * 读全部伏笔（解析成结构数组）
 *
 * 重写（前一版用一条大正则，结果在自己书的数据上就错了）：
 *   大正则里的 `(.+?)` 是懒惰的，而后面几组全是可选的 → 引擎走最省路径，
 *   于是在「（埋设第1章→计划回收第?章）」这种**回收章未知**的行上，
 *   name 把整段括号吞了进去、章号却是 null（实测本书 5 条伏笔全是这样）。
 *   现在拆成三步：状态标记 / 章号 / 去掉括注后的名字。哪个环节缺失都不影响其他环节。
 *   回收章写成「?」是作家自己的用法（还没定），必须当成"待定"而不是解析失败。
 */
function readForeshadows(dir = projectDir()) {
  const content = readFileSafe(foreshadowFile(dir))
  const list = []

  // 兼容第二种格式：竖线表
  //
  //   实测一本老稿的 伏笔.md 是**手工录的竖线格式**：
  //     1｜某条伏笔（谁替谁死）｜第1章｜第30章（半）+卷五（全）｜线索原文｜未埋
  //   而这里原来只认 `- [ ] 名字（埋设第N章…）`（addForeshadow 写的那种）。
  //   结果：10 条伏笔一条都读不出来 →
  //     · 助手调 novel_read_state 看到"伏笔总数 0"
  //     · checkForeshadows 说"没有该回收的"
  //     · AGENTS.md 里「到回收章必点破并 recycle」这条规矩**从来没生效过**
  //   修法：竖线格式也解析。字段顺序：
  //     编号｜伏笔名｜埋设章｜计划回收章｜内容与回收要点｜状态
  //   章号从「第N章」里抠数字；「卷三」「卷五」这种卷级单位取不到数字 → recycleAt 为 null
  //   （宁可 null 也不要瞎猜一个章号）。状态栏含「回收/已收/已清」算 done。
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue

    // ── 格式 A：竖线表 ──
    if (trimmed.includes('｜') && /^\d+\s*｜/.test(trimmed)) {
      const cells = trimmed.split('｜').map((s) => s.trim())
      if (cells.length < 3) continue
      const name = cells[1]
      if (!name) continue
      const plantedCell = cells[2] || ''
      const recycleCell = cells[3] || ''
      const statusCell = cells[cells.length - 1] || ''
      const numOf = (s) => {
        const m = String(s).match(/第\s*(\d+)\s*章/)
        return m ? Number(m[1]) : null
      }
      // 弧长自动推断（避免把跨卷伏笔误判成当前章阻断）
      //
      //   设计时考虑过一种常见误报：把跨卷伏笔当成当前章必须回收，
      //   或抹平短弧与长弧的差异，直接判成硬失败。
      //
      //   我们的现状：伏笔表只有「埋设章｜回收章｜状态」三栏，
      //   而回收章写的是「第30章（半）+卷五（全）」「卷一中段证实」这种跨卷表述。
      //   原来 numOf() 只抠出「30」，就把这条当成「第 30 章必须收」的短弧，
      //   于是第 150 章时报「超期」——可人家本来就写着「卷五才全收」。
      //
      //   修法：不改用户的数据（不能在伏笔表里加栏位让人重填），
      //   而是从回收章的**原文表述**推断弧长：
      //     · 出现「卷一…卷五」     → long_arc
      //     · 出现「（半）」「（全）」 → long_arc（说明分多次收）
      //     · 出现多个「第N章」      → long_arc
      //     · 只有一个章号           → short_arc
      const arcOf = (cell) => {
        const s = String(cell)
        if (/卷[一二三四五六七八九十]|卷\s*\d/.test(s)) return 'long_arc'
        if (/（半）|（全）|\(半\)|\(全\)/.test(s)) return 'long_arc'
        const chHits = s.match(/第\s*\d+\s*章/g)
        if (chHits && chHits.length > 1) return 'long_arc'
        return 'short_arc'
      }
      const arc = arcOf(recycleCell)
      list.push({
        line,
        done: /回收|已收|已清|已完成/.test(statusCell),
        name,
        plantedAt: numOf(plantedCell),
        recycleAt: numOf(recycleCell),
        status: statusCell,
        format: 'table',
        arc,
        recycleText: recycleCell,
        blocking: arc === 'long_arc' ? 'deferrable' : 'immediate',
      })
      continue
    }

    // ── 格式 B：复选框（addForeshadow 写的）──
    const state = line.match(/^-\s*\[( |x|X)\]/)
    if (!state) continue
    // 章号：任一处出现就取；`回收第?章` 的 ? 表示待定 → null
    const planted = line.match(/埋设第\s*(\d+)\s*章/)
    const recycle = line.match(/回收第\s*(\d*)\s*章/)
    // 名字：去掉「（埋设第…）」整段括号注记，去掉尾巴上的「埋设第…」从句，
    //      再在第一个冒号处截断——冒号后面是内容描述，不是名字。
    const name = line
      .replace(state[0], '')
      .replace(/[（(]\s*埋设第[^）)]*[）)]?/g, '')
      .replace(/埋设第[^\s：:）)]*.*$/, '')
      .replace(/[（(]\s*[）)]/g, '')              // 剥括注后可能留下空括号（嵌套写法）
      .split(/[：:]/)[0]
      .trim()
    if (!name) continue
    list.push({
      line,
      done: /[xX]/.test(state[1]),
      name,
      plantedAt: planted ? Number(planted[1]) : null,
      recycleAt: recycle && recycle[1] ? Number(recycle[1]) : null,
      format: 'checkbox',
    })
  }
  return list
}
/** 登记伏笔（0 LLM——纯文件追加）——去重：同名且同埋设章已登记则跳过（重写后回灌防重复登记；
 *  不区分 [ ]/[x] 状态——已回收的伏笔重写后也不会重复登记）。返回登记的行，重复则返回 '' */
function addForeshadow(name, content, plantedAt, recycleAt, dir = projectDir()) {
  const file = foreshadowFile(dir)
  const existing = readFileSafe(file)
  if (existing.includes(`${name}（埋设第${plantedAt}章`)) return ''  // 同章同名已存在——跳过
  /* 同一个伏笔换个写法再埋一次，会把档案撑成两套名字：
     实测第 2 章模型把「没编号的铜钥匙」写成了「铜钥匙（埋设第2章）」，
     于是「本章该回收」里挂着的旧条目永远收不掉，新条目又永远不到期。
     判据用「名字核心」——去掉括注、引号与"没编号的"这类修饰词后相等，
     且旧条目尚未回收，就不重复建条目。 */
  const core = foreshadowCore(name)
  if (core) {
    const dup = existing.split('\n').some((line) => {
      const t = line.trim()
      /* 竖线表也可以由作者手录（parse 支持它），去重不能只认复选框——
         批量补录/二次登记时表格行会被当成"新伏笔"继续追加。 */
      if (/^\d+\s*｜/.test(t)) {
        const cells = t.split('｜').map((s) => s.trim())
        const tableName = cells[1] || ''
        const status = cells[cells.length - 1] || ''
        return !!tableName
          && foreshadowCore(tableName) === core
          && !/回收|已收|已清|已完成/.test(status)
      }
      const m = /^-\s*\[\s*\]\s*(.*?)（埋设第/.exec(t)
      return !!m && foreshadowCore(m[1]) === core
    })
    if (dup) return ''
  }
  const header = existing.trim() ? '' : '# 伏笔档案\n\n'
  const line = `- [ ] ${name}（埋设第${plantedAt}章→计划回收第${recycleAt || '?'}章）：${content}`
  writeFileSafe(file, header + existing.trimEnd() + (existing.trim() ? '\n' : '') + line + '\n')
  return line
}

/** 伏笔名归一：去掉括注、引号与常见修饰前缀，用于判断"是不是同一个伏笔" */
function foreshadowCore(name) {
  return String(name || '')
    .replace(/（[^）]*）/g, '')
    .replace(/[“”"'《》「」]/g, '')
    .replace(/^(?:那个|这把|这条|那句|没编号的|最后一回的)/, '')
    .trim()
}

/**
 * 到期伏笔的确定性回收（不依赖模型自述）。
 *
 * 结算表里的 `recycledForeshadows` 要求模型自己声明白回收了哪条，
 * 实测 deepseek-flash 写第 2 章时正文照做了（用铜钥匙开了地下一层的门），
 * 结算表却一条回收都没写——结果「本章该回收」清单里的伏笔永远停在 [ ]，
 * 下一次写章又被塞回提示词，反复提醒一件已经做完的事。
 * 这里的判据克制到只有两条同时成立才动手：①该伏笔已到期；②本章正文出现它的核心词。
 * 幂等：已经是 [x] 的 recycleForeshadow 返回 0，不会重复计数。
 */
function autoRecycleDue(currentChapter, text, dir = projectDir()) {
  const body = String(text || '')
  let due = []
  try { due = checkForeshadows(currentChapter, dir).due || [] } catch { return [] }
  const marked = []
  for (const f of due) {
    /* 长弧（跨卷线）不自动封账：它的回收章写着「第30章（半）+卷五（全）」，
       中段任何一句提到核心词都不代表兑现。长弧交给 checkForeshadows 的
       longArcDue「只提示不催」，由结算表或作者确认。 */
    if (f.arc === 'long_arc') continue
    const core = foreshadowCore(f.name)
    /* 1~2 字的核心词不做自动回收：中文没有词边界，「钥匙」会命中「钥匙扣」，
       这不是"正文照做了"而是恰好用了同一个字。短词只提示，交给结算表。 */
    if (!core || core.length < 3) continue
    if (!body.includes(core)) continue
    if (recycleForeshadow(f.name, dir) > 0) marked.push(f.name)
  }
  return marked
}
/** 标记伏笔回收（按行匹配名字）——修复:replace 回调返回整个匹配(all)
 *  旧实现返回 prefix 导致伏笔名被吞(`- [x] （埋设...`名字丢失);现在 [ ]→[x] 且保留名字
 *  补全局标志：原来没有 g，一个伏笔在第 5、40 章各埋一次（addForeshadow
 *  按 name+埋设章去重，允许同名不同章）时，回收第 40 章只会标掉第 5 章那条，
 *  第 40 章那条永远停在 [ ]。返回标记了几条，调用方也能如实回报。 */
function recycleForeshadow(name, dir = projectDir()) {
  const file = foreshadowFile(dir)
  const content = readFileSafe(file)
  if (!content) return 0
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let marked = 0

  // 兼容竖线表格式：状态栏是最后一格（未埋/已埋/已回收）
  // 竖线表必须单独处理——它不是 `- [ ]` 勾选框，按勾选框匹配会一行都标不上。
  const lines = content.split('\n')
  const updatedLines = lines.map((line) => {
    const t = line.trim()
    // 格式 A：竖线表
    if (t.includes('｜') && /^\d+\s*｜/.test(t)) {
      const cells = t.split('｜').map((s) => s.trim())
      if (cells.length >= 3 && cells[1] === name) {
        const last = cells.length - 1
        if (!/回收|已收|已清|已完成/.test(cells[last])) {
          cells[last] = '已回收'
          marked++
          return cells.join('｜')
        }
      }
      return line
    }
    // 格式 B：复选框
    if (new RegExp(`^-\\s*\\[ \\]\\s*${esc}`).test(t)) {
      marked++
      return line.replace('[ ]', '[x]')
    }
    return line
  })

  if (marked === 0) return 0
  writeFileSafe(file, updatedLines.join('\n'))
  return marked
}
/** 检查该回收的伏笔（计划回收章 ≤ 当前章且未回收；超期未回收） */
function checkForeshadows(currentChapter, dir = projectDir()) {
  const list = readForeshadows(dir)
  // 长弧伏笔不升级为「超期」（避免一个真实误报）
  //
  //   判断口径：回收逾期更适合当成章节级提醒或质量债，
  //   不足以单独证明全书计划失配；短弧和长弧也不该用同一把尺子。
  //
  //   我们的实测：第 150 章时 10 条伏笔报「该收 2 · 超期 2」，其中
  //     · 死亡存根（谁替他死）  回收写作「第30章（半）+卷五（全）」  → 长弧，卷五才全收
  //     · 印章刻字【代位受领】  回收写作「第30章」                    → 短弧，真超期
  //   第一条被当成超期，是误报——它自己就写着要跨到卷五。
  //
  //   改法：
  //     · due     = 该收了（短弧 + 长弧都算，只提示）
  //     · overdue = 真超期（**只算 short_arc**；long_arc 不进这一栏，改放进 longArcDue）
  const isLong = (f) => f.arc === 'long_arc'
  const due = list.filter((f) => !f.done && f.recycleAt && f.recycleAt <= currentChapter)
  const overdue = list.filter((f) => !f.done && f.recycleAt && f.recycleAt < currentChapter && !isLong(f))
  const longArcDue = list.filter((f) => !f.done && f.recycleAt && f.recycleAt < currentChapter && isLong(f))
  const open = list.filter((f) => !f.done)
  /* 回收章未知的条目（结算表里 recycleChapter 传 0 / 没填时就是这种）。
     它们永远不会进 due/overdue，等于脱离了提醒系统——必须单独列出来，
     否则「计划回收第?章」会一直挂在档案里没人管。 */
  const undated = open.filter((f) => !f.recycleAt)
  return { due, overdue, longArcDue, open, undated, count: list.length }
}

// ===== 自动回灌 + 时间线（P0 确定性加固 =====
/** 时间线文件路径（小说资料/时间线.jsonl——追加式事件日志） */
function timelineFile(dir = projectDir()) {
  return path.join(novelInfoDir(dir), '时间线.jsonl')
}
/** 追加时间线事件（JSONL 一行）——去重：同章同类型同实体已存在则跳过（重写后回灌重新执行防重复追加）
 *  实体非空按 chapter+type+entity 判重；实体为空（纯事件）退化为 chapter+type+change（内容不同的事件都保留）
 *  返回 true=已追加，false=命中重复跳过 */
function appendTimeline(entry, dir = projectDir()) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry })
  const file = timelineFile(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  /* 去重判据：chapter + type + change（+ entity）全同才算重复。
   *
   * 性能：一次写章的自动回灌会 append 十几条，而每一条以前都要把整个
   *   `时间线.jsonl` 重新解析一遍（真书已到 410KB / 2,463 行）→ 一次回灌
   *   十几次全量解析，且随书长线性恶化。
   *   现在按文件路径缓存已解析的条目，同一个进程里（= 同一次工具调用）
   *   只全量读一次，后续追加直接走内存。文件被别的进程改过时以 mtime 为准失效。
   */
  const st = safeStat(file)
  let cache = timelineCache.get(file)
  if (!cache || !st || cache.mtimeMs !== st.mtimeMs || cache.size !== st.size) {
    cache = { mtimeMs: st ? st.mtimeMs : 0, size: st ? st.size : 0, events: readTimeline(dir) }
    timelineCache.set(file, cache)
  }

  const dup = cache.events.some((e) => {
    if (e.chapter !== Number(entry.chapter) || e.type !== entry.type) return false
    if (String(e.change || '') !== String(entry.change || '')) return false
    if (entry.entity) return e.entity === entry.entity
    return true
  })
  if (dup) return false
  fs.appendFileSync(file, line + '\n', 'utf-8')
  cache.events.push({ ts: new Date().toISOString(), ...entry })
  const after = safeStat(file)
  if (after) { cache.mtimeMs = after.mtimeMs; cache.size = after.size }
  return true
}

/** 时间线解析缓存：path → { mtimeMs, size, events }（一次工具调用内复用） */
const timelineCache = new Map()

function safeStat(file) {
  try { return fs.statSync(file) } catch { return null }
}
/** 读时间线全部事件 */
function readTimeline(dir = projectDir()) {
  const content = readFileSafe(timelineFile(dir))
  const events = []
  for (const line of content.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { events.push(JSON.parse(t)) } catch { /* 跳过坏行 */ }
  }
  return events
}
/** 幂等：第 N 章是否已回灌（时间线里有 chapter=N 且 type=reflow 标记） */
function hasChapterReflow(chapter, dir = projectDir()) {
  return readTimeline(dir).some((e) => e.chapter === Number(chapter) && e.type === 'reflow')
}
/** 标记第 N 章已回灌 */
function markChapterReflow(chapter, dir = projectDir()) {
  appendTimeline({ chapter: Number(chapter), type: 'reflow', entity: '', change: '章节回灌完成' }, dir)
}
/** 清除第 N 章回灌标记（重写章节时调用——让回灌重新执行，状态文件更新为新版） */
function clearChapterReflow(chapter, dir = projectDir()) {
  const file = timelineFile(dir)
  const content = readFileSafe(file)
  if (!content.trim()) return
  const kept = content.split('\n').filter((l) => {
    const t = l.trim()
    if (!t) return false
    try {
      const e = JSON.parse(t)
      return !(e.chapter === Number(chapter) && e.type === 'reflow')
    } catch { return true }
  })
  writeFileSafe(file, kept.join('\n') + (kept.length ? '\n' : ''))
}

/**
 * 清除第 N 章在时间线里的**全部**记录（不只是 reflow 标记）
 *
 * 为什么需要它：
 *   clearChapterReflow 只删 type='reflow' 那一行，
 *   event / char_state / knowledge / foreshadow 会原样留着。
 *   于是重写后回灌时，新内容追加、旧内容还在，同一章两套说法并存。
 *   查询"第N章时谁知道什么"会拿到互相矛盾的两条。
 *
 *   修法：重写前把该章所有条目清空，再让回灌写新的。
 *   代价：如果回灌失败，这一章的状态记录就空了 ——
 *        但空着比留着旧版好：空着能被发现，旧版会被当成真的用。
 *
 * @returns 删掉的条目数（没删到返回 0）
 */
function clearChapterEntries(chapter, dir = projectDir()) {
  const file = timelineFile(dir)
  const content = readFileSafe(file)
  if (!content.trim()) return 0
  let removed = 0
  const kept = content.split('\n').filter((l) => {
    const t = l.trim()
    if (!t) return false
    try {
      const e = JSON.parse(t)
      if (e.chapter === Number(chapter)) {
        removed++
        return false
      }
      return true
    } catch {
      return true
    }
  })
  if (removed > 0) writeFileSafe(file, kept.join('\n') + (kept.length ? '\n' : ''))
  return removed
}

/** 回灌会改到的账本文件（正文以外）。顺序即回执里的展示顺序。 */
const STATE_FILES = ['章节摘要.md', '时间线.jsonl', '伏笔.md', '人物库.md', '世界观.md']

/**
 * 给整份账本拍快照 —— 回灌失败时**逐份**回滚，而不是只回滚时间线。
 *
 * 为什么：六型写回（正文/摘要/时间线/伏笔/人物/世界观）分散在六个文件里，
 * 没有跨文件事务。以前失败只恢复时间线快照，已提交的人物库/世界观/伏笔留在新值，
 * 而回执却说"状态是旧值"——用户看到的和实际发生的相反，比全失败更糟：
 * 没人知道哪一半生效了。
 *
 * 快照在内存里（五份 md 也就几百 KB），不落盘：回滚只在同一进程内、同一次调用里要。
 * 读失败的文件带 `ok:false` 出去，回滚时跳过并如实报告 —— 拿空串当快照回滚
 * 等于把账本清空，那是比不回滚更重的事故。
 *
 * 为什么不是"真事务"（六个 helper 改成只算不写、统一提交）：
 *   那要动 writebackCharacters / writebackWorld / addForeshadow / appendTimeline /
 *   upsertSummary / saveChapter 六条写入链，回归面覆盖整本书的写章流程。
 *   快照回滚是**等价效果**、最小改动面：要么旧账完好，要么新账齐全，不会半新半旧。
 *
 * @returns {Array<{name:string,file:string,content:string,existed:boolean,ok:boolean}>}
 */
function snapshotStateFiles(dir = projectDir()) {
  return STATE_FILES.map((name) => {
    const file = path.join(novelInfoDir(dir), name)
    let content = ''
    let ok = true
    /* existed 必须按「文件在不在」判，不能看内容长度：
       0 字节的占位账本（作者建过、还没写内容）以前会被记成从未存在，
       回滚时 unlinkSync 把这个文件删掉——快照本来是为了不丢东西。 */
    let existed = false
    try {
      content = fs.readFileSync(file, 'utf8')
      existed = true
    } catch (e) {
      if (!e || e.code !== 'ENOENT') ok = false
      existed = false
    }
    return { name, file, content, existed, ok }
  })
}

/**
 * 按快照逐份写回。
 * @returns {{restored:string[], failed:string[]}} 已回滚 / 回滚失败（含快照本身读失败的）文件名
 */
function restoreStateFiles(snapshot) {
  const restored = []
  const failed = []
  for (const s of snapshot || []) {
    if (!s || !s.ok) { failed.push(s ? s.name : '未知文件'); continue }
    try {
      if (s.existed) writeFileSafe(s.file, s.content)
      else { try { fs.unlinkSync(s.file) } catch { /* 本来就不存在 */ } }
      restored.push(s.name)
    } catch {
      failed.push(s.name)
    }
  }
  return { restored, failed }
}

/** 回灌失败标记文件：<书>/.wuqiao/reflow-failed.json */
function reflowFailureFile(dir = projectDir()) {
  return path.join(dir, '.wuqiao', 'reflow-failed.json')
}

/** 读失败标记文件。解析不了先原样备份再给空 map——空 map 覆盖会抹掉别章的标记 */
function readReflowMap(file) {
  const raw = readFileSafe(file)
  if (!raw.trim()) return { ok: true, map: {} }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, map: parsed }
    throw new Error('内容不是对象')
  } catch (e) {
    const bak = `${file}.corrupt-${Date.now()}.json`
    try {
      fs.copyFileSync(file, bak)
      console.error(`[novel-core] ${path.basename(file)} 解析失败，已原样备份到 ${bak}：${e instanceof Error ? e.message : String(e)}`)
    } catch {
      console.error('[novel-core] 回灌失败标记解析失败且备份失败，本次不改动该文件')
    }
    return { ok: false, map: {} }
  }
}

/** 记录某章回灌失败（merge 写，不覆盖别章） */
function markReflowFailed(chapter, reason, dir = projectDir()) {
  const file = reflowFailureFile(dir)
  const { map } = readReflowMap(file)
  map[String(chapter)] = {
    reason: String(reason || '').slice(0, 300),
    ts: new Date().toISOString(),
  }
  try { writeFileSafe(file, JSON.stringify(map, null, 2) + '\n') }
  catch (e) { console.error('[novel-core] 写回灌失败标记失败:', e instanceof Error ? e.message : String(e)) }
}

/** 清除某章的失败标记（回灌成功时调用） */
function clearReflowFailed(chapter, dir = projectDir()) {
  const file = reflowFailureFile(dir)
  const { ok, map } = readReflowMap(file)
  if (!ok) return
  if (!map[String(chapter)]) return
  delete map[String(chapter)]
  try {
    writeFileSafe(file, Object.keys(map).length ? JSON.stringify(map, null, 2) + '\n' : '')
  } catch { /* 标记清理失败不影响写章 */ }
}

/** 读全部失败标记：{ [章号]: {reason, ts} } */
function readReflowFailures(dir = projectDir()) {
  return readReflowMap(reflowFailureFile(dir)).map
}

/** 章节摘要 upsert（已有该章摘要则替换——重写章节时防重复追加）
 *
 * 原来这里和 retractChapterState 各写了一套「这一章在哪」的正则，
 *   upsert 只认 `### 第N章`、retract 认 `#{1,4} 第N章`。口径分叉的后果是：
 *   `## 第N章` 写法的摘要，重写时 upsert 找不到 → 追加第二块 →
 *   模型读到两份互相冲突的摘要。现在两边共用 summaryBlockRe。
 *   同时 appendSummary（纯追加）被并进来：它和这里的"不存在就追加"行为完全一样，
 *   留着就是第二份会分叉的实现。 */
function upsertSummary(number, summary, dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '章节摘要.md')
  // 读失败就中止（原来 readFileSafe 返空串 → 整份章节摘要被覆盖成只剩这一章）
  const r = readForWriteback(file)
  if (!r.ok) {
    console.error(`[novel-core] 读章节摘要失败（${r.error && r.error.code}），本次 upsert 已中止：${file}`)
    return false
  }
  const existing = r.text
  const re = summaryBlockRe(number)
  const text = `### 第${number}章\n${summary}\n`
  const updated = re.test(existing)
    ? existing.replace(re, text.trimEnd() + '\n')
    : `${existing.replace(/\s+$/, '')}\n\n${text}`
  if (updated === existing) return true
  backupInfoFile(file, dir)
  writeFileSafe(file, updated)
  return true
}

/** 自动写回：人物库.md（角色小节末尾追加状态行 / 新角色追加小节）——高置信回灌用
 *  按行定位小节（## 名 开头 → 下一个 ## 或 EOF）——比正则更稳，幂等（小节内已有该行则跳过） */
function writebackCharacters(updates, chapter, dir = projectDir()) {
  if (!updates || updates.length === 0) return 0
  const file = path.join(novelInfoDir(dir), '人物库.md')

  // 重写旧章保护（助手提的第一个洞，已核实属实）
  //
  //   问题：人物库只维护「- 当前状态：xxx」一行（单行覆盖，为了防膨胀改的）。
  //   重写第 100 章时，回灌会把这一行覆盖成"第 100 章结束时的样子"，
  //   而 101-150 章写下的状态直接被顶掉 —— 库里从此显示一个早就过时的状态，
  //   而且没有任何提示，下一章注入 prompt 时还会把它当真。
  //
  //   修法：查时间线里已经回灌到第几章（max reflow）。本章比那个数小 = 在重写旧章，
  //        这时**跳过对"当前状态"的覆盖**（历史状态照样进时间线 char_state，信息不丢），
  //        只把警告打到日志。
  //        · 写最近一章（正常续写）：本章号 >= 已回灌最大值 → 照常覆盖
  //        · 重写第 100 章而后面有 150：100 < 150 → 不覆盖，保住最新状态
  try {
    const reflowedMax = readTimeline(dir)
      .filter((e) => e.type === 'reflow' && Number(e.chapter) !== Number(chapter))
      .reduce((m, e) => Math.max(m, Number(e.chapter) || 0), 0)
    if (reflowedMax > Number(chapter)) {
      console.warn(
        `[novel-core] 跳过人物库「当前状态」写回：第${chapter}章是重写，而时间线已回灌到第${reflowedMax}章。` +
          `若在此覆盖，第${Number(chapter) + 1}-${reflowedMax}章的状态会被顶掉。` +
          `历史状态仍记入时间线（char_state），人物库保留最新一份。`,
      )
      return 0
    }
  } catch {
    /* 查不了时间线就当正常续写，不因此中止写回 */
  }

  // 读失败就中止。若当成空串继续，所有角色会被视为新人重写，人物库会被清空。
  const r = readForWriteback(file)
  if (!r.ok) {
    console.error(`[novel-core] 读人物库失败（${r.error && r.error.code}），本次写回已中止：${file}`)
    return 0
  }
  let content = r.text
  let count = 0
  for (const u of updates) {
    const name = (u.name || '').trim()
    if (!name) continue
    // 挡 undefined：原来直接 `- 当前状态：${u.change}`，
    //   模型在结算表里漏了 change 字段时就把字符串 "undefined" 原样写进人物库。
    //   实测他的人物库.md 里已经留了一行 `- 当前状态：undefined`——
    //   以后每章注入都会把这句话喂回给模型当"当前状态"，越滚越脏。
    //   change 缺失/为空的条目整条跳过（不写、也不新建角色小节）。
    const change = typeof u.change === 'string' ? u.change.trim() : ''
    if (!change || /^(undefined|null|待定|无|none|unknown)$/i.test(change)) {
      console.warn(`[novel-core] 跳过「${name}」的状态写回：change 字段无效（${JSON.stringify(u.change)}）`)
      continue
    }
    const info = typeof u.info === 'string' ? u.info.trim() : ''
    // 状态不堆叠：人物库只维护"当前状态"一行（覆盖更新）——历史状态进时间线.jsonl（appendTimeline char_state）
    //   旧实现每章追加 "- 第N章 状态：xxx" 行 → 30章后角色堆 30 行、模型要找最新一行 → 状态漂移+人物库膨胀
    const stateLine = `- 当前状态：${change}`
    const lines = content.split('\n')
    /* 小节定位：先精确、再唯一前缀。
       前缀匹配是为了兼容「沈渡（主角）」这种带括注的标题，但纯 startsWith 会
       让短名落到长名小节上：人物库同时有「林舟」和「林」时，写回「林」的
       状态会先命中「林舟」。所以：
         ① 去掉括注后的标题 === name → 就是它；
         ② 否则只有「唯一一个」以 name 开头的标题才认；
         ③ 多个候选（互为前缀）→ 不写，返回歧义计数由调用方提示作者确认。 */
    const headings = lines.map((l, i) => ({ i, text: l }))
      .filter(x => x.text.startsWith('## '))
      .map(x => ({ i: x.i, bare: x.text.slice(3).replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim() }))
    let start = headings.find(h => h.bare === name)?.i ?? -1
    let ambiguous = false
    if (start < 0) {
      const prefixed = headings.filter(h => h.bare.startsWith(name))
      if (prefixed.length === 1) start = prefixed[0].i
      else if (prefixed.length > 1) ambiguous = true
    }
    if (ambiguous) {
      console.warn(`[novel-core] 人物库小节歧义：「${name}」同时匹配 ${headings.filter(h => h.bare.startsWith(name)).map(h => h.bare).join('、')}，本次不写回`)
    } else if (start >= 0) {
      // 已有角色：小节内覆盖"当前状态"行 + 清理旧历史状态行（历史已在时间线——防膨胀）
      let end = lines.length
      for (let i = start + 1; i < lines.length; i++) {
        if (lines[i].startsWith('## ')) { end = i; break }
      }
      const section = lines.slice(start, end)
      // 粗体兼容+去重根治（用户实测:人物库周野"当前状态"重复——初始模板写 "- **当前状态**："（粗体），
      //   旧匹配只认 "- 当前状态"（无粗体）→ 格式不匹配 → 回灌追加新行而非覆盖 → 重复。
      //   权威（OpenAI agents 状态管理）:Consolidation dedupe + conflict resolution——状态只维护最新一行，
      //   多行重复合并（覆盖第一个，其余删除——历史已入时间线）
      const stateIdxs = section.map((l, i) => (l.trim().match(/^- \**当前状态\**/) ? i : -1)).filter((i) => i >= 0)
      if (stateIdxs.length > 0) {
        const first = stateIdxs[0]
        if (section[first].trim() !== stateLine.trim()) { section[first] = stateLine; count++ }
        for (let k = stateIdxs.length - 1; k >= 1; k--) { section.splice(stateIdxs[k], 1); count++ }
      } else {
        section.push(stateLine)
        count++
      }
      // 清理旧历史状态行（- 第N章 状态：）——历史已由 appendTimeline char_state 记录
      const cleaned = section.filter((l) => !/^- 第\d+章 状态：/.test(l.trim()))
      if (cleaned.length !== section.length) count++
      const updated = [...lines.slice(0, start), ...cleaned, ...lines.slice(end)]
      content = updated.join('\n')
    } else {
      // 新角色：追加小节（带当前状态行）
      const positioning = info || change
      content = content.trimEnd() + `\n\n## ${name}\n- 定位：${positioning}\n${stateLine}\n- 第${chapter}章 登场\n`
      count++
    }
  }
  if (count > 0) writeFileSafe(file, content)
  return count
}

/** 自动写回：世界观.md（世界状态更新小节）——高置信回灌用
 *  幂等从标题级改为条目级：不再\"该章标题已存在就整节跳过\"（旧实现会把重写后的新设定静默丢弃）。
 *  条目身份 = type：该章小节内已有同 type 条目 → 更新该行（替换新 content）；无该 type → 新增一行。返回写回条数 */
function writebackWorld(entries, chapter, dir = projectDir()) {
  if (!entries || entries.length === 0) return 0
  const file = path.join(novelInfoDir(dir), '世界观.md')
  // 读失败就中止（同上：空串基址会把世界观整份重写掉）
  const rw = readForWriteback(file)
  if (!rw.ok) {
    console.error(`[novel-core] 读世界观失败（${rw.error && rw.error.code}），本次写回已中止：${file}`)
    return 0
  }
  const content = rw.text
  const title = `## 世界状态更新（第${chapter}章）`
  const lines = content.split('\n')
  // 定位该章小节（## 世界状态更新（第N章） → 下一个 ## 或 EOF）
  let secStart = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith(title)) { secStart = i; break }
  }
  if (secStart < 0) {
    // 无该章小节——整节新增
    const section = `${title}\n${entries.map((e) => `- ${e.type || 'info'}：${e.content}`).join('\n')}\n`
    writeFileSafe(file, content.trimEnd() + '\n\n' + section)
    return entries.length
  }
  let secEnd = lines.length
  for (let i = secStart + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) { secEnd = i; break }
  }
  const secLines = lines.slice(secStart, secEnd)
  let count = 0
  for (const e of entries) {
    const type = e.type || 'info'
    const newLine = `- ${type}：${e.content}`
    /* 条目身份不能只看 type：同一章可以回灌两条 type=info（不同内容），
       按 startsWith('- info：') 定位会把前一条顶掉，设定悄悄少一条。
       只有"同 type 且同内容"才算同一条（重复回灌幂等），否则追加。 */
    const idx = secLines.findIndex((l) => l.trim() === newLine.trim())
    if (idx >= 0) continue
    secLines.push(newLine)
    count++
  }
  const updated = [...lines.slice(0, secStart), ...secLines, ...lines.slice(secEnd)]
  if (count > 0) writeFileSafe(file, updated.join('\n'))
  return count
}


/** 读 大纲.md（全书卷级结构） */
function readOutline(dir = projectDir()) {
  return readFileSafe(path.join(novelInfoDir(dir), '大纲.md'))
}

/**
 * 按章截取大纲：写手看不到尚未发生的剧情。
 *
 * 大纲.md 具体到章，伏笔总账还带回收章。整份交给模型，容易提前埋伏笔、
 * 提前回收，或在对话里点破后续情节。只给「本书是什么」的三段和当前卷：
 *   · 给：一句话高概念 / 核心引擎 / 力量体系 / 当前卷
 *   · 不给：后面几卷、伏笔总账（含「第30章一半/卷五全」这类未来信息）
 *
 * 卷的定位靠章号：从 `### 卷一·xxx（1-30章）` 这类标题里取区间。
 * 取不到卷标题时退回「固定三段 + 第一卷」，不退全文。
 *
 * @returns {{ text: string, volumeTitle: string|null, truncated: boolean }}
 */
function readOutlineForChapter(chapterNumber, dir = projectDir()) {
  const full = readOutline(dir)
  if (!full.trim()) return { text: '', volumeTitle: null, truncated: false }

  /* 没有小标题的大纲：只给开头一段（有界），**不整份返回**。
     整份返回等于把后面几卷的剧情直接喂给写手——这个函数的唯一职责就是拦这件事，
     兜底路径不该是唯一的例外。 */
  const leading = () => full.trim().split(/\n\s*\n/)[0].slice(0, 1200)

  const lines = full.split('\n')
  const heads = []
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,4})\s*(.+?)\s*$/)
    if (m) heads.push({ line: i, level: m[1].length, title: m[2] })
  }
  if (heads.length === 0) return { text: leading(), volumeTitle: null, truncated: true }

  const sectionOf = (title) => {
    const h = heads.find((x) => x.title === title)
    if (!h) return ''
    let end = lines.length
    for (const other of heads) {
      if (other.line > h.line) {
        end = other.line
        break
      }
    }
    return lines.slice(h.line, end).join('\n').trim()
  }

  // 定位当前卷：卷标题带「（N-M章）」区间且章号落在里面
  const ch = Number(chapterNumber)
  let currentVolume = null
  if (Number.isFinite(ch) && ch > 0) {
    for (const h of heads) {
      /* 区间写法兼容两种：`（1-30章）` 与 `（第1-30章）`。
         以前只认前一种，而上游模板（卷纲/细纲被复制进大纲）写的都是「第1-30章」——
         结果当前卷永远定位不到，一律退成第一卷。 */
      const range = h.title.match(/[（(]\s*第?\s*(\d+)\s*[-—~至]\s*(\d+)\s*章\s*[）)]/)
      if (!range) continue
      if (ch >= Number(range[1]) && ch <= Number(range[2])) {
        currentVolume = h
        break
      }
    }
  }

  // 固定的三段（本书是什么）
  const parts = []
  for (const t of ['一句话高概念', '力量体系']) {
    const sec = sectionOf(t)
    if (sec) parts.push(sec)
  }
  // 核心引擎：标题可能带括注，用前缀匹配
  const engineHead = heads.find((x) => x.title.includes('核心引擎'))
  if (engineHead) {
    let end = lines.length
    for (const other of heads) {
      if (other.line > engineHead.line) {
        end = other.line
        break
      }
    }
    parts.push(lines.slice(engineHead.line, end).join('\n').trim())
  }

  // 当前卷
  if (currentVolume) {
    parts.push(sectionOf(currentVolume.title))
  } else {
    /* 定位不到当前卷 → 只在「这一卷确实已经/正好从这个章号开始」时给第一卷。
       以前无条件给第一卷：第 3 章、全书只有「卷五（第121-150章）」时，
       等于把 121 章之后的剧情注入给第 3 章——退全文是拦住了，退"未来那一卷"照样透。 */
    const firstVolume = heads.find((h) => /卷[一二三四五六七八九十]|^第[一二三四五六七八九十]卷/.test(h.title))
    if (firstVolume) {
      const range = firstVolume.title.match(/[（(]\s*第?\s*(\d+)\s*[-—~至]\s*(\d+)\s*章\s*[)）]/)
      const startsAt = range ? Number(range[1]) : null
      if (startsAt === null || !Number.isFinite(ch) || ch <= 0 || startsAt <= ch) {
        parts.push(sectionOf(firstVolume.title))
      }
    }
  }

  const text = parts.filter(Boolean).join('\n\n')
  /* 三段一段都对不上（作者按别的结构写大纲）：给**第一个小标题那一节**，
     有界、且不含后面的分卷。以前这里 `return { text: full }`——正是
     「绝不退全文」自述被打脸的第二个口子。 */
  if (!text.trim()) {
    const first = heads[0]
    const firstSection = lines.slice(first.line, heads[1]?.line ?? lines.length).join('\n').trim()
    return { text: firstSection.slice(0, 2000) || leading(), volumeTitle: null, truncated: true }
  }

  return {
    text,
    volumeTitle: currentVolume ? currentVolume.title : null,
    truncated: true,
  }
}
/** 写 大纲.md */
function writeOutline(content, dir = projectDir()) {
  writeFileSafe(path.join(novelInfoDir(dir), '大纲.md'), content)
}
/** 读 细纲.md（每章一节） */
function readPlan(dir = projectDir()) {
  return readFileSafe(path.join(novelInfoDir(dir), '细纲.md'))
}
/** 写 细纲.md */
function writePlan(content, dir = projectDir()) {
  writeFileSafe(path.join(novelInfoDir(dir), '细纲.md'), content)
}
/**
 * findChapterHeading —— 细纲/框架章标题识别，**全仓库唯一一份判据**。
 *
 * 为什么只此一份：preflight / plan / context_slim / read_state / recheck 等工具
 * 早先各自抄了一份只认 `## 第N章` 的正则副本。两套口径一旦分叉，副本就会把
 * `## 5《验单》`、`**61《松山》**`、`## 97-102 …（框架）` 挡在外面——
 * 这正是两个已修老 bug（区间框架被上一章吞掉、纯章号写法报「没有细纲」）的同型缺口。
 * 现在所有「这一行是不是章标题」的判断都从这里走：工具一律调
 * findChapterHeading / parsePlanChapters / getChapterPlan，**不许再写自己的章标题正则**。
 *
 * 实测见过的五种写法：
 *   ① `## 第1章《夜班》` / `### 第4章` / `# 第 1 章 别回头`（「第 1 章」可带空格）
 *   ② `## 5《验单》`（纯章号 + 书名号，没有「第 N 章」三个字）
 *   ③ `**61《松山》✅…**`（加粗行内标题）
 *   ④ `## 97-102 案八《九岁那夜》（框架）`（多章区间框架：只作块边界，不登记单章）
 * 反例（不是章）：`## 1. 章节任务`、`## 人物关系`、`## 第一卷` 这类章内小标题 / 卷标题。
 *
 * 不认的后果：write_chapter 报「第1章没有细纲」，整条链路断在这里——
 *   实测一次真实建书：模型写 `# 第 1 章 别回头`，细纲文件 4205 字节存在，写章仍然被拒。
 *
 * @param {string} line 细纲里的一行
 * @returns {{ n:number|null, kind:'h'|'bold'|'range' } | null}
 *   n 为章号；区间框架 kind='range'、n=null（不对应任何单章）；不是标题返回 null。
 */
/** 中文数字 → 阿拉伯数字（一~九千九百九十九）。
 *  只服务章号：不处理「二百五」这类口语省写，也不接受「〇」。 */
function cnNumeralToArabic(text) {
  const s = String(text || '').trim()
  if (!s) return NaN
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  if (!/^[零一二两三四五六七八九十百千]+$/.test(s)) return NaN
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const units = { 十: 10, 百: 100, 千: 1000 }
  let total = 0
  let section = 0
  let number = 0
  for (const ch of s) {
    if (ch in digits) {
      number = digits[ch]
    } else {
      const unit = units[ch]
      if (number === 0) number = 1
      section += number * unit
      number = 0
    }
  }
  const n = section + number
  return n > 0 ? n : NaN
}

/** 章号 token（阿拉伯或中文）→ 数字；认不出返回 null */
const CHAPTER_NUM_TOKEN = '(\\d+|[零一二两三四五六七八九十百千]+)'
function chapterNumberOf(token) {
  const n = cnNumeralToArabic(token)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 从章节文件名抠章号：`第12章.md` / `新书第12章.md` / `第十二章_另一版.md` 都认 */
function chapterNumberFromName(name) {
  const m = String(name || '').match(new RegExp(`^(?:新书)?第${CHAPTER_NUM_TOKEN}章`))
  if (!m) return NaN
  const n = chapterNumberOf(m[1])
  return n == null ? NaN : n
}

function findChapterHeading(line) {
  const L = String(line || '')
  let m
  if ((m = L.match(new RegExp(`^#{1,4}\\s*第\\s*${CHAPTER_NUM_TOKEN}\\s*章`)))) {
    const n = chapterNumberOf(m[1])
    if (n != null) return { n, kind: 'h' }
  }
  if ((m = L.match(new RegExp(`^#{1,4}\\s*${CHAPTER_NUM_TOKEN}\\s*《`)))) {
    const n = chapterNumberOf(m[1])
    if (n != null) return { n, kind: 'h' }
  }
  if ((m = L.match(new RegExp(`^\\*\\*${CHAPTER_NUM_TOKEN}\\s*《`)))) {
    const n = chapterNumberOf(m[1])
    if (n != null) return { n, kind: 'bold' }
  }
  // ## 97-102 案八《九岁那夜》（框架）——「案八」这种统称夹在章号与书名号之间很常见，
  //   所以中间允许一小段非「《」的文字；不允许的话这一行不算边界，
  //   前一章会把整个框架（标题 + 正文）当成自己的细纲吞掉。
  if (/^#{1,4}\s*\d+\s*[-–—~～]\s*\d+\s*[^《]{0,16}?《/.test(L)) return { n: null, kind: 'range' }
  return null
}

/**
 * 统一解析细纲里的单章块
 *
 * 问题（第六个「数据在、代码读不到」）：
 *   `getChapterPlan` 原来只认 `## 第N章` 一种写法。
 *   而实际 细纲.md 里有五种：
 *     ① `## 第1章《夜班》`                        3 章
 *     ② `### 第4章《验单》`                       15 章（在案块下面）
 *     ③ `**61《松山》✅已生成落盘**（悬念钩）…`     50 章（加粗行内）
 *     ④ `## 5《验单》`（标题 + 纯章号 + 书名号，没有「第 N 章」三个字）
 *     ⑤ `## 97-102 案八《九岁那夜》（框架）`        区间框架，无单章
 *
 *   → 只认①，等于 150 章里只有 3 章能读到细纲。
 *   → 写第 50 章时 getChapterPlan 返回空串，
 *    而 novel_write_chapter 有硬报错「没有细纲 → 必须先 novel_plan」，
 *     于是工具会拒绝写，或者助手以为没细纲而重写。
 *
 * ④ 曾经只算「块边界」不算「章」：边界认它（否则前一章会把它的正文吞掉），
 *   但 marks 不登记它 → 第 5 章自己有细纲、getChapterPlan(5) 却返回空串，
 *   写第 5 章照样被拒。边界与登记必须同一套规则，只要一个就会漏。
 *
 * 标题识别全部走 findChapterHeading（上面那一份），这里只负责切块与取最长块。
 *
 * 返回 Map<number, { text, startLine, endLine, kind }>
 * 同章出现多次时取**内容最长**的那块（信息更全）。
 */
function parsePlanChapters(planText) {
  const lines = String(planText || '').split('\n')
  const marks = []
  for (let i = 0; i < lines.length; i++) {
    const hit = findChapterHeading(lines[i])
    // 区间框架（kind='range'）只作块边界，不登记成某个章号
    if (hit && hit.n != null) marks.push({ n: hit.n, line: i, kind: hit.kind })
  }
  // 修 P0 级 bug（助手体检发现）：
  //
  //   原来：`const isBoundary = (i) => /^#{1,4}\s/.test(lines[i]) || /^\*\*\d+《/.test(lines[i])`
  //   —— **任何 h1-h4 都算块边界**
  //
  //   后果：细纲里只要正文用了 `## 1. 章节任务` / `## 2. 关键节拍` 这种小标题，
  //        第一个小标题就被当成了「下一章的标题」→ 本章只读到标题行。
  //
  //   实测（助手）：写入 `## 第2章《后门》` + 3 个 `##` 小节 → 读回 **10 字符**（只有标题行）。
  //        真书受影响的 4 本：全城规则(13字)、再见(12字)、规则之外(11字)、主神外包员(15字)。
  //        → LLM 写章拿到的细纲是空的；接管模式下助手从 read_state 读到的也是空壳。
  //
  //   修法：块边界只认「**能被 findChapterHeading 认成标题的行**」，与 marks 同一套规则。
  //        其他 h1-h4（`## 1. 章节任务`、`## 人物关系`、`## 第一卷`）都是**章内小标题**，不是边界。
  const isBoundary = (i) => findChapterHeading(lines[i]) !== null

  const out = new Map()
  for (const mk of marks) {
    let end = lines.length
    for (let j = mk.line + 1; j < lines.length; j++) {
      if (isBoundary(j)) {
        end = j
        break
      }
    }
    const text = lines.slice(mk.line, end).join('\n').trim()
    const prev = out.get(mk.n)
    if (!prev || prev.text.length < text.length) {
      out.set(mk.n, { text, startLine: mk.line, endLine: end, kind: mk.kind })
    }
  }
  return out
}

/** 取第 N 章细纲（三种写法都认）。找不到返回空串。 */
function getChapterPlan(chapterNumber, dir = projectDir()) {
  const plan = readPlan(dir)
  if (!plan.trim()) return ''
  const parsed = parsePlanChapters(plan)
  const hit = parsed.get(Number(chapterNumber))
  return hit ? hit.text : ''
}

/**
 * 抽出「具体的、能对上的东西」——金额、日期、时间、带量词的数量。
 *
 * 为什么只看这几类：装不装得下"具体物"是废话的根，而"具体"里唯一能机器判定的是
 * 可数的东西。实测对照（同一句"两人见面吃冰淇淋"）：
 *   设定只写事件 → 600 字的要求写出 918 字，28 行，模型自己发明"早到十分钟/两杯没动/收银员说已付"
 *   设定写明"欠十一万 / 欠条三个月 / 明天九点竞聘 / 冰柜今天下午拉走" → 637 字，13 行，一句填充都没有
 * 所以：细纲里这类东西少于 3 个，写出来的章必然靠编。
 */
function extractConcretes(text) {
  const src = String(text || '')
  const hits = new Set()
  // 数字两套写法都要认：中文网文里"十一万""九点"是常写法，只认阿拉伯数字会漏掉一半
  const NUM = '(?:[0-9]+(?:\\.[0-9]+)?|[一二三四五六七八九十百千万两半]{1,4})'
  // 金额 / 数目 + 单位
  for (const m of src.matchAll(new RegExp(NUM + '\\s*(?:万|千|百|块|元|毛|角|万元)', 'g'))) hits.add(m[0].replace(/\s+/g, ''))
  // 日期 / 时间
  for (const m of src.matchAll(/(?:腊月|正月|冬月|三月|四月|五月|六月|七月|八月|九月|十月|十一月|十二月)[初十廿卅一二三四五六七八九\d]{0,3}[日号]?|\d{1,2}月\d{1,2}[日号]|[上下]午\s*(?:\d{1,2}|[一二三四五六七八九十两]{1,2})\s*点|(?:\d{1,2}|[一二三四五六七八九十两]{1,2})\s*点(?:半|整|[一二三四五十两]{0,2})?(?![点心])|凌晨|清晨|傍晚|今天|明天|后天|昨天|前天|三天|三个月|半年|三年|两年|一年/g)) hits.add(m[0].replace(/\s+/g, ''))
  // 数量 + 量词
  for (const m of src.matchAll(new RegExp(NUM + '\\s*(?:张|份|个|条|页|口|步|年|天|小时|公里|层|级|号|次|把|支|台|双|只|件|笔|行|分钟)', 'g'))) hits.add(m[0].replace(/\s+/g, ''))
  /* "一个岗位""一下"这种不是具体物：它们不承载任何可核对的信息。
   *   判据：删掉它，这一章少了什么？——什么都不少，那它就不是"东西"。 */
  const NOISE = new Set(['一个', '一下', '一点', '一样', '一些', '一次', '一阵', '一边', '一年', '一天', '半个'])
  return [...hits].filter((x) => !NOISE.has(x))
}

/** 细纲这一章够不够"厚"：具体物 ≥ 3 */
function checkPlanThickness(chapterNumber, dir = projectDir()) {
  const sec = getChapterPlan(chapterNumber, dir)
  const items = extractConcretes(sec)
  return { chapter: Number(chapterNumber), items, count: items.length, enough: items.length >= 3 }
}

/** 细纲里第 N 章是否已写（标记 ✓） */
function isPlanDone(chapterNumber, dir = projectDir()) {
  const sec = getChapterPlan(chapterNumber, dir)
  return /✅|✓/.test(sec)
}
/** 写章后标记细纲 ✓（✅ 标在标题行——追加/更新内容不丢标记）
 *  三种写法都支持：只改这一章的那一行，不动别的 */
function markPlanDone(chapterNumber, dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '细纲.md')
  const plan = readFileSafe(file)
  if (!plan) return false
  const parsed = parsePlanChapters(plan)
  const hit = parsed.get(Number(chapterNumber))
  if (!hit) return false

  const lines = plan.split('\n')
  const idx = hit.startLine
  if (idx == null || idx < 0 || idx >= lines.length) return false
  const titleLine = lines[idx]
  if (/✅|✓/.test(titleLine)) return true // 已标记
  // 三种格式都统一在行尾加 ✅（不在《书名》里插，避免破坏标题）
  lines[idx] = titleLine.trimEnd() + ' ✅'
  writeFileSafe(file, lines.join('\n'))
  return true
}

/**
 * 清掉细纲里第 N 章标题行的 ✅/✓（删章后这章不再算「已写」）。
 *
 * 定位走 parsePlanChapters / findChapterHeading（全仓唯一标题判据），
 * 不另写章标题正则——另写一份迟早和五种实测写法（`## 第N章` / `## N《》` /
 * `**N《》**` / 三级标题 / 区间框架）分叉，那正是两个已修老 bug 的同型缺口。
 *
 * 只改标题那一行：正文行、别的章的完成标记都不动。
 * 没有细纲文件、或这一章在细纲里没有块 → 跳过，返回 false（不算失败）。
 *
 * @returns {boolean} 是否真的改了文件
 */
function clearPlanDone(chapterNumber, dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '细纲.md')
  const plan = readFileSafe(file)
  if (!plan) return false
  const parsed = parsePlanChapters(plan)
  const hit = parsed.get(Number(chapterNumber))
  if (!hit) return false

  const lines = plan.split('\n')
  const idx = hit.startLine
  if (idx == null || idx < 0 || idx >= lines.length) return false
  const titleLine = lines[idx]
  if (!/✅|✓/.test(titleLine)) return false
  // 去掉标记后把行尾残留的空格收掉（markPlanDone 是在行尾加「 ✅」的）
  lines[idx] = titleLine.replace(/[✅✓]/g, '').trimEnd()
  writeFileSafe(file, lines.join('\n'))
  return true
}

// ===== 章节读写 =====
/** 列出现有章节（按序号排序） */
function listChapters(dir = projectDir()) {
  const base = chapterDir(dir)
  if (!fs.existsSync(base)) return []
  return fs.readdirSync(base)
    // 命名兼容：标准书用「第N章.md」，早期书用「新书第N章.md」（还见过「第73章_另一版.md」这类），
    //   也有手写稿用中文数字（「第十二章.md」）。
    .filter(f => chapterNumberFromName(f) > 0 && /\.md$/.test(f))
    .sort((a, b) => chapterNumberFromName(a) - chapterNumberFromName(b))
}

/** 下一个章节号。
 *补缺号检测：原来单纯 max+1，于是章节是 1,2,4（缺第3章）时
 *   下一章直接跳到 5，第 3 章被静默跳过——细纲和实际章节对不上，
 *   而且没有任何提示。现在先把已占用的章号排好序，返回第一个空位；只有当 1..max 连续无空时才走 max+1。
 *   同时把缺号/重号的情况显式警告出来——静默跳过比报错难查得多。 */
/**
 * 两个公共函数（去重）
 *
 * 为什么要抽：`novel_pacing` 和 `novel_poison` 各自重复实现了
 * 「列出章号」和「读某章正文」各 4 遍，加起来 8 份拷贝。
 * 这不只是啰嗦——**口径一旦分叉就会出错**。
 * （今天的教训：getChapterPlan 只认一种细纲格式，而实际有四种，
 *   结果 68 章里只能读 3 章，还引出了「没有细纲」的假报错。）
 *
 * 口径（全仓库唯一）：
 *   文件名 `第N章.md` / `新书第N章.md` / `第N章_另一版.md` 都算，
 *   从开头抠第一个 `第(\d+)章`，抠不到就跳过。
 */

/**
 * 知识事件的两个公共函数（去重第三批）
 *
 * 原来 `novel_plan` / `novel_read_state` / `novel_write_chapter` 各自写了
 * 一遍「过滤 knowledge 事件」+「按实体分组取最近 N 条」，三份拷贝。
 * 抽出来之后口径统一，改一处三处生效。
 */

/**
 * 中文分句（全仓唯一权威实现）
 *
 * ## 依据
 * W3C《中文排版需求》（clreq）明确区分：
 *   「分为**句内点号**，如顿号、逗号、**分号**、冒号等；
 *     以及**句末点号**，如句号、问号、感叹号等。」
 * → 「；」是句内点号，**不该断句**
 * → 「……」是非夹注型标号，**也不是句末点号**
 *
 * ## 为什么保留标点（split 而不是 match）
 * 返回的是**去掉分隔符后的片段**。调用方自己 trim、自己过滤短片段。
 * 不在这里做 trim，因为调用方对"什么算有效句子"的判断不一样
 * （novel_pacing 要 len>=4，lint 别的口径）。
 *
 * ## 正则说明
 *   [。！？!?]+   句末点号（中文三个 + 英文两个），连续多个算一个
 *                为什么加 `+`：避免「。。。」「！？」切出空片段
 *   |\n          换行也是分句点（段落边界，小说里一段常是一句）
 *
 * ## 对照实验结论7 本书）
 * 四套切法的平均句长差异 < 2 字，因为分号/省略号在小说里出现频率低。
 * 所以统一口径的价值不在"数字会变"，而在**以后不会分叉**。
 * 实测数据见自己的样书工作区里那份切法对照记录。
 */
function splitSentences(text, clean) {
  var parts = String(text || '').split(/[。！？!?]+|\n/)
  if (!clean) return parts
  // clean=true：去空白、丢空片段（voice 统计用这个）
  return parts.map(function (x) { return x.trim() }).filter(Boolean)
}

/**
 * 取最近 N 章的完整细纲，不截碎片。
 *
 * smartTruncate 适合章节少的文档（大纲按 ## 分节等比例压缩），但细纲是每章
 * 一节（68 章 = 68 节），8 万字压进 1500 字符后每节只剩标题残句。
 * 模型据此写第 97 章会编出不存在的主角与道具，栏位填满而内容全是幻觉。
 *
 * 细纲保留最近几章完整、砍掉早期章节：写第 N 章只需 N-3 ~ N-1 章的细节。
 *
 * @param {number} n         要写第几章
 * @param {number} keepCount 往上保留几章（默认 6）
 * @returns {string} 形如「第91章…\n\n第92章…」的拼接文本
 */
function readRecentPlanSections(n, keepCount = 6, dir = projectDir()) {
  const plan = readPlan(dir)
  if (!plan.trim()) return ''
  const parsed = parsePlanChapters(plan)
  if (!parsed.size) return ''

  const want = Number(n)
  const out = []
  for (let k = Math.max(1, want - keepCount); k < want; k++) {
    const blk = parsed.get(k)
    if (!blk) continue
    // 每章细纲本身可能几千字，单章再限制一下（防止某一章写疯）
    out.push(blk.text.length > 2000 ? blk.text.slice(0, 2000) + '\n…（本章细纲过长已截断）' : blk.text)
  }
  return out.join('\n\n')
}

/** 所有 knowledge 事件（谁在第几章知道了什么）。时间线坏掉时返回空数组。 */
function readKnowledgeEvents(dir = projectDir()) {
  try {
    return readTimeline(dir).filter((e) => e.type === 'knowledge' && e.entity && e.change)
  } catch {
    return []
  }
}

/**
 * 按实体分组，取「信息量最大」的前 maxEntities 个，每个实体取最近 perEntity 条。
 * 返回 [{ name, list: [{chapter, change, ...}] }]
 *
 * 为什么按条数排：条数多 = 这个角色的知情状态变化最多 = 最需要防穿帮。
 */
function pickByEntity(rows, maxEntities = 4, perEntity = 4) {
  const m = new Map()
  for (const e of rows || []) {
    const name = String(e.entity || '')
    if (!name) continue
    if (!m.has(name)) m.set(name, [])
    m.get(name).push(e)
  }
  return [...m.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, maxEntities)
    .map(([name, list]) => ({
      name,
      list: [...list].sort((x, y) => Number(x.chapter) - Number(y.chapter)).slice(-perEntity),
    }))
}

/** 列出所有章号（升序、去重、只留 >0）。找不到返回空数组。 */
function listChapterNumbers(dir = projectDir()) {
  const seen = new Set()
  const out = []
  for (const f of listChapters(dir)) {
    const n = chapterNumberFromName(f)
    if (!Number.isInteger(n) || n <= 0 || seen.has(n)) continue
    seen.add(n)
    out.push(n)
  }
  return out.sort((a, b) => a - b)
}

/**
 * 读第 N 章正文。
 *
 * 选文件不能依赖排序：`第8章_删改示范_v2.md` 按字符串序排在 `第8章.md` 之后，
 * 取最后一个匹配项会读到示范稿。read_state 的最近章、注入链审计都走这里，
 * 拿到示范稿就会拿错误的前文对照。
 *
 * 优先级：`第N章.md` > `新书第N章.md` > 其它变体（短的优先）。
 */
function pickChapterFileName(n, dir = projectDir()) {
  const want = Number(n)
  if (!Number.isInteger(want) || want <= 0) return ''
  const all = listChapters(dir)

  // 按优先级挑：正式版 > 新书正式版 > 其它变体（短的优先）
  const pick = (test) => {
    const hits = all.filter((f) => {
      const m = String(f).match(/^(?:新书)?第/)
      return m && chapterNumberFromName(f) === want && test(String(f))
    })
    // 短的优先（_改造示范.md 比 _改造示范_v2.md 短且更可能是"当前改法"）
    hits.sort((a, b) => String(a).length - String(b).length || String(a).localeCompare(String(b), 'zh'))
    return hits[0] || null
  }

  return pick((f) => f === `第${want}章.md`) || // ① 正式版
    pick((f) => f === `新书第${want}章.md`) || // ② 老命名正式版
    pick(() => true) || // ③ 兜底：任何变体
    ''
}

function readChapterText(n, dir = projectDir()) {
  const base = chapterDir(dir)
  const picked = pickChapterFileName(n, dir)
  if (!picked) return ''
  return readFileSafe(path.join(base, picked))
}

function nextChapterNumber(dir = projectDir()) {
  const chapters = listChapters(dir)
  /* 章号一律走 chapterNumberFromName：listChapters 放行中文数字文件名
     （「第十二章.md」），再用 `f.match(/\d+/)` 取数字会拿到 null 直接 TypeError。
     中文数字与阿拉伯数字必须是同一套解析（这条以前在 1835 / 1867 两处各踩一次）。 */
  const nums = chapters.map(f => chapterNumberFromName(f)).filter(n => Number.isInteger(n) && n > 0)
  if (nums.length === 0) return 1
  const uniq = [...new Set(nums)].sort((a, b) => a - b)
  const maxN = uniq[uniq.length - 1]
  const missing = []
  for (let i = 1; i <= maxN; i++) if (!uniq.includes(i)) missing.push(i)
  if (missing.length) {
    console.warn(
      `[novel-core] 章节号有缺号：${missing.slice(0, 10).join('、')}${missing.length > 10 ? '…' : ''}`
      + `（已有 ${uniq[0]}..${maxN}）。下一章将写第 ${missing[0]} 章——`
      + `如果这是故意的（跳章），忽略本条；如果是误删/漏写，请检查章节内容目录。`
    )
    return missing[0]
  }
  return maxN + 1
}

/** 读最近 N 章（衔接上下文）
 *  变体保护：书里可能有「第73章_另一版.md」「新书第73章B.md」这类并存改写。
 *    读衔接上下文时只要无后缀的正式章——把变体当正文接进去，模型会看到同一章的两个版本。
 *    listChapters 仍如实返回全部文件（作家要看得见自己的东西），只在这一步过滤。
 */
function readRecentChapters(n = 3, dir = projectDir()) {
  const base = chapterDir(dir)
  const all = listChapters(dir)
  /* 正式章判据复用同一份章号 token：手写 `^(?:新书)?第\d+章\.md$` 会把
     「第十二章.md」挡在正式章之外，落回 all 之后又被后面的取号逻辑抛错。 */
  const formalRe = new RegExp(`^(?:新书)?第${CHAPTER_NUM_TOKEN}章\\.md$`)
  const formal = all.filter(f => formalRe.test(f))
  // 原来 `formal.length >= n ? formal : all`——正式章不足 n 个时
  //   把「第73章_另一版.md」这类改写稿也接进上下文，模型看到同一章两个版本。
  //   现在先取正式章；只有正式章一个都没有（新书/全是非标准命名）才退而用全部。
  const source = formal.length > 0 ? formal : all
  const picked = source.slice(-n)
  return picked.map(f => {
    const num = chapterNumberFromName(f)
    return { number: num, title: f, content: readFileSafe(path.join(base, f)) }
  }).filter(c => Number.isInteger(c.number) && c.number > 0)
}

/** 这一章应该写到哪个文件（保存 / 分段续写 / 备份都用它，避免各写各的路径）。 */
function chapterWriteFile(number, dir = projectDir()) {
  const base = chapterDir(dir)
  const picked = pickChapterFileName(number, dir)
  const name = picked === `新书第${number}章.md` ? picked : `第${number}章.md`
  return { base, name, file: path.join(base, name) }
}

/** 保存章节（标准结构=章节内容/第X章.md；旧结构=同目录/新书第X章.md——跟随既有命名，别把一本书写成两种文件名） */
function saveChapter(number, content, dir = projectDir(), skipBackup = false) {
  const { base, name, file } = chapterWriteFile(number, dir)
  // 重写备份（用户备份纪律：删大段先 cp .backup/——书稿不在 git 里，重写覆盖=永久丢失）：
  //   目标已存在 → 先备份旧稿到 .backup/第N章-时间戳.md；新章节无旧稿不备份
  const existing = readFileSafe(file)
  if (existing.trim() && !skipBackup) {
    try {
      const bakDir = path.join(base, '.backup')
      fs.mkdirSync(bakDir, { recursive: true })
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      // 同秒/同毫秒连续重写时随机后缀保证备份文件唯一（不互相覆盖——实测毫秒级仍会撞）
      const uniq = Math.random().toString(36).slice(2, 6)
      fs.copyFileSync(file, path.join(bakDir, `第${number}章-${ts}-${uniq}.md`))
    } catch { /* 备份失败不阻塞写章（防回灌/保存链路断） */ }
  }
  /* 先清只读位再写：历史版本的定稿锁会把章文件留成 444；
     现在不再重新上锁，写完就是普通可写文件。 */
  try { if (fs.existsSync(file)) fs.chmodSync(file, 0o644) } catch { /* 忽略 */ }
  writeFileSafe(file, content)
}

// （定稿锁已移除：章文件不再 chmod 成只读。写章与改章都能直接覆盖，
//   历史遗留的 0o444 由写盘前的 chmod / moveChapterToTrash 统一清掉。）

// ===== 删章（novel_delete_chapter 可测核心） =====

/** 章名元数据路径：<书>/.wuqiao/chapter-titles.json，形如 { "第3章.md": "血月" }。 */
function chapterTitlesPath(dir = projectDir()) {
  return path.join(dir, '.wuqiao', 'chapter-titles.json')
}

/** 章节回收站目录：<书>/.wuqiao-trash/chapters/（按需创建，不真删）。 */
function chapterTrashDir(dir = projectDir()) {
  return path.join(dir, '.wuqiao-trash', 'chapters')
}

/**
 * 章节回收站的索引：{ [回收站文件名]: { file, title, deletedAt, size } }
 *
 * 为什么需要它：回收站文件名是「20261211-223000-第3章.md」这种带时间戳的形式，
 * 光看文件名分不清原名（原名本身可能以 `-2` 结尾），也拿不回被删掉的章名。
 * 索引是提示性的：丢了也能按时间戳前缀反推原名，不影响回收站本身可用。
 */
function chapterTrashIndexPath(dir = projectDir()) {
  return path.join(chapterTrashDir(dir), '.index.json')
}

function readChapterTrashIndex(dir = projectDir()) {
  try {
    const raw = fs.readFileSync(chapterTrashIndexPath(dir), 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* 没索引 / 索引坏了：按文件名反推 */ }
  return {}
}

function writeChapterTrashIndex(dir, map) {
  const file = chapterTrashIndexPath(dir)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const keys = Object.keys(map)
    if (keys.length === 0) {
      if (fs.existsSync(file)) fs.unlinkSync(file)
      return
    }
    // 临时文件 + rename：写一半被杀不会留下半截索引
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n')
    fs.renameSync(tmp, file)
  } catch (e) {
    console.error('[novel-core] 写章节回收站索引失败（不影响回收站本身）:', e instanceof Error ? e.message : String(e))
  }
}

/** 从回收站文件名反推原名与删除时间（索引缺失时的兜底） */
const CHAPTER_TRASH_NAME_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+)$/

function trashMetaFromName(name) {
  const m = String(name).match(CHAPTER_TRASH_NAME_RE)
  if (!m) return { originalFile: String(name), deletedAt: null }
  const when = new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6]),
  )
  return { originalFile: m[7], deletedAt: Number.isNaN(when.getTime()) ? null : when.toISOString() }
}

/** 列回收站里的章节（新 → 旧）。读不到目录就是空列表，不是错误 */
function listChapterTrash(dir = projectDir()) {
  const trash = chapterTrashDir(dir)
  let names = []
  try {
    names = fs.readdirSync(trash).filter((n) => n.toLowerCase().endsWith('.md'))
  } catch {
    return []
  }
  const index = readChapterTrashIndex(dir)
  const items = []
  for (const name of names) {
    const full = path.join(trash, name)
    let stat
    try { stat = fs.statSync(full) } catch { continue }
    if (!stat.isFile()) continue
    const meta = index[name] && typeof index[name] === 'object' ? index[name] : {}
    const fallback = trashMetaFromName(name)
    items.push({
      trashName: name,
      originalFile: typeof meta.file === 'string' && meta.file ? meta.file : fallback.originalFile,
      title: typeof meta.title === 'string' ? meta.title : '',
      deletedAt: typeof meta.deletedAt === 'string' && meta.deletedAt ? meta.deletedAt : (fallback.deletedAt || stat.mtime.toISOString()),
      size: stat.size,
      chapterNumber: chapterNumberFromName(meta.file || fallback.originalFile) || null,
    })
  }
  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  return items
}

/** 非标准章名的兜底落点：`同名.md → 同名-恢复.md`，绝不覆盖已有文件 */
function freeRestoreName(targetDir, originalFile) {
  const ext = path.extname(originalFile)
  const stem = originalFile.slice(0, originalFile.length - ext.length)
  if (!fs.existsSync(path.join(targetDir, originalFile))) return originalFile
  let n = 1
  let candidate
  do {
    candidate = `${stem}-恢复${n > 1 ? n : ''}${ext}`
    n += 1
  } while (fs.existsSync(path.join(targetDir, candidate)))
  return candidate
}

/**
 * 从回收站恢复一章。
 *
 * 章号空闲 → 原名恢复；章号已被新内容占用（同号任何变体都算）→ 排到末尾
 * 新开一章（`第N章.md`）并把 renumbered 带回去，避免恢复稿变成隐身变体。
 * 返回最终文件名与是否改号，调用方负责如实告诉作者。
 */
function restoreChapterFromTrash(dir, trashName) {
  const raw = String(trashName || '')
  const safe = path.basename(raw)
  if (!safe || safe !== raw) return { ok: false, error: '文件名不合法' }

  const trash = chapterTrashDir(dir)
  const src = path.join(trash, safe)
  if (!fs.existsSync(src)) return { ok: false, error: '回收站里已经没有这个文件了' }

  const index = readChapterTrashIndex(dir)
  const meta = index[safe] && typeof index[safe] === 'object' ? index[safe] : {}
  const originalFile = path.basename(String(meta.file || trashMetaFromName(safe).originalFile))
  if (!originalFile.toLowerCase().endsWith('.md')) return { ok: false, error: '不是章节文件' }

  const targetDir = chapterDir(dir)
  fs.mkdirSync(targetDir, { recursive: true })

  /* 章号是身份：原文件名空闲还不够，同一章号的任何变体都算占用。
     否则恢复成 `第3章-恢复.md` 会被 pickChapterFiles 当成「第 3 章的变体」，
     正文树里只看得到新的第 3 章，恢复出来的稿子隐身。占用时排到末尾新开一章，
     正文立刻可见；界面会如实告诉用户「已恢复为第 N 章」。 */
  const originalNumber = chapterNumberFromName(originalFile)
  const takenNumbers = new Set(
    listChapters(dir).map(chapterNumberFromName).filter((n) => Number.isInteger(n) && n > 0),
  )
  const numberTaken = Number.isInteger(originalNumber) && originalNumber > 0 && takenNumbers.has(originalNumber)
  let destName
  let renumbered = false
  if (numberTaken) {
    let next = (takenNumbers.size ? Math.max(...takenNumbers) : 0) + 1
    while (takenNumbers.has(next)) next += 1
    destName = `第${next}章.md`
    renumbered = true
  } else if (Number.isInteger(originalNumber) && originalNumber > 0) {
    destName = originalFile
  } else {
    /* 不是标准章名（手工塞进回收站的 .md）：退回到不覆盖的命名 */
    destName = freeRestoreName(targetDir, originalFile)
  }
  const dest = path.join(targetDir, destName)

  try { fs.chmodSync(src, 0o644) } catch { /* 只读位清不掉就让它自己失败 */ }
  try {
    fs.renameSync(src, dest)
  } catch (e) {
    const code = e && e.code
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY') {
      fs.copyFileSync(src, dest)
      const a = fs.statSync(src)
      const b = fs.statSync(dest)
      if (a.size !== b.size) {
        try { fs.unlinkSync(dest) } catch { /* 尽力清理 */ }
        throw new Error('恢复出来的副本大小与原文件不一致，回收站里的文件未动')
      }
      fs.unlinkSync(src)
    } else {
      throw e
    }
  }

  delete index[safe]
  writeChapterTrashIndex(dir, index)
  return {
    ok: true,
    originalFile,
    restoredAs: destName,
    renamed: destName !== originalFile,
    renumbered,
    title: typeof meta.title === 'string' ? meta.title : '',
  }
}

/** 永久删掉回收站里的一个文件（用户明确点删除） */
function deleteChapterTrashItem(dir, trashName) {
  const raw = String(trashName || '')
  const safe = path.basename(raw)
  if (!safe || safe !== raw) return { ok: false, error: '文件名不合法' }
  /* 只认章文件：传进来 `.index.json` 之类的名字一律拒绝，
     否则一次误调用就把索引删了（正文还在，但章名/原名就查不回来了）。 */
  if (!safe.toLowerCase().endsWith('.md')) return { ok: false, error: '不是章节文件' }
  const file = path.join(chapterTrashDir(dir), safe)
  if (!fs.existsSync(file)) return { ok: false, error: '这个文件已经不在回收站里了' }
  fs.rmSync(file, { force: true })
  const index = readChapterTrashIndex(dir)
  if (index[safe]) {
    delete index[safe]
    writeChapterTrashIndex(dir, index)
  }
  return { ok: true }
}

/**
 * 清空章节回收站。
 * retentionDays > 0 时只删「删除时间早于 N 天前」的，否则全清。
 * 返回 { removed, kept }：界面要如实说清删了几项、留了几项。
 */
function emptyChapterTrash(dir = projectDir(), retentionDays = 0) {
  const items = listChapterTrash(dir)
  const days = Number(retentionDays)
  const cutoff = Number.isFinite(days) && days > 0 ? Date.now() - days * 86400000 : Infinity
  let removed = 0
  const removedNames = new Set()
  for (const item of items) {
    if (cutoff !== Infinity) {
      const ts = Date.parse(item.deletedAt)
      if (Number.isFinite(ts) && ts > cutoff) continue
    }
    try {
      fs.rmSync(path.join(chapterTrashDir(dir), item.trashName), { force: true })
      removed += 1
      removedNames.add(item.trashName)
    } catch (e) {
      console.warn('[novel-core] 清理回收站文件失败:', item.trashName, e instanceof Error ? e.message : String(e))
    }
  }
  if (removedNames.size > 0) {
    const index = readChapterTrashIndex(dir)
    let changed = false
    for (const name of removedNames) {
      if (index[name]) { delete index[name]; changed = true }
    }
    if (changed) writeChapterTrashIndex(dir, index)
  }
  return { removed, kept: items.length - removed }
}

/** 按保留天数自动清理；days <= 0 表示不自动清理 */
function pruneChapterTrash(dir = projectDir(), retentionDays = 0) {
  const days = Number(retentionDays)
  if (!Number.isFinite(days) || days <= 0) return { removed: 0, kept: listChapterTrash(dir).length }
  return emptyChapterTrash(dir, days)
}

/**
 * 解析「用户指的是哪一章」，只在 章节内容/ 里找。
 *
 * 两种入参二选一：
 *   - 章号：number 或纯数字串 `"12"`；匹配 `第N章*.md`，同时兼容旧命名 `新书第N章.md`。
 *   - 文件名：`"第12章.md"` / `"第12章-旧名.md"`，精确匹配该文件名，存在才认。
 *
 * 为什么多匹配必须报错而不是挑一个：
 *   同一章可能并存 `第3章.md` 和 `第3章_另一版.md`（作家保留的改写稿）。
 *   猜一个删、另一个顶上来，用户看到的就是「删不掉」；猜错版本更糟。
 *   所以 ≥2 个候选一律停下、把文件名全列出来让 agent/作者指认，不删任何东西。
 *
 * @param {number|string} input
 * @param {string} dir
 * @returns {{ ok:true, kind:'number'|'file', number:number|null, file:string, candidates:string[] }
 *         | { ok:false, reason:'multiple'|'none'|'bad-input', message:string, candidates:string[] }}
 */
function resolveChapterTarget(input, dir = projectDir()) {
  const base = chapterDir(dir)
  let all = []
  try {
    all = fs.readdirSync(base).filter((f) => typeof f === 'string' && f.endsWith('.md'))
  } catch { all = [] }

  const raw = typeof input === 'number' ? input : String(input == null ? '' : input).trim()

  // 纯数字（number 或 "12"）→ 按章号
  if (typeof raw === 'number' || /^\d+$/.test(String(raw))) {
    const n = Number(raw)
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, reason: 'bad-input', message: `章号必须是正整数：${String(input)}`, candidates: [] }
    }
    const candidates = all.filter((f) => {
      const m = f.match(/^(?:新书)?第(\d+)章/)
      return m && Number(m[1]) === n
    })
    if (candidates.length === 0) {
      return {
        ok: false, reason: 'none', candidates: [],
        message: `章节内容/ 里找不到第 ${n} 章。可以先用 novel_read_state 看当前章列表。`,
      }
    }
    if (candidates.length > 1) {
      return {
        ok: false, reason: 'multiple', candidates,
        message: `第 ${n} 章匹配到 ${candidates.length} 个文件，不猜、不删：请指认要删哪一个。`,
      }
    }
    return { ok: true, kind: 'number', number: n, file: candidates[0], candidates }
  }

  // 否则按文件名精确匹配；先挡掉路径穿越 / 目录写法
  const name = String(raw)
  if (!name || /[\\/]|\.\./.test(name)) {
    return { ok: false, reason: 'bad-input', message: `文件名不合法：${name}（只能给章节内容/ 下的纯文件名）`, candidates: [] }
  }
  const hit = all.find((f) => f === name)
  if (!hit) {
    return {
      ok: false, reason: 'none', candidates: [],
      message: `章节内容/ 里找不到文件「${name}」。可以先用 novel_read_state 看当前章列表。`,
    }
  }
  const m = hit.match(/^(?:新书)?第(\d+)章/)
  return { ok: true, kind: 'file', number: m ? Number(m[1]) : null, file: hit, candidates: [hit] }
}

/** 回收站落点文件名：`<时间戳>-<原文件名>`；撞名加 `-2`/`-3` 后缀（扩展名前）。 */
function trashTargetName(trashDir, fileName) {
  const now = new Date()
  const pad = (x) => String(x).padStart(2, '0')
  // 形如 20261206-153000：本地时间，去掉 ISO 里的 `-`/`:`，对 Windows 文件名安全。
  const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const ext = path.extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  let candidate = `${ts}-${fileName}`
  let n = 2
  while (fs.existsSync(path.join(trashDir, candidate))) {
    candidate = `${ts}-${stem}-${n}${ext}`
    n += 1
  }
  return candidate
}

/**
 * 把章文件移进回收站（可恢复）。
 *
 * 顺序：先解只读 → rename；跨盘 / 占用再退 copy + unlink。
 *
 * 为什么 rename 优先：同盘 rename 是原子改名，快、不留中间副本；copy 要整份读
 *   再写，大章多一次 IO，还多一份临时占用。
 * 为什么 copy 成功、校验大小一致后才 unlink：先删后拷 = 拷贝失败时原稿已经没了，
 *   不可恢复。copy 后比对大小，不一致就报错、原稿原样留着。
 * 为什么 unlink 失败要报副本位置：副本已经在回收站，只是原处也还在——
 *   不能假装删干净了，也不能让用户以为副本丢了。
 *
 * @returns {{ trashFile:string, trashRel:string }}
 */
function moveChapterToTrash(dir, fileName, title = '') {
  const base = chapterDir(dir)
  const src = path.join(base, fileName)
  if (!fs.existsSync(src)) throw new Error(`原稿不存在：章节内容/${fileName}`)

  /* ① 先清只读位：历史版本的定稿锁可能把章文件留成 444。
     不清，后续改名 / 删除在只读位下可能被拒。 */
  try { fs.chmodSync(src, 0o644) } catch { /* 本来就可写或读不到，忽略 */ }

  const trashDir = chapterTrashDir(dir)
  fs.mkdirSync(trashDir, { recursive: true })
  const destName = trashTargetName(trashDir, fileName)
  const dest = path.join(trashDir, destName)

  try {
    fs.renameSync(src, dest)
  } catch (e) {
    const code = e && e.code
    // EXDEV=跨盘；EPERM=权限/只读；EBUSY=文件被占用（编辑器、同步锁）
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY') {
      fs.copyFileSync(src, dest)
      const srcStat = fs.statSync(src)
      const dstStat = fs.statSync(dest)
      if (srcStat.size !== dstStat.size) {
        try { fs.unlinkSync(dest) } catch { /* 清理失败忽略 */ }
        throw new Error(`回收站副本大小与原稿不一致（原稿 ${srcStat.size} 字节，副本 ${dstStat.size} 字节），原稿未动：章节内容/${fileName}`)
      }
      try {
        fs.unlinkSync(src)
      } catch (unlinkErr) {
        const msg = unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr)
        throw new Error(`副本已在回收站 ${path.relative(dir, dest).split(path.sep).join('/')}，但原稿删除失败（${msg}）；原稿仍在 章节内容/${fileName}`)
      }
    } else {
      throw e
    }
  }
  /* 记索引：原名、章名、删除时间。章名只在这里保存一份，
     删章时 chapter-titles.json 里的条目会被清掉，恢复时靠它把名字带回来。 */
  try {
    let size = 0
    try { size = fs.statSync(dest).size } catch { /* 大小只用于展示 */ }
    const index = readChapterTrashIndex(dir)
    index[destName] = {
      file: fileName,
      title: String(title || '').replace(/[《》]/g, '').trim(),
      deletedAt: new Date().toISOString(),
      size,
    }
    writeChapterTrashIndex(dir, index)
  } catch (e) {
    console.warn('[novel-core] 记章节回收站索引失败（文件已进回收站）:', e instanceof Error ? e.message : String(e))
  }

  return { trashFile: dest, trashRel: path.relative(dir, dest).split(path.sep).join('/') }
}

/**
 * 写章时顺手记章名：细纲标题里已有「《章名》」，但引擎以前从没把它写进
 * chapter-titles.json。后果是章节目录只显示「第1章」、导出 EPUB/Markdown
 * 拿正文第一句当章名（本次闭环测试里导出的标题是「第1章 23:40。离交班…」）。
 * 只在缺这一项时写；作者手动改过的章名不覆盖。JSON 坏了不写，避免冲掉别的章名。
 *
 * @returns {'written'|'existing'|'skipped'|'bad-json'}
 */
function recordChapterTitle(dir, fileName, title) {
  const clean = String(title || '').replace(/[《》]/g, '').replace(/\s+/g, ' ').trim()
  if (!clean || !fileName) return 'skipped'
  const p = chapterTitlesPath(dir)
  let map = {}
  if (fs.existsSync(p)) {
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'bad-json'
      map = raw
    } catch {
      return 'bad-json'
    }
  }
  if (map[fileName]) return 'existing'
  map[fileName] = clean
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    writeFileSafe(p, JSON.stringify(map, null, 2))
    return 'written'
  } catch {
    return 'bad-json'
  }
}

/**
 * 从 chapter-titles.json 删掉被移动章文件对应的那一项（key = 被移动的原文件名）。
 *
 * 为什么不盲目覆盖：
 *   - 文件不存在 → 跳过（章名元数据本来就是可选的，新书常没有这份文件）；
 *   - JSON 解析失败 / 不是对象 → 报错说明，不能拿空表把其它章的章名全冲掉。
 * 只删这一个 key，其它项原样保留。
 *
 * @returns {'removed'|'absent'|'no-key'}
 */
function removeChapterTitle(dir, fileName) {
  const p = chapterTitlesPath(dir)
  if (!fs.existsSync(p)) return 'absent'
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(`chapter-titles.json 解析失败，未改动：${msg}（${p}）`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`chapter-titles.json 不是对象，未改动：${p}`)
  }
  if (!Object.prototype.hasOwnProperty.call(raw, fileName)) return 'no-key'
  delete raw[fileName]
  writeFileSafe(p, JSON.stringify(raw, null, 2))
  return 'removed'
}

/**
 * 删章主流程（novel_delete_chapter 的可测核心）。
 *
 * 动作顺序固定：解析指认 → 解锁 → 移回收站 → 删章名缓存 → 清细纲完成标记。
 *
 * 为什么不自动重排后面章号：章号是身份——文件名、卷纲区间、摘要、时间线、
 *   体检缓存都按章号挂着。删掉第 12 章后第 13 章仍是第 13 章；重排要改文件名、
 *   正文里的章号引用和一整套元数据，那是另一个大决定，工具不替作者做。
 *
 * 字数缓存说明：本工具进程摸不到 electron 主进程的内存缓存
 *   （electron/utils/chapter-words.ts 按 mtimeMs+size 做键）。文件移走后，
 *   该条目在缓存里自然不再被列出；这里没有、也无法去清那份内存缓存，
 *   不要在返回里假装清过。
 *
 * @param {number|string} input 章号或文件名
 * @param {string} [dir]
 * @returns {object} 结果对象，工具包装层负责拼成中文返回文案
 */
function deleteChapter(input, dir = projectDir()) {
  const target = resolveChapterTarget(input, dir)
  if (!target.ok) {
    return { ok: false, reason: target.reason, message: target.message, candidates: target.candidates }
  }

  const { file, number } = target
  /* 章名先读出来带进回收站：下面 removeChapterTitle 会删掉这一条，
     不留副本的话，AI 删掉的章恢复回来只剩「第 N 章」没有名字。 */
  let titleBefore = ''
  try {
    const map = JSON.parse(fs.readFileSync(chapterTitlesPath(dir), 'utf-8'))
    if (map && typeof map === 'object' && typeof map[file] === 'string') titleBefore = map[file]
  } catch { /* 没有章名文件 / JSON 坏了：就当没名字 */ }
  const moved = moveChapterToTrash(dir, file, titleBefore)

  let titles = 'absent'
  try {
    titles = removeChapterTitle(dir, file)
  } catch (e) {
    // 章名元数据坏了不回滚正文删除（文件已经在回收站），只把错误带出去。
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, reason: 'titles-broken, 正文已进回收站', message: msg, file, trashRel: moved.trashRel }
  }

  let planCleared = false
  if (number != null) planCleared = clearPlanDone(number, dir)

  /* 状态账一起撤：正文进了回收站，但章节摘要.md 的该章块、时间线.jsonl 的
     event / char_state / knowledge / reflow 行、世界观.md 的该章小节，都属于
     "这一章的记录"。留着它们，后面每一章都会读到一段正文里已经不存在的事
     （而且 read_state 会把它们当成事实继续注入）。删除是不可逆的，这里
     只能尽力而为：每一步单独兜住异常，失败不影响正文删除结果。 */
  let stateCleared = { entries: 0, world: 0 }
  if (number != null) {
    try {
      /* retractChapterState 撤的是「时间线里 chapter=N 的行 + 摘要里该章一节」，
         合计返回条数（写章重写走的是同一份逻辑）。 */
      stateCleared.entries = retractChapterState(dir, number)
    } catch { /* 状态账坏了就只删正文，调用方能看到 0 */ }
    try { stateCleared.world = clearWorldSection(number, dir) } catch { /* 同上 */ }
  }

  return {
    ok: true,
    number,
    file,
    trashRel: moved.trashRel,
    titles,
    planCleared,
    stateCleared,
  }
}

/** 删掉世界观.md 里某一章的小节——删章撤账用。
 *  按行定位：标题行含「第N章」的二级标题，到下一个二级标题为止；找不到返回 0。
 *  和 retractChapterState 一样，改写前先备份、写完原子替换
 *    （原来是裸 writeFileSafe 前的 readFileSafe —— 读失败会把整份世界观写没）。 */
function clearWorldSection(chapter, dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '世界观.md')
  const r = readForWriteback(file)
  if (!r.ok) {
    console.error(`[novel-core] 读世界观失败（${r.error && r.error.code}），本次销账已中止：${file}`)
    return 0
  }
  const content = r.text
  if (!content) return 0
  const lines = content.split('\n')
  const idx = lines.findIndex(l => /^##\s/.test(l) && l.includes(`第${Number(chapter)}章`))
  if (idx < 0) return 0
  let end = lines.length
  for (let i = idx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) { end = i; break }
  }
  const next = [...lines.slice(0, idx), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n')
  backupInfoFile(file, dir)
  writeFileSafe(file, next)
  return 1
}

/** 读最近 N 章摘要（章节摘要.md——Phase C 摘要链：长书衔接上下文，token 可控） */
/** 读最近 N 章摘要（Phase C 摘要链：长书衔接上下文，token 可控）
 *
 * 修：原来**只读 `章节摘要.md` 一个文件**，而这个书里摘要是**分段存的**：
 *     章节摘要.md            第 1-15 章
 *     章节摘要_16-30章.md    第 16-53 章
 *     章节摘要_31-56章.md    第 31-56 章
 *     章节摘要_57-60章.md    第 57-60 章
 *     章节摘要_61-90章.md    第 61-150 章
 *   结果：写第 151 章时，"前情摘要（最近5章）"读到的是 **第 11-15 章** —— 差 136 章。
 *   助手以为前情是开局那几章，越往后写越离谱，而且它自己不会发现。
 *   （摘要的写入侧一直只往 `章节摘要.md` 写，所以这个断裂是慢慢长出来的：
 *     一开始只有 1-15 章时没人察觉，人另存了分段文件之后，读取侧就跟不上了。）
 *
 *   修法：读**所有** `章节摘要*.md`，按块里的「### 第N章」排序，取最后 n 块。
 *   同章出现多次时以**文件名的自然顺序靠后者**为准（章节摘要.md 排在最后，
 *   正好是新章写入的地方，所以新写的覆盖旧的）。
 */
function readRecentSummaries(n = 5, dir = projectDir()) {
  const infoDir = novelInfoDir(dir)
  let files = []
  try {
    files = fs
      .readdirSync(infoDir)
      // 修：排除「章节摘要_精简.md」。
      //
      //   这个函数的设计意图是读「详细摘要」（每章几百字），
      //   而 `_精简.md` 是 readBriefSummaries 专用的「每章一句话」版。
      //   原来的过滤 `/^章节摘要.*\.md$/` 把它也包含进来，
      //   结果 readRecentSummaries() 读回来的是精简格式——
      //   实测 readRecentSummaries(5) 只返回 223 字符（本该是几千字）。
      //
      //   为什么之前没暴露：write_chapter 里 briefSummaries 优先，
      //   只有它为空的才回退到 readRecentSummaries(3) 兜底。
      //   所以这个 Bug 一直藏在「兜底路径」里，没人走到。
      //   ——但兜底路径的价值就在于「精简版不存在时还能读详细摘要」，
      //     如果它自己读的也是精简版，兜底就失去意义。
      .filter((f) => /^章节摘要.*\.md$/.test(f) && !/\.bak/i.test(f) && !/_精简/.test(f))
      // 章节摘要.md 排在最后：新章都写它，同章有重复时让最新的赢
      .sort((a, b) => {
        const rank = (x) => (x === '章节摘要.md' ? 1 : 0)
        return rank(a) - rank(b) || a.localeCompare(b, 'zh')
      })
  } catch {
    return ''
  }

  const byChapter = new Map()
  for (const f of files) {
    const content = readFileSafe(path.join(infoDir, f))
    if (!content.trim()) continue
    for (const block of content.split(/\n(?=###\s*第\d+章)/)) {
      const m = block.match(/###\s*第(\d+)章/)
      if (!m) continue
      const num = parseInt(m[1], 10)
      if (!Number.isInteger(num)) continue
      byChapter.set(num, block.trim()) // 后读到的覆盖先读到的（章节摘要.md 最后）
    }
  }
  if (byChapter.size === 0) return ''
  return [...byChapter.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-n)
    .map(([, text]) => text)
    .join('\n')
    .trim()
}

// ===== 上下文工程：按优先级截断（V60 大翻新） =====
// 3md 按 ## 分节解析：核心节（金手指/规则/力量体系/势力）完整保留，
// 背景类节按比例截断——保证关键设定（金手指/规则）永远不被 slice 截掉。
const PRIORITY_HEADINGS = ['金手指', '核心规则', '力量体系', '势力', '规则', '设定', '伏笔', '能力', '副本']
const TRUNCABLE_HEADINGS = ['世界背景', '背景', '氛围', '基调', '风格']

/**
 * 读「正文之外的远章」一句话摘要（供写章注入前情用）
 *
 * 为什么需要它 —— 这一层原来定位错了：
 *   旧做法 `readRecentSummaries(5)` 读的是「最近 5 章的详细摘要」，
 *   而这 5 章里的最后 3 章，已经以**逐字正文**的形式注入过一次（recentText）。
 *   → 同一批内容进两次；而且详细摘要每章 1441 字，5 章 7205 字，占 prompt 大段 43%。
 *
 *   文献给的正确结构（Inkfluence AI 的公开实现 + Lost in the Middle 的缓解建议）：
 *     故事圣经（世界观/人物/规则）+ 最近三章逐字 + 运行记录（谁知道什么）
 *     ——**没有"最近N章详细摘要"这一层**。
 *   所以摘要层的正确职责是：**补逐字正文够不到的远章**，一句话交代。
 *
 * 数据来源：`小说资料/章节摘要_精简.md`（每章 ≤80 字，由 压摘要.cjs 一次性提炼）
 * 硬约束：排除 excludeChs 里已有的章（那些有正文，不要重复）；总量 ≤ maxChars。
 *
 * @param {number[]} excludeChs 已经有逐字正文的章号（通常最近 3 章）
 * @param {number} n 最多带几章
 * @param {number} maxChars 总字数上限（超了从最早的开始砍）
 */
function readBriefSummaries(excludeChs = [], n = 12, maxChars = 800, dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '章节摘要_精简.md')
  const content = readFileSafe(file)
  if (!content.trim()) return ''
  const ex = new Set((excludeChs || []).map(Number))
  const rows = []
  for (const m of content.matchAll(/###\s*第(\d+)章\s*\n([^\n]+)/g)) {
    const num = parseInt(m[1], 10)
    if (!Number.isInteger(num) || ex.has(num)) continue
    const text = m[2].trim()
    if (!text) continue
    rows.push({ num, text })
  }
  if (!rows.length) return ''
  rows.sort((a, b) => a.num - b.num)
  let picked = rows.slice(-n)
  // 总量控制：超了从最早的砍
  let total = picked.reduce((s, r) => s + r.text.length + 8, 0)
  while (total > maxChars && picked.length > 1) {
    picked.shift()
    total = picked.reduce((s, r) => s + r.text.length + 8, 0)
  }
  return picked.map((r) => `第${r.num}章：${r.text}`).join('\n')
}

/** 按优先级截断 markdown（核心节完整，其他截断） */
function smartTruncate(md, maxChars) {
  if (!md || md.length <= maxChars) return md || ''
  const lines = md.split('\n')
  const sections = []
  let current = null
  for (const line of lines) {
    const m = line.match(/^##\s+(.+)/)
    if (m) {
      current = { title: m[1].trim(), content: [line] }
      sections.push(current)
    } else if (current) {
      current.content.push(line)
    } else {
      if (sections.length === 0) {
        current = { title: '', content: [line] }
        sections.push(current)
      } else {
        sections[0].content.push(line)
      }
    }
  }
  const withPrio = sections.map(s => ({
    ...s,
    priority: PRIORITY_HEADINGS.some(h => s.title.includes(h)),
  }))
  const fullLen = withPrio.reduce((a, s) => a + s.content.join('\n').length, 0)
  if (fullLen <= maxChars) return md
  const prioLen = withPrio.filter(s => s.priority).reduce((a, s) => a + s.content.join('\n').length, 0)
  const budget = maxChars - prioLen
  const others = withPrio.filter(s => !s.priority)
  const otherLen = others.reduce((a, s) => a + s.content.join('\n').length, 0)
  // 循环压缩非优先级节（保护优先级节不被硬截断砍掉）
  let ratio = otherLen > 0 ? Math.min(1, budget / otherLen) : 1
  for (let iter = 0; iter < 8; iter++) {
    const out = []
    for (const s of withPrio) {
      if (s.priority) {
        out.push(s.content.join('\n'))
      } else {
        const text = s.content.join('\n')
        const cut = Math.floor(text.length * ratio)
        out.push(text.slice(0, Math.max(120, cut)) + (cut < text.length ? '\n…（已截断）' : ''))
      }
    }
    const result = out.join('\n\n')
    if (result.length <= maxChars) return result
    ratio *= 0.55
  }
  // 极端兜底：优先级节完整 + 非优先级压缩到最小
  const out = []
  for (const s of withPrio) {
    if (s.priority) {
      out.push(s.content.join('\n'))
    } else {
      out.push(s.content.join('\n').slice(0, 120) + '\n…（已截断）')
    }
  }
  let result = out.join('\n\n')
  // 原来这里直接 `result.slice(0, maxChars)` 一刀切下去，
  //   而这个函数的文件头承诺"关键设定（金手指/规则）永远不被 slice 截掉"——
  //   预算为负时 ratio 变负，每段都被兜底成 120 字，最后这一刀正好从
  //   「金手指设定」中间劈开且不留任何标记。模型拿到半条规则照样写章，
  //   于是金手指自相矛盾，而且没有任何迹象说明它被截断了。
  // 现在改成：优先节（priority）先占位置，剩下的额度才给其他节；
  // 仍然超了就在最后明确标注截断，让模型知道自己看到的是残缺的。
  if (result.length > maxChars) {
    const kept = []
    let used = 0
    const others = []
    for (const s of withPrio) {
      const text = s.content.join('\n')
      if (s.priority) {
        kept.push(text)              // 优先节原样保留，不参与裁剪
        used += text.length + 2
      } else others.push(text)
    }
    for (const t of others) {
      if (used + t.length + 2 > maxChars) {
        const room = Math.max(0, maxChars - used - 8)
        if (room > 40) kept.push(t.slice(0, room) + '\n…（已截断）')
        break
      }
      kept.push(t); used += t.length + 2
    }
    result = kept.join('\n\n')
    if (result.length > maxChars) {
      // 仍然超（说明优先节本身就超预算）——只砍非优先内容，并把截断说清楚
      const prio = withPrio.filter(s => s.priority).map(s => s.content.join('\n'))
      const rest = kept.filter(k => !prio.includes(k))
      let head = prio.join('\n\n')
      let tail = rest.join('\n\n')
      const room = Math.max(0, maxChars - head.length - 24)
      if (tail.length > room) tail = room > 40 ? tail.slice(0, room) + '\n…（已截断）' : ''
      result = (head + (tail ? '\n\n' + tail : '')).trim()
    }
    if (result.length > maxChars) {
      result += `\n\n⚠️（已截断：原文超出 ${maxChars} 字，关键设定以上为准，被截掉的部分可能仍有约束）`
    }
  }
  return result
}

// ===== 助手文风要求 =====
//
// 大改：补上「真人段落」注入 —— 证据支持的最强杠杆。
//
// 依据（都能自己验）：
//   · EMNLP 2025《Catch Me If You Can? Not Yet》——5-shot（给真例子）vs 0-shot（只给指令）
//     作者归属准确率：新闻 +2.8｜邮件 +31.0｜论坛 +8.4｜博客 +22.2
//     → **越口语的体裁例子越有效；"只给指令不给例子"是整套方法里最弱的一档。**
//     同文 follow-up：按内容相似度选例子 > 随机选；**例子不是越多越好，5 个左右到甜点**。
//   · CHI 2026《Can Good Writing Be Generative?》——28 位 MFA 写作者盲配对：
//     上下文提示条件下人类赢 82.7%；微调后翻盘。**提示词有硬天花板。**
//   · 本项目实测（E:\接受\okk\okk\05_...\B_...）：加 315 字规则改出的 E 稿不如 D 稿。
//
// 一个必须写下来的自我纠正：
  //   按「规则 3:1 例子」的比例看，配比确实反了——但看完整证据后结论相反：
//   EMNLP 那篇比的是「给例子 vs 不给例子」，**它从头到尾没测过"规则条数"**。
//   **"砍规则"是我推出来的，不是证据说的。** 而 SKILL.md + forbidden 那 5407 字符
//   逐段读过：密集、具体、每条背后都有实测事故，基本无冗余。
//   拿一个错误的前提去砍用户的心血 = 最坏的一种自作主张。
//   **证据真正支持的只有一件事：加真例子。规则是另一条轴。**
//
// 只保留的"砍"：3 行**真重复**（SKILL.md 的口语化铁律与 forbidden Tier1 逐条重叠；
// 两条语言纪律与节奏量化铁律重叠）。只在注入时过滤，SKILL.md 原文不动。
//
// 段落池从哪来：54 章真人原文按**结构特征**切出（对白密集 / 短句连发 / 长叙述 / 章节开场）。
//   按结构切、不按统计选 —— 照统计选样本就是"照分布写"，
//   是用户 12 轮里死掉的那条路（H7 句长跨度：作者方差 36 字 > 人机差距 8 字）。
//   为什么不用原来的 fewshot 短句：那些每条只有一个句子，注入剂量实测 128 字符，
//   对 5407 字符的规则等于没加；EMNLP 的实验设置里示范是**段落**级的。
//   那批原文是别人的版权内容，内置池已移出发布版（开发机本地还留着）。
//     发布版只读作者的 <书>/风格样本/（bookPassages）；没有就跳过注入，不报错。

const PASSAGE_TYPES = ['dialogue', 'action', 'sense', 'open']
/** 没给场景提示时的默认组合（按"真人叙述的主力"排序：对白 → 动作 → 质感） */
const PASSAGE_DEFAULT = ['dialogue', 'action', 'sense']
let passageRotation = 0

/**
 * 解析段落池文件。格式：
 *   ## <type>-<n>（<书名>）
 *   <段落正文，可含换行>
 */
function parsePassageFile(text) {
  const out = []
  const parts = text.split(/\n##\s+/)
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i]
    const nl = seg.indexOf('\n')
    if (nl < 0) continue
    const head = seg.slice(0, nl).trim()
    const body = seg.slice(nl + 1).trim()
    if (!body) continue
    /* 只收 `<type>-<n>（书名）` 这种真段落标题。
     *   以前所有 `## ` 块都当段落 → 文件头的「## 对白规则（从已停用的 fewshot…抽出）」
     *   也被当成一段真人样本，于是模型看到的第一条"示范"是一条**规则**
     *   （`没有一句台词是用句号收尾的…`）。日志里那句"注入 3 段 dialogue·…抽出"
     *   就是它。样本里混进规则，比没有样本更坏：样本的权重高于条目。 */
    if (!/^[A-Za-z][\w-]*\s*-\s*\d+/.test(head)) continue
    if (/^\s*[-*>]/.test(body)) continue   // 列表/引用 = 规则，不是正文
    if (body.replace(/\s/g, '').length < 80) continue
    /* 系统面板/属性卡不是文风样本：`能力一：…效果：…评价：…` 这种块混进来，
     *   等于教模型写数据面板。判据取窄：出现两次以上的「效果：/评价：」才算。 */
    if ((body.match(/(效果|评价|属性|等级|奖励)\s*[:：]/g) || []).length >= 2) continue
    const book = (head.match(/（(.+?)）/) || [])[1] || ''
    out.push({ head, book, body })
  }
  return out
}

/**
 * 按场景提示挑 N 段真人段落。
 * 没给提示就用默认三类各挑一段。
 *
 * seed：给一个稳定的外部序号（用章号）。以前用模块级 `passageRotation++`，
 *   但工具每次调用都是新的一份模块实例 → 计数器永远从 0 开始 →
 *   **每章抽到的都是同一批 3 段**（passage-log.txt 里 10:17 / 12:22 / 12:28 / 12:35
 *   四次全是同一组，就是这个原因）。固定样本 = 又一个模子。
 */
/**
 * 本书题材 vs 样本池题材：对不上就说出来。
 *
 * 实测（同模型同提示，只换题材）：写校园怪谈时人物会互相拆台、会跺一脚让声控灯亮；
 * 换成都市病房就退回"消毒水混着食堂剩菜"的通稿腔。
 * 原因是样本池里五本全是校园恐怖/密室/古装/仙侠，**没有任何都市现实**——
 * 没参照物时模型只能用通用语料的平均值。
 * 这一栏把"缺哪类样本"直接告诉写手和作者，别让人以为是自己笔力不行。
 */
/* 样本池里每段都带一个 book 标签（谁的书、或作者自己标的题材名）。
 * 这里只认标签里的**题材词**，不认具体书名：换一批样本、或作者自备的样本，
 * 只要标签里带"校园/高校/密室/仙"这类词，就能对上题材；对不上就返回空，不瞎猜。 */
const BOOK_GENRE_HINTS = [
  [/校园|高校|学生|怪谈/, '校园恐怖'],
  [/密室|悬疑|推理|终焉/, '密室悬疑'],
  [/古装|权谋|打更|捕快|朝堂|衙门/, '古装权谋'],
  [/仙|修真|玄幻|诡异/, '玄幻仙侠'],
  [/言情|女频|宫斗|婚/, '古代言情'],
]
function genreOf(label) {
  const s = String(label || '')
  for (const [re, genre] of BOOK_GENRE_HINTS) if (re.test(s)) return genre
  return ''
}
function genreGapHint(picked, bookText) {
  try {
    const have = new Set(picked.map((p) => genreOf(p.book)).filter(Boolean))
    const src = String(bookText || '')
    const marks = [
      ['都市现实', /(公司|写字楼|地铁|外卖|房租|工资|社保|医院|病床|手术|转账|银行卡|加班|离婚|相亲)/],
      ['校园', /(大学|寝室|教室|食堂|辅导员|宿舍|社团|考试)/],
      ['古代', /(朝|衙|知府|圣旨|宗族|江湖|宗门|修士|丹|符)/],
      ['恐怖', /(鬼|尸体|怪谈|诡异|封条|灵异|恐怖)/],
    ]
    const mine = marks.filter(([, re]) => re.test(src)).map(([k]) => k)
    if (!mine.length) return ''
    const covered = mine.filter((m) => [...have].some((h) => h.includes(m.slice(0, 2))))
    if (covered.length === mine.length) return ''
    return `⚠ 样本池题材是【${[...have].join('、')}】，没覆盖【${mine.join('、')}】——`
      + '这几段只能提供句子的走法，提供不了这个题材里的生活细节和说话腔。'
      + '要更像这类书，往这本书的「风格样本/」里补同题材段落（放 md/txt 就行，会轮换使用）。'
  } catch { return '' }
}

/**
 * 作家自己给的文风锚点（可选）。
 *
 * 为什么需要：真实流程里**第一章没有"上一章原文"**可当锚 ——
 *   read_state 在那里只说了句"建议先让作家给一段他喜欢的文字当锚"，
 *   但从头到尾没有任何地方去读这段文字。空头承诺，等于没说。
 *   现在约定：书目录放一个 `参考文风.md`（1200 字以内），第一章就拿它当锚。
 */
function anchorConfigPath() {
  let dir
  try { dir = projectDir() } catch { return null }
  return path.join(dir, '.wuqiao', 'anchor.json')
}

/** 读作家指定的锚点（书目录相对路径）。没指定返回 null。 */
function readAnchorConfig() {
  const p = anchorConfigPath()
  if (!p) return null
  const raw = readFileSafe(p)
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    return o && typeof o.file === 'string' && o.file.trim() ? o.file.trim() : null
  } catch { return null }
}

/** 记下作家指定的锚点。返回写入路径。 */
function writeAnchorConfig(rel) {
  const p = anchorConfigPath()
  if (!p) throw new Error('找不到书目录，无法保存锚点设置')
  const dir = path.dirname(p)
  try { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }) } catch (e) { /* 目录已存在或权限问题，下面写文件会再报 */ }
  fs.writeFileSync(p, JSON.stringify({ file: String(rel), updatedAt: new Date().toISOString() }, null, 2), 'utf8')
  return p
}

/**
 * 第一章的锚点（后面的章走「锚点_上一章结尾原文」）。
 *
 * 改：先读作家指定的锚点（`.wuqiao/anchor.json` 的 file），再退到
 * `参考文风.md` / `.wuqiao/style-anchor.md`。
 *
 * 为什么要能指定：实测同一条提示、同一套规则，只换锚点，写出来的句长从 14.2 变 21.6
 * （真人 23.74）。**锚点决定语感，规则只做约束**——所以"换文风"必须能换锚点，
 * 否则作家改一百遍 L0 也没用。
 */
/* ===== 卷纲（P3） ===== */
/**
 * 卷纲——比大纲低一层、比细纲高一层。
 *
 * 为什么要有这一层：大纲只说"故事往哪走"，细纲只说"这一章发生什么"，
 * 中间缺"这几章为什么连在一起"。结果模型每章都在推进，但读者感觉不到
 * "这段要收在哪儿"——到该收尾的章节还按平时节奏写，就是烂尾。
 *
 * 卷纲记三件事：卷名与章号区间、这一卷的目标（读完这卷读者应该得到什么）、
 * 卷内节奏点（小高潮 / 中高潮 / 卷末大高潮分别在第几章）。
 */
const VOLUME_PLAN = '小说资料/卷纲.md'

function readVolumePlan() {
  return readFileSafe(path.join(projectDir(), VOLUME_PLAN)) || ''
}

function writeVolumePlan(content) {
  const dir = projectDir()
  fs.mkdirSync(path.join(dir, '小说资料'), { recursive: true })
  const full = path.join(dir, VOLUME_PLAN)
  fs.writeFileSync(full, content, 'utf-8')
  return full
}

/** 第 N 章属于哪一卷。认的写法：
 *   `## 第一卷《名字》（第1-30章）` / `### 第2卷 第31–60章`
 *  找不到就返回 null（不猜）。 */
function volumeOf(chapter) {
  const txt = readVolumePlan()
  if (!txt.trim()) return null
  const heads = [...txt.matchAll(/^#{2,3}[ \t]*(第[一二三四五六七八九十\d]+卷)[^\n]*/gm)]
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index
    const end = i + 1 < heads.length ? heads[i + 1].index : txt.length
    const block = txt.slice(start, end)
    const range = block.match(/第\s*(\d+)\s*[-–~至]\s*(\d+)\s*章/)
    if (!range) continue
    const from = Number(range[1])
    const to = Number(range[2])
    if (chapter >= from && chapter <= to) {
      const head = block.split('\n')[0].replace(/^#{2,3}[ \t]*/, '').trim()
      // 卷内高潮点：找 "第N章" 前面带 高潮/爆点/转折 的行
      const beats = []
      for (const line of block.split('\n')) {
        const m = line.match(/第\s*(\d+)\s*章[^\n]{0,20}(高潮|爆点|转折|大事件|卷末|收束)/)
        if (m) beats.push({ chapter: Number(m[1]), kind: m[2] })
      }
      return { title: heads[i][1], head, from, to, beats, body: block.trim() }
    }
  }
  return null
}

/** 拆书产出的写作约束（.wuqiao/style-rules.md）——写章时注入，短、只讲怎么落笔。 */
function readStyleRules(limit) {
  const cap = limit || 400
  let dir
  try { dir = projectDir() } catch { return '' }
  const text = readFileSafe(path.join(dir, '.wuqiao', 'style-rules.md'))
  return text ? text.trim().slice(0, cap) : ''
}

function readStyleAnchor(limit) {
  const cap = limit || 1200
  let dir
  try { dir = projectDir() } catch { return '' }
  const picked = readAnchorConfig()
  const candidates = []
  if (picked) candidates.push(path.resolve(dir, picked))
  candidates.push(path.join(dir, '参考文风.md'))
  candidates.push(path.join(dir, '.wuqiao', 'style-anchor.md'))
  for (const p of candidates) {
    const text = readFileSafe(p)
    if (text && text.trim()) return text.trim().slice(0, cap)
  }
  return ''
}

/**
 * 作家放进书目录的样本：`<书>/风格样本/*.md|*.txt`。
 *
 * 为什么要有：发布版已移除内置样本池（references/passages 是别人的版权正文）；
 * 作者想学哪段文字，就放进这本书的 `风格样本/`，一章轮换一段。
 * 这条路径优先于任何历史遗留池，也是没有内置池时唯一能给到真人语感的来源。
 */
function bookPassages(n, seed) {
  let dir
  try { dir = path.join(projectDir(), '风格样本') } catch { return [] }
  let names
  try {
    names = fs.readdirSync(dir).filter((f) => /\.(md|txt)$/i.test(f)).sort()
  } catch { return [] }
  if (!names.length) return []
  const out = []
  for (let i = 0; i < n && i < names.length; i++) {
    const idx = (seed + i) % names.length
    const text = readFileSafe(path.join(dir, names[idx]))
    if (!text) continue
    const body = text.trim()
    if (body.length < 80) continue
    out.push({ type: '书内样本', book: names[idx].replace(/\.(md|txt)$/i, ''), body: body.slice(0, 900) })
  }
  return out
}

function realPassages(sceneHint, count, seed) {
  const n = count || 3
  /* 和 resolveSkillFile 同一套候选：打包版在 __dirname/../skills/…，开发机在 ~/.config/wuqiao/…。
   * 原来这里写死 homedir —— 打包版读不到任何样本，realPassages 静默返回空数组，
   * 表现就是"人写原句那栏是空的"，而界面上看不出是路径问题。 */
  const dir = resolveSkillDir('references/passages')
  const base = typeof seed === 'number' && isFinite(seed) ? Math.abs(Math.floor(seed)) : passageRotation
  /* 书目录样本优先：作者指定的文字比内置池更贴他的书。 */
  const own = bookPassages(n, base)
  if (own.length) {
    logPassages(own)
    passageRotation++
    return own
  }
  let keys
  if (sceneHint && PASSAGE_TYPES.includes(sceneHint)) {
    keys = [sceneHint]
  } else {
    const start = base % PASSAGE_DEFAULT.length
    keys = [...PASSAGE_DEFAULT.slice(start), ...PASSAGE_DEFAULT.slice(0, start)]
  }

  const picked = []
  for (let ki = 0; ki < keys.length && picked.length < n; ki++) {
    const pool = parsePassageFile(readFileSafe(path.join(dir, keys[ki] + '.md')))
    if (!pool.length) continue
    const off = (base + ki) % pool.length
    const x = pool[off]
    picked.push({ type: keys[ki], book: x.book, body: x.body })
  }
  logPassages(picked)
  passageRotation++
  return picked
}

/**
 * 段落日志：让"这章学的是哪三段"看得见。
 *
 * 为什么必须记：用户的核心抱怨是"看不出效果"。注入的东西看不见，
 * 就没法判断有没有用、也没法调 —— 这跟统计条要显示 token 用量是同一个道理。
 *
 * 写两处：
 *   · 文件 `skills/novel-style/passage-log.txt`（可直接打开看，带时间戳）
 *   · console.log（wuqiao serve 的日志里也有一份）
 * 写日志失败**绝不能影响写章** —— 整个包在 try 里，失败只吞掉。
 */
function logPassages(picked) {
  try {
    if (!picked.length) return
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const detail = picked
      .map((p) => p.type + '·' + p.book + ' 「' + p.body.slice(0, 26).replace(/\s+/g, '') + '…」')
      .join('  |  ')
    const line = '[' + ts + '] 注入 ' + picked.length + ' 段  ' + detail
    const logPath = path.join(require('os').homedir(), '.config/wuqiao/skills/novel-style/passage-log.txt')
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, line + '\n', 'utf-8')
    console.log('[文风注入] ' + line)
  } catch { /* 日志失败不影响写章 */ }
}

/** 把挑出来的段落拼成注入文本 */
function formatPassages(picked) {
  if (!picked.length) return ''
  return picked
    .map((p) => '——【' + p.type + (p.book ? '·' + p.book : '') + '】——\n' + p.body)
    .join('\n\n')
}

/**
 * 读 novel-style 目录下的文件，仓库内优先、home 兜底。
 *
 * 为什么两处都试：打包版跑的是 app/wuqiao-default/skills/…（仓库镜像），
 * 开发机跑的是 ~/.config/wuqiao/skills/…（live 副本）。原来只读后者，
 * 于是"打包版的规则和开发版的规则不是同一份"——这类分裂最容易复发。
 */
function resolveSkillDir(rel) {
  const candidates = [
    path.join(__dirname, '..', 'skills', 'novel-style', rel),
    path.join(require('os').homedir(), '.config/wuqiao', 'skills', 'novel-style', rel),
  ]
  for (const p of candidates) {
    try { if (fs.statSync(p).isDirectory()) return p } catch { /* 试下一个 */ }
  }
  return candidates[candidates.length - 1]
}

function resolveSkillFile(rel) {
  const candidates = [
    path.join(__dirname, '..', 'skills', 'novel-style', rel),
    path.join(require('os').homedir(), '.config/wuqiao', 'skills', 'novel-style', rel),
  ]
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p } catch { /* 试下一个 */ }
  }
  // 都读不到时返回 live 路径：报错信息指向人实际会去看的地方
  return candidates[candidates.length - 1]
}

function styleRules(sceneHint) {
  const main = readFileSafe(resolveSkillFile('SKILL.md'))
  const forbidden = readFileSafe(resolveSkillFile('references/forbidden.md'))
  // 文笔锚定：好例/坏例注入（质感基准——五感/精准/通感/情绪写行为；不是风格模仿）
  const good = readFileSafe(resolveSkillFile('references/good-examples.md'))
  const bad = readFileSafe(resolveSkillFile('references/bad-examples.md'))
  let body = main.replace(/^---[\s\S]*?---/, '').trim()

  // 砍重复：SKILL.md 的「口语化铁律」整条和 forbidden.md 的
  //   Tier1 比喻纪律/排比否定/破折号解释**逐条重叠**；两条语言纪律（可核查细节、
  //   长短句交替）又和上面的「节奏量化铁律」重叠。**同一件事说两遍 = 稀释两遍。**
  //   只在注入时过滤，SKILL.md 原文保持完整（人读时需要一个完整文档）。
  const DUP_LINES = [
    '- ★口语化铁律（用户两轮改稿定死）',
    '- 每段至少一个可核查细节',
    '- 长短句交替、段落长度有变化',
  ]
  body = body
    .split(/\r?\n/)
    .filter((l) => !DUP_LINES.some((d) => l.trim().startsWith(d)))
    .join('\n')

  const passages = formatPassages(realPassages(sceneHint))
  /* 内置原句池已移出发布版（版权原因）。没有 passages 时不要留一个
     「本章最重要的一段」空标题——模型会把空栏理解成没要求。 */
  const passageBlock = passages ? `

【真人原句·文风基准（★本章最重要的一段）】
下面是真人网文的**原句**。不是让你套题材，是让你**照着这个语感写**——
句子的呼吸、断句的位置、说话人的口气、细节落在哪里。
【对照要求】每写完一段，拿它和这几句比一比：主语是"谁"还是"什么"、
有没有拿姿态代替感知、同一个词有没有一句里用两次。
${passages}` : ''

  return `写作要求（来自 novel-style skill，必须遵守）：
${body}

【禁词表】
${forbidden}${passageBlock}

【文笔锚定·好例（质感基准——学"具体/感官/精准"的写法，不模仿题材与文风；文风由文风记忆决定）】
${good}

【文笔锚定·坏例（必须避开——大词堆砌/AI套话/说明书对白/统一腔调）】
${bad}

【最终提醒（最重要三条，写完全章自查——比上面所有规则都优先）】
1. 比喻必须承担信息（埋线索 / 立人物 / 把抽象说具体），不改换概念，不为好看而比喻，不串联；不按标记词机械禁——遗像、图像、像二哥这样、好像经常忘记，照常写。写不出信息就白描+动作+细节
2. 不写"他感到/他很紧张/她很愤怒"式情绪命名——用身体反应和行为表现
3. 章末不用"他终于明白了/这一夜注定/更大的风暴即将来临"式总结——用动作/对话/悬念收束`.trim()
}

/**
 * 文风规则的「L0 核心」——只留写章时**必须同时出现在脑子里**的那几条。
 *
 * 为什么要有这个：`styleRules()` 返回 4,138 字符（SKILL.md + 禁词表 + 好例 + 坏例；
 * 实测，旧注释的 12,385 是还带 passages 重复段的旧版本，早已不准），
 * 每章全注入等于把注意力预算吃光。而更糟的是——助手走**接管模式**（自己写正文
 * 然后传 text 落盘），`novel_write_chapter` 里那个带 `${styleRules()}` 的 prompt
 * **只在直写模式执行**，所以这 4 千多字符从来没进过助手的上下文。
 *
 * 于是：改 novel-style skill、改 forbidden.md、改 good-examples.md —— 效果全部为零。
 *
 * 这个函数只取 SKILL.md 里**最不能违反的几节**，控制在 1,600 字符内，
 * 由 `novel_read_state` 每次返回。写之前必然调 read_state，这条路径保证送达。
 *
 * 详细规则（禁词全表/好例/坏例）走 `novel_get_style_rules` 按需取，不再常驻。
 */
function styleRulesL0Legacy() {
  const skillDir = path.join(require('os').homedir(), '.config/wuqiao/skills/novel-style')
  const main = readFileSafe(path.join(skillDir, 'SKILL.md'))
  if (!main) return ''

  // 去掉 frontmatter
  let body = main.replace(/^---[\s\S]*?---/, '').trim()

  /* 只留这几节（其余移出，靠 novel_get_style_rules 按需）：
   *   推进铁律 / 读者毒点红线 / 叙事视角 / 语言纪律 / 章末钩子
   * 判据：这几节违反一次就废一章，而且写的时候无法事后补救。
   */
  const KEEP = ['推进铁律', '毒点红线', '叙事视角', '语言纪律']
  const sections = body.split(/\n(?=## )/)
  const kept = []
  for (const sec of sections) {
    const head = (sec.match(/^## (.+)$/m) || [])[1] || ''
    if (KEEP.some(k => head.includes(k))) kept.push(sec.trim())
  }

  if (!kept.length) {
    // 兜底：结构变了就返回前 1600 字符（好过什么都不给）
    return '写作要求（来自 novel-style skill，必须遵守）：\n' + body.slice(0, 1600)
  }

  let out = '写作要求（来自 novel-style skill 的 L0 核心，必须遵守）：\n\n' + kept.join('\n\n')

  /* 开局两条**常驻**，不从 skill 里取。
   *   它是唯一"违反一次就废整章、而且写完补不回来"的规则：第一句一错，读者已经走了。
   *   而 open.md 里那些开局数据（人名起手 34.8%、拟声起手 0.1%）在接管模式下根本送不到，
   *   所以在这里硬写两句。 */
  out = '【第一句的画面】第一句必须让读者看见"谁、在哪、在做什么"——给一个地点，或者给一个人加一个动作。'
    + '不许用"我妈的最后通牒是十二点"这种带前提的关系句开场：读者还不知道这人是谁、通牒哪来的，第一句就要求他补背景，他觉得莫名其妙。'
    + '要交代关系，放第二段。\n\n'
    + '【开局】第一段就交代这一章最大的事实或异常——让读者一眼知道这事有多大、后果是什么；'
    + '不许按时间顺序从最小动作起手（推门/倒茶/点灯/把册子推过去）。'
    + '第一句用人物名或一行判断开头，不要拿环境当第一个意象。\n\n'
    + '【分段】段均 30–50 字；不到 15 字的碎段不超过全章两成（三本爆款开篇实测 21% / 22% / 1.6%）。'
    + '对话可以一句一段，叙述不许一句一段——同一场景、同一动作链的短段并成一段。\n\n'
    + '【观察上限】全章"看/数/盯/核/扫/瞄"这类字眼合计不超过三处。多出来的一律换成动作或对话——'
    + '真人第一章这个密度是 2.3–9.1 /千字，超过 12 就成了"观察机器"：读者会觉得这人从早看到晚、什么都没有发生。\n\n'
    + '【句长】平均句长 22–30 字；八个字以下的短句最多占两成。'
    + '短句只许在三处各用一次：冲突爆点、章末钩子、抖出意外信息。'
    + '实测：像「我懒得调。」「数没错。」「没有站名。」这样三四字一句连发，读起来像打拍子；'
    + '真人第一章平均 22–32 字，短句只占 8–19%。\n\n'
    + '【规划不外露】细纲里的时间账、事实表、动机、账目，是给作者看的施工图，**正文里一个字都不许原样搬用**。'
    + '不许出现「两站六分钟，出站五分钟，一共十一分钟，富余两分钟」这种报账句。'
    + '紧迫感只能靠这三样露出：他加快的动作、看表的次数、别人的话（"你妈催了"）。数字最多出现一个。\n\n'
    + '【常识自检】写任何一个细节之前，先过三关：'
    + '① 物理上成立吗（光从哪来、东西多重、人站在哪、手能碰到哪）；'
    + '② 他为什么现在做这个（没有目的的动作一律删）；'
    + '③ 有没有同义反复（"镜子里的人跟我一样"——那是他自己，当然一样）。\n'
    + '典型废镜头："用手机屏照玻璃里的自己"——车窗为什么会反光、他为什么要看、看了得到什么信息，一条都不成立。\n\n'
    + '【时间账·只给作者看】时间账是派活前自己算的，算不清不许写；'
    + '算出来本来就迟到，就让他一开始是"已经晚了"的状态；不许写"还来得及"然后让他慢慢观察。读者会算这笔账，算不通就是不带脑子。\n\n'
    + '【一个压力】一章只留一个时间/后果压力。已经有"十二点前到家"，就不许再叠欠条、账单、老板电话——'
    + '叠三个压力等于没有压力，读者只会觉得吵。要加码就加到同一个压力上（时间更紧、代价更具体）。\n\n'
    + '【不重复台词】回声、复读、学舌，不许把同一句话原样再打一遍（哪怕是有意的钩子）。'
    + '一句叙述交代就够："它把我刚才那句话，连停顿一起还了回来。"——读者自己会去比对，不用你演两遍。\n\n'
    + '【引号】对话一律用双引号“”，不许写成"我说，这车什么时候停"这种无引号转述体；转述体会把戏变成叙述。\n\n'
    + '【禁怪癖】不许用"我有个毛病/我有个习惯/我这人一向"给动作找理由。'
    + '一个人没有理由地到处数人头，那不是性格，那是作者需要他知道人数——读者一眼看出是硬安的。'
    + '每个动作都要能当场回答"他为什么现在做这个"，答案不能是"因为他有这个习惯"。\n\n'
    + '【信息来自场景】关键信息（人数、时间、顺序、谁的什么东西）必须从场景里已有的东西露出来：'
    + '别人说的话、广播、手里的票、屏幕、声音。不许靠主角的独门本事或怪癖去数、去看、去记。\n\n'
    + '【决定】每章至少两个他主动做的动作（起身/推门/开口/拒绝/把东西塞回去），'
    + '观察不算决定，心里想不算决定。他必须改变一次处境，不能从头看到尾。\n\n'
    + '【禁讲动机】不许写"他站起来的理由很实在""他要问的就一句"这类替读者总结动机的句子。'
    + '动机只能落在动作和台词里：他去做什么、他说了什么，读者自己得出理由。讲了就等于把答案先给了读者。\n\n'
    + '【禁解释】不许解释世界观、规则、线路、常识、他的性格（"我这人平时不太信邪""报站报的是站不报人"）。'
    + '这些一律由读者自己拼。紧张点后面直接接下一件事，不许接解释。\n\n'
    + '【人称】默认第一人称：带自嘲、带判断、嘴上有碎话。细纲写了第三人称才用第三人称，两章之间不许换。\n\n' + out

  // 硬上限：超了就截断并指路
  const CAP = 1800
  if (out.length > CAP) {
    out = out.slice(0, CAP) + '\n\n…（L0 已截断，完整规则见 novel_get_style_rules）'
  } else {
    out += '\n\n（完整规则——禁词全表/好例/坏例——用 novel_get_style_rules 取）'
  }
  return out
}

/* ── L0 单一真源 ──────────────────────────────────────────────────────
 * 真源在仓库 prompts/l0-core.md，由 scripts/prompts.mjs 同步到
 * ~/.config/wuqiao/prompts/l0-core.md（打包版由 extraResources 带进 app）。
 * 这里只读文件，不再维护第二份字符串——旧实现把 16 条硬规则拼在 KEEP 四节
 * 之前再按 1800 字符截断，KEEP 恒被截掉，改 skill 等于没改。
 */
const L0_CAP = 3600

/** 返回 L0 真源文件路径；找不到返回空串。 */
function l0CorePath() {
  const candidates = []
  if (typeof __dirname === 'string') candidates.push(path.join(__dirname, '..', 'prompts', 'l0-core.md'))
  candidates.push(path.join(require('os').homedir(), '.config/wuqiao/prompts', 'l0-core.md'))
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p } catch { /* 试下一个候选 */ }
  }
  return ''
}

/** 按 L0 预算截断；超出时保留头部（开局/节奏），尾部自查让位。 */
/**
 * 领域角色说明：`prompts/roles/<name>.md`。
 *
 * 每一类活（大纲 / 拆书 / 评审 / 体检）都有自己的"这一趟只做这件事"的说明，
 * 由做那件事的工具注入——不写进 AGENTS.md，也不进写作那条链路，互不干扰。
 * 写法跟 l0CorePath 一致：先看工具目录旁边的包内含副本，再看本机 ~/.config/wuqiao。
 */
function rolePrompt(name) {
  if (!name) return ''
  const candidates = []
  if (typeof __dirname === 'string') candidates.push(path.join(__dirname, '..', 'prompts', 'roles', name + '.md'))
  candidates.push(path.join(require('os').homedir(), '.config/wuqiao/prompts', 'roles', name + '.md'))
  for (const p of candidates) {
    const body = readFileSafe(p).trim()
    if (body) return body
  }
  return ''
}

function clampL0(out) {
  if (out.length <= L0_CAP) return out
  return out.slice(0, L0_CAP) + '\n\n…（L0 已截断，完整规则见 novel_get_style_rules）'
}

/**
 * 文风 L0 核心——每章经 novel_read_state 必达的那一段。
 * 读 prompts/l0-core.md（单一真源）；文件缺失才回退到旧的硬编码实现。
 */
function styleRulesL0() {
  const file = l0CorePath()
  const core = file ? readFileSafe(file) : ''
  if (!core) return styleRulesL0Legacy()
  const body = core.replace(/^#\s+.*\n+/, '').trim()
  // 版本戳由 scripts/prompts.mjs 写，改了没生效时模型看到的还是旧版本号
  const ver = readFileSafe(path.join(path.dirname(file), '.version')).trim().slice(0, 8)
  return clampL0(
    '写作要求（L0 核心，必须遵守；真源 prompts/l0-core.md'
    + (ver ? '，版本 ' + ver : '') + '）：\n\n' + body
    + '\n\n（完整规则——禁词全表 / 好例 / 坏例——用 novel_get_style_rules 取）'
  )
}

/**
 * 完整文风规则（禁词全表 + 好例 + 坏例 + L0）。
 * 供 `novel_get_style_rules` 工具按需调用，**不再常驻注入**。
 */
function styleRulesFull() {
  return styleRules()
}

/**
 * 按部分取文风规则（给 novel_get_style_rules 用）。
 * @param {'forbidden'|'good'|'bad'|'deep'} which
 */
function styleRulesPart(which) {
  const FILES = {
    forbidden: 'forbidden.md',
    good: 'good-examples.md',
    bad: 'bad-examples.md',
    deep: 'style-deep.md',
    /* manifest.json 的交付口径里写的是 part=skill / part=examples，
       这里补上映射，免得模型按提示词调过来却收到「不认识的 part」。 */
    skill: 'SKILL.md',
  }
  const fn = FILES[which]
  if (!fn) return ''
  const body = readFileSafe(resolveSkillFile('references/' + fn))
  if (!body) return ''
  const TITLES = {
    forbidden: '【禁词表（分级：Tier1 硬禁 / Tier2 聚集才改）】',
    good: '【文笔好例（学"具体/感官/精准"的写法，不模仿题材）】',
    bad: '【文笔坏例（必须避开）】',
    deep: '【文风深规则（黄金三章/节奏数据/钩子管理/AI 味真相——按需查，不常驻）】',
    skill: '【novel-style 技能全文（方法论总览）】',
  }
  return TITLES[which] + '\n\n' + body.trim()
}


/**
 * 文风体检 —— 查「像不像人写的」。
 *
 * ## 为什么有这个
 *
 * 用户的判断：「废话都特别多」「一步一步，走了多少步也要说」。
 * 量化之后根因很清楚——AI 的叙述只有两种句式：
 *   ① 直接引语："闭嘴。"他说。
 *   ② 客观动作：他把碗放下，站起来。
 * 缺第三种：**自由间接引语**——
 *   ③ 自由间接引语：他本想直说来查案，转念一想，对面多半会觉得他脑子有病，于是换了个说法。
 *
 * 实测（同一段开头）：
 *   动作密度   真人 0.20 / AI 0.38~0.46
 *   自由间接   真人 10%  / AI 1~2%
 *
 * ## 判据来源
 *
 * 阈值全部来自对拍实测，不是拍的：
 *   · 动作密度 ≤0.25（真人 0.20，AI 常见 0.38+）
 *   · 自由间接 ≥8%（真人 10%）
 *   · 连续动作 ≥3 句要报（Editor's Choice 点评：「choose one action in each set of two or more」）
 *
 * 量具自检：`node 文风体检.cjs --selftest` 必须通过才许用。
 */
const CHECK_MOTION = [
  '站起', '坐下', '站起来', '走了', '走过去', '走进', '走出',
  '转身', '回身', '扭头', '弯腰', '俯身', '仰起', '蹲下',
  '伸手', '抬手', '举手', '摆手', '挥手',
  '推开', '拉过', '拽住', '抓住', '攥住',
  '端起', '放下', '搁下', '递过', '接过', '掏出', '摸出', '抽出', '塞回', '揣进',
  '敲了', '拍了拍', '拂', '抚', '按在', '扶住',
  '迈步', '跨过', '退后', '后退', '靠在', '倚在',
]
const CHECK_FREE_INDIRECT = [
  '大概', '也许', '恐怕', '想必', '估计', '按理', '照说', '说起来',
  '谁信', '没人信', '不信', '才怪', '见鬼', '糟了', '完了',
  '难怪', '怪不得', '倒是', '偏偏', '虽说', '反正', '好歹',
  '这话', '这么想', '换了个说法', '不如', '与其', '总不能',
  '大概觉得', '大概以为', '怕是', '琢磨', '盘算', '寻思',
]
const CHECK_SYMBOLIC = [
  '碗底', '窗外的雨', '远处的钟声', '茶渍', '余晖', '月光', '风声',
  '灯火', '暮色', '夜色', '天边', '云层', '落叶', '尘埃', '影子',
]

/** 常识体检 —— 抓「电动车突突突」这类物理上不成立、但文风指标全绿的错。
 *
 *  为什么单独做：量具查的全是"文风"（比喻/破折号/句长/对话占比/动作密度），
 *  没有一条查"这件事在现实里成立吗"。实测整章里写「电动车声音响了一下，突突突地远了」——
 *  指标全绿，读者一秒出戏。
 *
 *  只放高置信、几乎不误报的规则；宁可漏，也不要满屏警告把真问题淹掉。
 */
const COMMON_SENSE_RULES = [
  { re: /(电动车|电瓶车|电动自行车)[^。！？\n]{0,24}(突突|轰的一声|油门|排气|尾气|加油)/, msg: '电动车用电机，没有排气声/油门/尾气' },
  { re: /(自行车)[^。！？\n]{0,16}(油门|打火|发动机)/, msg: '自行车没有油门/发动机' },
]
function lintCommonSense(text) {
  const src = String(text || '')
  const hits = []
  for (const r of COMMON_SENSE_RULES) {
    const m = src.match(r.re)
    if (m) hits.push({ rule: r.msg, snippet: m[0] })
  }
  return hits
}

function checkStyle(text) {
  /* 分句：保留两份。
   *
   * 剥掉首尾引号是为了让「他本想直说，转念一想…」这类自由间接句不被当成对话句（引号会粘到
   *   下一句开头：`。”韩照说`）。但**引号同时是判对话的唯一依据**——剥完再判
   *   `/^["「“']/` 永远判不中，dialoguePct 恒为 0。这个 bug 在两份实现里都躺了很久，
   *   所以实测第 3 章（真实对话句 17.5%）一直报 0.0%，自由间接/动作句跟着一起失真。
   *
   * 现在：文本用剥过的，对话判定用**剥之前的原文**，且只认开引号（「 “ " 『），
   *   不认闭引号 —— `”韩照说` 是叙述，不是对话。 */
  const rawSents = String(text || '').split(/[。！？…]+/)
  const sents = []
  const dialogueFlags = []
  /* ASCII 双引号开闭同形（"…"），只看"句首是不是引号"会把闭合引号当成开场：
   *   `问："…？` 之后的下一句是 `"` + 叙述 → 会被判成对话句。
   *   所以按**出现顺序的奇偶**判：前面已经有偶数个 → 这个 `"` 是开引号。
   *   中文引号「」“”『』开闭不同形，直接看字符即可。 */
  let asciiQuotesSeen = 0
  for (const raw of rawSents) {
    const s = raw.replace(/^[\s「」“”"']+|[\s「」“”"']+$/g, '')
    if (!s.length) continue
    const head = raw.trimStart()
    let isDialogue = false
    if (/^[「“‘『]/.test(head)) isDialogue = true
    else if (head[0] === '"') isDialogue = asciiQuotesSeen % 2 === 0
    asciiQuotesSeen += (raw.match(/"/g) || []).length
    sents.push(s)
    dialogueFlags.push(isDialogue)
  }

  const n = sents.length
  if (!n) return { pass: true, sents: 0, problems: [] }

  let motionSents = 0, motionVerbs = 0, dialogueSents = 0, freeIndirect = 0
  const consecutive = []
  let runStart = -1
  let prevMotion = false

  for (let i = 0; i < n; i++) {
    const s = sents[i]
    const isDialogue = dialogueFlags[i]
    if (isDialogue) dialogueSents++

    let mv = 0
    for (const v of CHECK_MOTION) mv += s.split(v).length - 1
    motionVerbs += mv

    const isMotion = mv > 0 && !isDialogue
    if (isMotion) {
      motionSents++
      if (prevMotion) {
        if (runStart < 0) runStart = i - 1
      } else if (runStart >= 0) {
        consecutive.push({ from: runStart + 1, to: i, count: i - runStart })
        runStart = -1
      }
    } else if (runStart >= 0) {
      consecutive.push({ from: runStart + 1, to: i, count: i - runStart })
      runStart = -1
    }
    prevMotion = isMotion

    if (!isDialogue && CHECK_FREE_INDIRECT.some((w) => s.includes(w))) freeIndirect++
  }
  if (runStart >= 0) consecutive.push({ from: runStart + 1, to: n, count: n - runStart })

  const tail = sents.slice(-3).join('')
  const symbolicHit = CHECK_SYMBOLIC.filter((w) => tail.includes(w))

  const motionPct = (motionSents / n) * 100
  const density = motionVerbs / n
  const freePct = (freeIndirect / n) * 100

  /* 【只报数，不下判决】
   *
   * 动作句占比 / 动作密度 / 自由间接占比 这三条，作者的实测结论是**区分度不足**：
   *   · 真书两章都是 0.07，分不出来（`文风体检.cjs` 文件头记着这件事）
   *   · 自由间接的门槛「≥8%」被判定是拿别人的密度卡自己（作者本书实测 1.2%）
   * 规则既然作废了，代码就不能还拿它当判决——否则每一章都会被一条已经被否决的规则
   * 判一次「像舞台剧本」，而模型为了过线去塞语气词（真发生过）。
   *
   * 所以 problems 现在只装**真的站得住的判定**：
   *   ① 连续 3 句以上纯动作（Editor's Choice 的 "choose one action in each set of two or more"）
   *   ② 象征性收尾（看着有意味，实际什么都没说）
   * 其余三个数照样返回，谁想看就看，但不构成 pass/fail。
   */
  const problems = []
  for (const c of consecutive) {
    if (c.count >= 3) {
      problems.push(`第 ${c.from}-${c.to} 句连续 ${c.count} 句纯动作 —— 一组动作只留一个`)
    }
  }
  if (symbolicHit.length) {
    problems.push(`结尾用了象征物（${symbolicHit.join('、')}）—— 看着有意味其实什么都没说，换成一句实打实的判断`)
  }
  // ③ 常识（只报最高置信的那几条，见 COMMON_SENSE_RULES）
  const commonSense = lintCommonSense(text)
  for (const h of commonSense) {
    problems.push(`常识：${h.rule}（「${h.snippet}」）`)
  }

  return {
    pass: problems.length === 0,
    sents: n,
    chars: String(text || '').length,
    // 下面三个是**观测值**，不是判据（见上面那段注释）
    motionPct: Number(motionPct.toFixed(1)),
    motionDensity: Number(density.toFixed(2)),
    freeIndirectPct: Number(freePct.toFixed(1)),
    dialoguePct: Number(((dialogueSents / n) * 100).toFixed(1)),
    consecutiveMotion: consecutive.filter((c) => c.count >= 3),
    symbolicHit,
    problems,
  }
}

/**
 * 细纲节奏体检 —— 查「连续独处节拍」。
 *
 * ## 为什么有这个
 *
 * 实测（同一场景、同一模型、只改设定）：
 *   纯独处（沈砚一个人在化妆间）  动作密度 0.55、对话句 0%
 *   加个门口保安搭两句话          动作密度 0.24、对话句 21%
 *   另一次：电梯（有沉默乘客）0.06 vs 殡仪馆一个人值夜班 0.47（8 倍）
 *
 * → 场景里没人说话时，写手只能用动作填。这就是"一步一步"。
 *
 * ## 判据
 *
 * · 连续独处节拍 <= 2
 * · 独处节拍占比 <= 60%
 */
/* 「在场：沈砚、韩照、林小满」→ ['沈砚','韩照','林小满']
 * 排除数量词/占位词（"四人""第七位客人"里前者不算人，后者算）。 */
const BEAT_NAME_NOISE = /^(在场|出场|人物|主要|四人|三人|两人|多人|众人|等人|大家|他们|她们|群众)$/
function splitNames(src) {
  return String(src || '')
    .split(/[、，,。.／/|｜\s]+/)
    .map((s) => s.replace(/[（()）「」“”"'\s]/g, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 8 && !BEAT_NAME_NOISE.test(s))
}

function checkBeats(planText) {
  const text = String(planText || '')

  /* 出场人物（章级兜底名单）。三种写法都认：
   *   `## 出场人物` 段 / 行内 `- 出场人物：甲、乙` / 行内 `- 角色：甲、乙`
   * 优先用**节拍内的（在场：…）**，兜底才用这份名单。 */
  let names = []
  const nameSources = [
    (text.match(/##\s*出场人物\s*\n+([^\n#]+)/) || [])[1],
    (text.match(/^\s*[-*]?\s*出场人物\s*[:：]\s*(.+)$/m) || [])[1],
    (text.match(/^\s*[-*]?\s*角色\s*[:：]\s*(.+)$/m) || [])[1],
  ]
  for (const src of nameSources) {
    if (!src) continue
    names = splitNames(src)
    if (names.length) break
  }

  /* 节拍段。两种写法：
   *   ① `## 节拍` 起一段（老模板）
   *   ② `- 节拍：` 起一行，缩进的编号条目跟在后面（现行模板）
   * 第二种以前完全不被识别 → 检查恒返回「跳过」，于是「节拍在场提示」只对第 1 章生效过。 */
  let raw = ''
  const bm = text.match(/##\s*节拍\s*\n([\s\S]*?)(?=\n##\s|$)/)
  if (bm) {raw = bm[1]}
  else {
    // 结尾用 (?![\s\S]) 而不是 $ —— 带 m 标志时 $ 只匹配行尾，惰性量词会立刻停住、捕到空串
    const bi = text.match(/^[ \t]*[-*]?[ \t]*节拍[ \t]*[:：][ \t]*([\s\S]*?)(?=\n[ \t]*[-*][ \t]*(?!\d)|(?![\s\S]))/m)
    if (bi) raw = bi[1]
  }
  if (!raw.trim()) return { pass: true, reason: '没有节拍段，跳过（细纲里加 `- 节拍：` 就能查）' }

  /* 节拍条目：`1. **标题**（在场：甲、乙）正文…`
   * 以前要求标题后面**立刻行尾**（`\s*$`），而现行模板标题后面还跟着（在场：…）和正文，
   * 于是永远匹配不上。现在只要求行首编号，标题可有可无。 */
  const starts = []
  const re = /^[ \t]*(\d+)[.、)][ \t]*(?:\*\*(.+?)\*\*)?/gm
  let m
  while ((m = re.exec(raw)) !== null) {
    starts.push({ idx: m.index, num: Number(m[1]), title: (m[2] || '').trim() })
  }
  if (!starts.length) return { pass: true, reason: '节拍不是编号列表（可能是箭头串），跳过' }

  const beats = []
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i]
    const e = i + 1 < starts.length ? starts[i + 1].idx : raw.length
    const body = raw.slice(s.idx, e)
    // 优先用拍内 `（在场：…）`——它比"整章名单里谁出现"精确得多（赵德海只是躺在墙角也算出场）
    const castMatch = body.match(/[（(][ \t]*在场[ \t]*[:：]([^）)]*)[）)]/)
    const cast = castMatch ? splitNames(castMatch[1]) : []
    const ppl = cast.length ? cast : names.filter((n) => body.includes(n))
    beats.push({ num: s.num, title: s.title, ppl, canTalk: ppl.length >= 2 })
  }

  // 连续独处
  let maxRun = 0, curRun = 0, runStart = -1
  const runs = []
  for (let i = 0; i < beats.length; i++) {
    if (!beats[i].canTalk) {
      curRun++
      if (runStart < 0) runStart = i
    } else {
      if (curRun > 0) { runs.push({ from: runStart + 1, to: i, len: curRun }); if (curRun > maxRun) maxRun = curRun }
      curRun = 0; runStart = -1
    }
  }
  if (curRun > 0) { runs.push({ from: runStart + 1, to: beats.length, len: curRun }); if (curRun > maxRun) maxRun = curRun }

  const soloCount = beats.filter((b) => !b.canTalk).length
  const problems = []
  if (maxRun >= 3) {
    problems.push('连续 ' + maxRun + ' 个节拍没人说话（第 ' + runs.filter(r => r.len === maxRun)[0]?.from + ' 拍起）—— 写手只能用动作填，实测动作密度会到 0.45+')
  }
  if (soloCount / beats.length > 0.6) {
    problems.push('独处节拍占 ' + Math.round((soloCount / beats.length) * 100) + '%（' + soloCount + '/' + beats.length + '）—— 超过 60%，整章会像流水账')
  }

  return {
    pass: problems.length === 0,
    beats: beats.length,
    soloCount,
    soloPct: Math.round((soloCount / beats.length) * 100),
    maxConsecutiveSolo: maxRun,
    soloRuns: runs.filter((r) => r.len >= 3),
    problems,
  }
}





// ===== 知识库检索（WuQiao Agent API 桥接——纯向量/FTS，0 LLM 成本） =====
// 按需装配：默认开启（长上下文全量塞会稀释中段信息；按需检索是同类写作工具的常见做法）。
//   论文《Lost in the Middle》也指出：全量塞会让中段信息降级。NOVEL_KB_AUTO=off 可关。
/* 端口不是硬编码 18080：被别的软件占用时主进程会退到空闲端口并写进环境变量/端口文件。
 *   同一个进程里的工具直接读 env 就够；文件候选只给手动启动的旧场景。 */
function readApiPort() {
  const fromEnv = Number(process.env.WUQIAO_API_PORT)
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv
  const candidates = [
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'WuQiao', 'wuqiao-api-port.json'),
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'wuqiao', 'wuqiao-api-port.json'),
    path.join(require('os').homedir(), '.wuqiao', 'wuqiao-api-port.json'),
  ]
  for (const f of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (Number.isInteger(data.port) && data.port > 0) return data.port
    } catch { /* 继续找 */ }
  }
  return 18080
}
const KB_API_PORT = readApiPort()
const KB_API_BASE = `http://127.0.0.1:${KB_API_PORT}`
const KB_AUTO_INJECT = process.env.NOVEL_KB_AUTO !== 'off'   // 默认开启（2026-08-09 从"=on 才开"改为"≠off 即开"）
const KB_INJECT_MAX = 800                                    // 注入总长上限（字）
/** 读 WuQiao Agent API token */
function readApiToken() {
  // 根治（适配新引擎）：electron spawn serve 时经 env 传 WUQIAO_API_TOKEN——
  //   单一来源、零路径猜测（wuqiao serve 是工具运行进程——env 天然随进程）。文件候选仅兼容旧版/手动启动。
  if (process.env.WUQIAO_API_TOKEN) return process.env.WUQIAO_API_TOKEN
  const candidates = [
    // 补：实测 token 在这里（大写 WuQiao + vcache/wuqiao 两级子目录）。
    //   原来三条候选分别是 wuqiao/vcache/wuqiao、wuqiao/、WuQiao/ ——**没有一条对上**。
    //   碰巧能读到是因为 Windows 路径不区分大小写：'wuqiao' 能打开 'WuQiao' 目录，
    //   于是第一条 `wuqiao/vcache/wuqiao/...` 实际命中了真实位置。
    //   但这是运气——换到大小写敏感的文件系统（Linux/Mac 部署、或 WSL 里跑）就会直接失效。
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'WuQiao', 'vcache', 'wuqiao', 'wuqiao-api-token.json'),
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'wuqiao', 'vcache', 'wuqiao', 'wuqiao-api-token.json'),
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'wuqiao', 'wuqiao-api-token.json'),
    path.join(require('os').homedir(), 'AppData', 'Roaming', 'WuQiao', 'wuqiao-api-token.json'),
    // Linux / macOS 部署时的常见位置（顺便补上，纯增量、不影响现有行为）
    path.join(require('os').homedir(), '.config', 'WuQiao', 'wuqiao-api-token.json'),
    path.join(require('os').homedir(), '.wuqiao', 'wuqiao-api-token.json'),
  ]
  for (const f of candidates) {
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (data.token) return data.token
    } catch { /* 继续找 */ }
  }
  return null
}

/** 调 WuQiao Agent API（POST）——返回 data 字段 */
async function apiPost(pathname, body = {}) {
  const token = readApiToken()
  if (!token) throw new Error('WuQiao 未启动（找不到 API token）')
  const res = await fetch(`${KB_API_BASE}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-agent-token': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`WuQiao API ${res.status}`)
  const j = await res.json()
  if (!j.success) throw new Error(`WuQiao API 错误: ${j.error || '未知'}`)
  return j.data
}

/** 建书（WuQiao 书架 Documents/WuQiao/小说/ 下）——返回项目路径
 *  兜底：以前整段挂在 apiPost 上——知识库服务(127.0.0.1:18080)没起就直接抛异常，
 *  连本地建书都做不了（实测 ECONNREFUSED）。现在服务端不可用时走纯本地建书：
 *  目录 + 3md + 细纲 + 素材库全建好，服务恢复后再由 Electron 侧接管打开。
 */
async function createProject(name, genre = '', targetAudience = '') {
  const booksDir = path.join(require('os').homedir(), 'Documents', 'WuQiao', '小说')
  const projPath = path.join(booksDir, name)
  let viaServer = true
  try {
    const data = await apiPost('/api/project/create', { name, path: booksDir, genre, targetAudience })
    return finishCreate(data?.project?.path || projPath)
  } catch (e) {
    viaServer = false
    console.warn('[novel-core] WuQiao 服务未就绪，改本地建书（稍后可重开项目）:', e instanceof Error ? e.message : String(e))
    // 本地建书：建目录与骨架文件（幂等——已存在不覆盖）
    try {
      fs.mkdirSync(novelInfoDir(projPath), { recursive: true })
      fs.mkdirSync(chapterDir(projPath), { recursive: true })
      if (!readFileSafe(path.join(novelInfoDir(projPath), '世界观.md'))) {
        writeFileSafe(path.join(novelInfoDir(projPath), '世界观.md'), `# ${name}\n\n## 题材\n${genre || '（待填）'}\n\n## 目标读者\n${targetAudience || '（待填）'}\n\n## 世界背景\n- \n\n## 力量体系\n- \n\n## 金手指设定\n- \n`)
      }
      if (!readFileSafe(path.join(novelInfoDir(projPath), '人物库.md'))) {
        writeFileSafe(path.join(novelInfoDir(projPath), '人物库.md'), `# 人物库 · ${name}\n\n## 角色名（定位）\n- **定位**：（一句话）\n- **性格**：｜**关系**：｜**成长线**：\n- **当前状态**：境界/位置/目标进度\n`)
      }
      if (!readFileSafe(path.join(novelInfoDir(projPath), '章节摘要.md'))) {
        writeFileSafe(path.join(novelInfoDir(projPath), '章节摘要.md'), `# 章节摘要 · ${name}\n\n（写完每章自动回灌）\n`)
      }
      finishCreate(projPath)
      return projPath
    } catch (e2) {
      throw new Error(`建书失败（本地与服务端都不通）：${e2 instanceof Error ? e2.message : String(e2)}`)
    }
  }
  function finishCreate(p) {
    try { ensureAuthorIntent(p) } catch { /* 不阻塞建书 */ }
    try { ensureStyleMemory(p) } catch { /* 不阻塞建书 */ }
    try { ensureMaterialLibrary(p) } catch { /* 不阻塞建书 */ }
    // 原来写的是 `try { apiPost(...) } catch {}`。
    //   apiPost 是 async，返回 Promise——try/catch 根本抓不到异步 rejection。
    //   建书成功后 open 请求一旦失败（端口不通/超时/token 失效），
    //   就变成进程级 unhandledRejection，wuqiao serve（Bun/Node 默认）直接终止，
    //   整场会话的写章全部中断。必须显式 .catch。
    if (viaServer) { apiPost('/api/project/open', { projectPath: p }).catch(() => { /* 不阻塞建书 */ }) }
    return p
  }
}

/** 检索知识库（返回格式化文本块；失败/无结果返回空串——绝不注入劣质内容） */
async function searchKnowledge(query, topK = 3) {
  try {
    const token = readApiToken()
    if (!token) return ''
    const url = `${KB_API_BASE}/api/kb/search?q=${encodeURIComponent(query)}&top_k=${topK}`
    const res = await fetch(url, {
      headers: { 'x-agent-token': token },
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return ''
    const data = await res.json()
    if (!data.success) return ''
    const results = data.data || []
    if (results.length === 0) return ''
    const blocks = results.map((r, i) =>
      `【块${i + 1}·来源:${r.fileName || '?'}】\n${(r.text || '').slice(0, 400)}`
    )
    let out = blocks.join('\n\n')
    if (out.length > KB_INJECT_MAX) out = out.slice(0, KB_INJECT_MAX)
    return out
  } catch { return '' }
}

// ===== 动态文风记忆（Phase 3——腾讯 L4 画像层：纯文件可白盒，写章前限量注入） =====
//
// 修两个**一直存在、从没人报错**的注入缺陷
//
// 背景：核实助手的「文风渠道」自述时，我拿真文件跑了一遍 readStyleMemory()，
//   发现返回 1207 字符，而文件实际 6864 字符。查下去是两个叠在一起的毛病：
//
// 【毛病 1】L4 / 本书手法库 / 叙事声音卡 **一个字都不收**
//   原来的段收集只认 L1 / L2 / L3：
//     if (line.startsWith('## L1')) current = 'L1'
//     else if (line.startsWith('## L2')) current = 'L2'
//     else if (line.startsWith('## L3')) current = 'L3'
//     else if (line.startsWith('## ')) current = 'other'      ← 其余全丢
//   而这本书的「本书手法库」（看纸/听/晾墨/账/顿点，带章节引用，1405 字符）
//   和「L4 优质段落」（笔力示范，772 字符）都落在 other 里 —— **助手从来没见过它们**。
//   讽刺的是 L4 的注释写着「写章时注入模仿其笔力」，实际从没注入过。
//
// 【毛病 2】STYLE_INJECT_MAX = 1200，但 L1 本身就 2746 字符
//   超预算的兜底是 `out.slice(0, 1200)` —— **字面上腰斩**，
//   把 L1 后半段（三拍句用法、节奏校准、burst 的来龙去脉）整段切掉。
//   而代码注释明明写着「绝不腰斩半条规则」——那条纪律只对 L3 生效，L1 没享受到。
//
// 修法：
//   ① 段收集扩到 L4 + 手法库 + 叙事声音卡（按 `## ` 标题原文收，不再枚举 L1-L3）
//   ② 预算提到 4000，并且**按段分配**而不是一刀切：
//        L1 硬规则   给足（它是最硬的约束，被腰斩等于没写）
//        手法库      次优先（最实操，写细节时直接套）
//        L4 段落     再次（笔力示范）
//        L2 / L3     有就带上，超预算时从这两处先减
//   ③ **任何一段被切都必须留痕**（结尾写「已超出预算，XX 段被截断」），
//      不许静默腰斩 —— 今天查出来的两个毛病，共同点就是「静默」。
//   够不够的实测：L1 2746 + 手法库 1405 + 叙事声音卡 234 + L2 精简后 ~450 + L3 485 + L4 772 ≈ 6092
//   6000 装不下全部，但装得下「L1 + 手法库 + 叙事声音卡 + L4 + L2」≈ 5607，
//   只牺牲 L3（可滚动的那层）——这是有意的取舍：**硬约束和笔力示范优先于逐条正反例**。
const STYLE_INJECT_MAX = 6000  // 注入上限（字）

/**
 * 读 文风记忆.md
 *
 * 返回结构（按优先级拼，超预算时从低优先级处减）：
 *   L1 硬规则 → 本书手法库 → L4 优质段落 → L2 偏好 → L3 正反例
 */
function readStyleMemory(dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '文风记忆.md')
  const content = readFileSafe(file)
  if (!content.trim()) return ''

  // 段收集重写：不再枚举 L1/L2/L3，改成「按 ## 标题原文分桶」。
  //   这样新增段落（手法库、叙事声音卡、以后加的）不会因为没在枚举列表里被静默丢掉。
  const lines = content.split('\n')
  const buckets = new Map() // 标题原文 → 行数组
  let currentKey = null
  for (const rawLine of lines) {
    // 文件是 CRLF，split('\n') 之后每行末尾带 '\r'。
    //   注意：`/^##\s+(.+)$/` 匹配不到任何标题（返回 0 字符注入）。
    //   原因：JS 正则的 `.` **不匹配行终止符**，而 `\r` 正是行终止符之一
    //   （\n \r \u2028 \u2029）。所以 `(.+)` 在 \r 之前就停了，`$` 又要求紧接着是末尾 → 失败。
    //   修法：先把 \r 剥掉再匹配。别靠 `\s*$` 兜，那只是碰巧能过，语义还是错的。
    const line = rawLine.replace(/\r$/, '')
    const m = /^##\s+(.+)$/.exec(line)
    if (m) {
      currentKey = m[1].trim()
      if (!buckets.has(currentKey)) buckets.set(currentKey, [line])
      else buckets.get(currentKey).push(line)
      continue
    }
    if (currentKey) buckets.get(currentKey).push(line)
    // 第一个 ## 之前的（# 文风记忆 + 引语）不进注入——那是给人看的
  }

  // 没有 `##` 标题时不再直接返回空：作家可能就把偏好写成一段话。
  //   只剥掉文件标题和引用说明，正文照常注入（有预算就截断并留痕）。
  if (buckets.size === 0) {
    const body = content
      .replace(/^#.*$/gm, '')
      .replace(/^\s*>\s?.*$/gm, '')
      .trim()
    if (!body) return ''
    return body.length > STYLE_INJECT_MAX
      ? body.slice(0, STYLE_INJECT_MAX - 40) + '\n…（文风记忆过长已截断）'
      : body
  }

  /** 按标题前缀找一个段（返回带标题的全文，找不到返回 ''） */
  const used = new Set()
  const section = (prefix) => {
    for (const [k, v] of buckets) {
      if (k.startsWith(prefix)) {
        used.add(k)
        return v.join('\n').trim()
      }
    }
    return ''
  }

  // 空段过滤（模板占位「（空——待作家补充）」不注入，浪费预算）
  const nonEmpty = (s) => !!s && !s.includes('（空') && !/^##[^\n]*\n*\s*$/.test(s)

  const secL1 = section('L1')
  const secTech = section('★★★ 本书手法库') || section('本书手法库')
  const secVoice = section('叙事声音卡')
  const secL4 = section('L4')
  const secL2 = section('L2')
  const secL3 = section('L3')

  /* 作家自己加的 `## 我的偏好` / `## 额外规则` 不能被静默丢掉。
     以前只认 L1/L2/L3/L4/手法库/声音卡六种标题，新加一段写多少都没人读。
     这里把没被上面认领的段落按文件顺序收起来，排在 L4 后面、L2 前面。 */
  const customText = [...buckets]
    .filter(([k]) => !used.has(k))
    .map(([, v]) => v.join('\n').trim())
    .filter(nonEmpty)
    .join('\n\n')

  // L3 按示例块拆（超预算时整块丢，不腰斩半条）
  const l3Blocks = secL3
    ? secL3.split(/### 示例/).filter((e) => e.trim()).map((e) => '### 示例' + e)
    : []

  // 优先级：L1 > 手法库 > L4 > 自定义段 > L2 > L3
  //   理由：L1 是硬约束（被切等于没写）；手法库最实操（写细节直接套）；
  //        L4 是笔力示范；作家自己加的段落是显式意图；L2 是偏好；L3 是逐条正反例（可滚动）
  const parts = []
  if (nonEmpty(secL1)) parts.push(secL1)
  if (nonEmpty(secTech)) parts.push(secTech)
  if (nonEmpty(secVoice)) parts.push(secVoice)
  if (nonEmpty(secL4)) parts.push(secL4)
  if (nonEmpty(customText)) parts.push(customText)
  if (nonEmpty(secL2)) parts.push(secL2)

  let out = parts.join('\n\n')
  let dropped = []

  // 超预算时从最低优先级开始减：先 L3（整块从旧到新丢），再 L2，再 L4，最后才动手法库
  const rebuild = (l3Keep) => {
    const p = []
    if (nonEmpty(secL1)) p.push(secL1)
    if (nonEmpty(secTech)) p.push(secTech)
    if (nonEmpty(secVoice)) p.push(secVoice)
    if (nonEmpty(secL4)) p.push(secL4)
    if (nonEmpty(customText)) p.push(customText)
    if (nonEmpty(secL2)) p.push(secL2)
    if (l3Keep && l3Keep.length) p.push('## L3 正反例\n' + l3Keep.join('\n'))
    return p.join('\n\n')
  }

  // ① 先试着把 L3 全带上
  let l3Keep = l3Blocks.slice()
  out = rebuild(l3Keep)
  if (out.length > STYLE_INJECT_MAX && l3Keep.length) {
    // ② L3 逐块丢（丢最旧的），直到装得下或只剩一块
    while (out.length > STYLE_INJECT_MAX && l3Keep.length > 1) {
      l3Keep.shift()
      out = rebuild(l3Keep)
    }
    if (out.length > STYLE_INJECT_MAX && l3Keep.length) {
      l3Keep = []
      dropped.push('L3 正反例（全文）')
      out = rebuild(l3Keep)
    }
  }
  // ③ 还超 → 丢 L2
  if (out.length > STYLE_INJECT_MAX && nonEmpty(secL2)) {
    dropped.push('L2 偏好（全文）')
    // 用一个不含 L2 的重建
    const p = []
    if (nonEmpty(secL1)) p.push(secL1)
    if (nonEmpty(secTech)) p.push(secTech)
    if (nonEmpty(secVoice)) p.push(secVoice)
    if (nonEmpty(secL4)) p.push(secL4)
    if (nonEmpty(customText)) p.push(customText)
    if (l3Keep && l3Keep.length) p.push('## L3 正反例\n' + l3Keep.join('\n'))
    out = p.join('\n\n')
  }
  // ④ 最后兜底：仍然超就硬切，但**必须留痕**（今天查的两个毛病共同点就是静默）
  if (out.length > STYLE_INJECT_MAX) {
    out = out.slice(0, STYLE_INJECT_MAX - 40)
    dropped.push('（超出预算，尾部硬截断）')
  }
  if (dropped.length) {
    out += '\n\n⚠ 文风记忆超出注入预算 ' + STYLE_INJECT_MAX + ' 字符，以下被省略：' + dropped.join('、')
  }
  return out
}

// ===== 角色语气档案（从已写章节反推，不靠手填）=====
const VOICE_PROFILE_INJECT_MAX = 800

/**
 * 读 `小说资料/角色语气档案.md`。
 *
 * 以前的取法是「只留 `- ` 或 `【` 开头的行」——那是给工具生成格式写的，
 * 作家手写成 `## 林舟` + 段落时，整份档案会被判成空，写了也读不到。
 * 现在只剥掉标题、引用说明和 HTML 注释，正文原样保留；限长在调用处决定。
 */
function readVoiceProfile(dir = projectDir(), maxChars = VOICE_PROFILE_INJECT_MAX) {
  const raw = readFileSafe(path.join(novelInfoDir(dir), '角色语气档案.md'))
  if (!raw.trim()) return ''
  const body = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      if (!t || t.startsWith('>')) return false
      // 只去掉文件大标题，`## 林舟` 这类角色标题必须保留。
      if (/^#\s*角色语气档案(?=\s|$|（)/.test(t)) return false
      return true
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!body) return ''
  return body.length > maxChars
    ? body.slice(0, maxChars) + '\n…（档案过长已截断）'
    : body
}

// ===== 创作罗盘（P0-2 ——整本书的长期承诺，防越写越偏） =====
const AUTHOR_INTENT_INJECT_MAX = 1200  // 注入上限（字）——文件小，全量注入

/** 创作罗盘文件路径（小说资料/author_intent.md） */
function authorIntentFile(dir = projectDir()) {
  return path.join(novelInfoDir(dir), 'author_intent.md')
}

/** 读创作罗盘（限量注入）——空模板不注入：剥掉标题/引语后，
 *  若所有内容行仍是建书模板的括号占位符（去掉列表符后以（开头）→ 视为未填写，零注入
 *  实测教训：模板行是"- （内容）"短横带空格，必须先剥列表符再判断 */
function readAuthorIntent(dir = projectDir()) {
  const content = readFileSafe(authorIntentFile(dir))
  if (!content.trim()) return ''
  const bodyLines = content.split('\n').map(l => l.trim()).filter(l =>
    l && !l.startsWith('#') && !l.startsWith('>'))
  const isFilled = bodyLines.some(l => !l.replace(/^[-*•\s]+/, '').startsWith('（'))
  if (!isFilled) return ''
  return content.length > AUTHOR_INTENT_INJECT_MAX
    ? content.slice(0, AUTHOR_INTENT_INJECT_MAX) + '\n…（已截断）'
    : content
}

/** 建书时生成创作罗盘模板（已存在则不覆盖——作家随时可改） */
function ensureAuthorIntent(dir = projectDir()) {
  const file = authorIntentFile(dir)
  if (readFileSafe(file).trim()) return false
  writeFileSafe(file, `# 创作罗盘（作者意图）

> 这本书的"北极星"。写每一章前都要读——防止 AI 跑偏、作者忘初心。
> 作家可以随时修改；修改后下一章自动生效。

## 全书一句话承诺
（这本书到底给读者什么？一句话——写章时任何偏离它的情节都要警惕）

## 核心卖点
- （读者为什么追这本书——写章时保持这些吸引力）

## 必须保留的设定（写章时不可违背）
- （金手指/核心规则/关键伏笔——写章时不可遗忘或悄悄改变）

## 必须避免的坑（写章时不可出现）
- （读者反感的雷点/已踩过的坑——写章时不可再犯）

## 当前主线（近 3 章推进什么）
- （写章前确认主线方向——防止拐到支线收不回来）
`)
  return true
}

/** 建书时生成默认文风记忆（已存在则不覆盖，之后由 novel_update_style 更新）。
 *  默认取通用网文好文笔基准：具体、感官、精准、节奏，来自公开写作常识与编辑经验；
 *  L2–L4 留空，随作家改稿累积。
 */
function ensureStyleMemory(dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '文风记忆.md')
  if (readFileSafe(file).trim()) return false
  writeFileSafe(file, `# 文风记忆

> 这本书的文风起点（通用网文好文笔基准）。作家改稿/认可段落后由 novel_update_style 更新——越用越贴你的口味。

## L1 硬规则（写章必须遵守）
- 标点制式：对话用双引号 " "（不用直角引号「」——全书统一）
- 具体优先：动作/物件/数字代替形容词（"他撞开锈死的铁门"不是"他用力打开了门"）
- 感官锚点：每段有可感的细节（视觉/听觉/触觉——不是抽象感受）
- 动词精准：普通词优先（走/跑/看/说）——不堆副词修饰
- 节奏：长短句交替——短句砸点——叙述默认逗号长句（20-30 字）
- 反 AI 味：比喻节制/不套话/不总结升华（详见 skill 禁词表——自动注入）
- 对话口语化：角色说话有身份

## L2 偏好（待作家补充——改稿时记录）
（空——作家第一次改稿后由 novel_update_style 写入）

## L3 正反例（改稿学习——最新 3 条）
（空——作家改稿后记录）

## L4 优质段落（笔力示范——作家认可后写入）
（空——作家认可后记录）
`)
  return true
}

// ===== 素材库（内容层——作家亲手填的专属细节；用"素材档案柜"思路做数字化） =====
// 原则：AI 没在真实生活里住过合租屋、没挤过早晚高峰，它的细节只能来自语料平均值；
// 作家喂一条真细节，这本书就多一分"只有你会这样写"。
const MATERIAL_FILE = '小说资料/素材库.md'
const MATERIAL_INJECT_MAX = 800  // 注入上限（字）——与知识库同款限量，防注意力稀释

/** 素材库文件路径 */
function materialFile(dir = projectDir()) {
  return path.join(novelInfoDir(dir), '素材库.md')
}

/** 建书时生成素材库模板（幂等：已存在/已填写不覆盖——作家随时可改） */
function ensureMaterialLibrary(dir = projectDir()) {
  const file = materialFile(dir)
  if (readFileSafe(file).trim()) return false
  writeFileSafe(file, `<!-- 素材库：这本书的专属细节——作家亲手填。
为什么：AI 没住过合租屋、没挤过早晚高峰——它写细节只能从语料里捡平均值。
你填一条真实的细节，这本书就多一分"只有你会这样写"。
填写原则：真实、具体、有画面感。宁可一句真话，不要十句套话。
用法：写章时自动限量注入（≤800字），AI 会优先使用这里的细节。
不想填就删掉这个文件，没有任何影响。 -->
# 素材库（这本书的专属细节）

## 一、真实经历/记忆（可改头换面写进书里）
- 

## 二、场景细节（房间/街道/公司/气味/声音/物件——你亲眼见过的）
- 

## 三、人物的生活痕迹（口头禅/小习惯/随身物件/最怕什么）
- 

## 三之二、角色语气档案（最高优先级）
<!-- 一人一行，填了写章自动注入（≤800字，填太多会截）。套这个格式换名字：
     角色名（身份·性格）|口头禅：「…」「…」每章 1~2 处|语气习惯：一句话|忌：不说什么
     克制型填「每章 0~1 处」——不说软话也是人设，不是缺陷。
     原理与 5 位真人声音卡：小说资料/语气卡.md -->
- 角色A（身份·性格）|口头禅：「…」「…」每章 1~2 处|语气习惯：一句话|忌：不说什么
- 角色B（身份·性格）|口头禅：「…」每章 0~1 处（克制型）|语气习惯：一句话|忌：不说什么

## 四、专属意象（这本书反复出现的东西——某种光/声音/某条路/某件旧物）
- 

## 五、有味道的对话（你听过/说过的，值得抄进书里的）
- 

## 六、只有这个题材才有的细节（合租屋/矿场/旧书店——外行写不出的）
- 
`)
  return true
}

/** 读素材库（限量注入；未填写/只有模板 → 返回空串，不注入零成本） */
function readMaterialLibrary(dir = projectDir()) {
  const raw = readFileSafe(materialFile(dir))
  if (!raw.trim()) return ''
  // 去模板噪音：HTML 注释（引导文字）/标题/引用行——剩下的是作家填的真实内容
  const cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#.*$/gm, '')
    .replace(/^\s*>\s?.*$/gm, '')
  // 占位行剔除：模板自带的示例（"角色A/角色B/…"）不是作家填的。
  //   判据收紧——只剔「角色A/角色B」开头 或 口头禅全是省略号的示例行；
  //   作家真填的行里也会写「每章 1~2 处」，不能拿那种共性词当占位判据。
  // 不能用 `正则A || 正则B` 判断：两个 RegExp 对象的逻辑或恒等于第一个，
  //   第二条判据永远不会生效。必须分别 test。
  const PLACEHOLDER_NAME = /^\s*-\s*角色[AB]（/
  const PLACEHOLDER_VAGUE = /「…」「…」|「…」|「…」(?:\s*\|\s*语气习惯)/
  // 新增：只填了下划线/全角占位符的空壳行也要剔。
  //   背景：给素材库加了四栏空格（物品/声音气味/人物习惯/不写的），模板里写的是 `- ＿`。
  //   实测这行被原样注入了 4 次——既占预算又难看，而且模型可能把它当"作家写了这一条"。
  //   判据：去掉 "- " 前缀和空白后，如果只剩占位符号（＿ _ - — … 或空），就不算内容。
  const PLACEHOLDER_EMPTY = /^\s*-\s*[＿_\-—…\s]*$/
  const isPlaceholder = (l) =>
    PLACEHOLDER_NAME.test(l) || PLACEHOLDER_VAGUE.test(l) || PLACEHOLDER_EMPTY.test(l) || !/^\s*-\s+\S/.test(l)
  const realLines = cleaned.split('\n').filter((l) => !isPlaceholder(l))
  const hasFilled = realLines.some((l) => /^\s*-\s+\S/.test(l))
  if (!hasFilled) return ''
  let out = realLines.join('\n').trim()
  if (out.length > MATERIAL_INJECT_MAX) out = out.slice(0, MATERIAL_INJECT_MAX) + '\n…（素材库截断）'
  return out
}

// ===== 真人细节样本 =====
//
// `小说资料/真人细节样本.md` 存的是从成品原文摘出的细节句，用来对照质感。
// 该文件必须在 read_state 的注入列表里，否则助手看不到。
//
// 不并进素材库：素材库是本书自己的设定细节，写的时候拿来用；
// 真人细节样本是别人怎么写的参照，只比质感，不抄内容。混在一起会分不清用途。
// 注入时只取「原文行」，不取说明文字
//   那个文件一半篇幅是"为什么要这么做"的说明（给人看的）。
//   注入只留 `- ` 开头的原文行 + 它们所属的 `## 出处` 标题，其它全剥。
const DETAIL_SAMPLE_FILE = '小说资料/真人细节样本.md'
const DETAIL_SAMPLE_INJECT_MAX = 900 // 7 条约 400 字，留足余量

/** 读真人细节样本（只取原文条目 + 出处标题；说明文字不注入） */
function readRealDetailSamples(dir = projectDir()) {
  const file = path.join(novelInfoDir(dir), '真人细节样本.md')
  const raw = readFileSafe(file)
  if (!raw.trim()) return ''

  const keep = []
  let sawItem = false
  for (const line of raw.split('\n')) {
    const t = line.replace(/\r$/, '').trim()
    if (!t) continue
    // 出处标题（每本书一节）
    if (/^##\s+/.test(t)) {
      const title = t.replace(/^##\s+/, '').trim()
      // 只保留书名的那些节；"怎么用"这种说明节不要
      if (!/怎么用|说明|为什么|使用|来源|注意/.test(title)) {
        keep.push('## ' + title)
      }
      continue
    }
    // 原文条目
    if (/^-\s+\S/.test(t)) {
      keep.push(t)
      sawItem = true
      continue
    }
    // 其它（> 引语、``` 代码、--- 分隔）全部丢弃
  }

  if (!sawItem) return ''

  let out = keep.join('\n').trim()
  if (out.length > DETAIL_SAMPLE_INJECT_MAX) {
    out = out.slice(0, DETAIL_SAMPLE_INJECT_MAX) + '\n…（真人细节样本截断）'
  }
  return out
}

// ===== 人物库按需装配（命中角色完整注入，未命中只列名称） =====
// 0 LLM：按 requirement 词重叠 + 角色名命中判断相关度——长篇 20+ 角色不全塞，注意力聚焦本章相关
const CHARACTER_MATCH_MAX = 1200  // 完整注入上限（字）

/** 按需装配人物库：命中角色完整小节 + 未命中角色名称列表 */
function assembleCharacters(requirement, maxChars = CHARACTER_MATCH_MAX, dir = projectDir()) {
  const content = readFileSafe(path.join(novelInfoDir(dir), '人物库.md'))
  if (!content.trim()) return ''
  // 按 ## 分节
  const sections = []
  let cur = null
  for (const line of content.split('\n')) {
    const m = line.match(/^##\s+(.+)/)
    if (m) { cur = { title: m[1].trim(), lines: [line] }; sections.push(cur) }
    else if (cur) cur.lines.push(line)
  }
  if (sections.length === 0) return content.slice(0, maxChars)

  const req = requirement || ''
  // 命中判断用 2-gram 词重叠（单字重叠太宽松——"角色/具体"等通用字会误命中）：
  //   至少 2 个双字词出现在角色卡才算相关（"城市夜景"是词，"色"是通用字）
  const reqBigrams = []
  for (let i = 0; i < req.length - 1; i++) {
    const bg = req.slice(i, i + 2)
    if (/[\u4e00-\u9fa5]/.test(bg[0]) && /[\u4e00-\u9fa5]/.test(bg[1])) reqBigrams.push(bg)
  }
  const hit = sections.map(s => {
    const body = s.lines.join('\n')
    const titleHit = req.includes(s.title) || s.title.split(/[（(]/)[0].trim().length > 1 && req.includes(s.title.split(/[（(]/)[0].trim())
    const overlap = new Set(reqBigrams.filter(bg => body.includes(bg))).size
    return { s, hit: titleHit || overlap >= 2, score: overlap }
  })

  const hits = hit.filter(h => h.hit).sort((a, b) => b.score - a.score)
  const misses = hit.filter(h => !h.hit)

  /* 主角卡永远排在最前、且有保底：按重叠分排序时主角可能落在命中列表末尾，
     预算一满就被 `break` 掉，写手只拿到「- 林哲」一个名字，然后自己编人设。
     判据只认人物库自己的定位括注（`## 林哲（主角）` / `（男主）` / `（女主）` / `（主人公）`）。 */
  const isLead = (title) => /[（(]\s*(主角|男主|女主|主人公)\s*[)）]/.test(String(title || ''))
  const leads = hits.filter(h => isLead(h.s.title))
  const others = hits.filter(h => !isLead(h.s.title))
  const ordered = [...leads, ...others]

  let out = ''
  // 命中角色完整卡（限总量）；主角卡即使超预算也保到上限，并注明被截断
  for (const h of ordered) {
    const block = h.s.lines.join('\n')
    const budgetLeft = maxChars - out.length
    if (budgetLeft <= 0) break
    if (block.length <= budgetLeft) {
      out += block + '\n\n'
      continue
    }
    if (leads.includes(h)) {
      // 截断落在行边界上：人物卡是行结构的，切在句子中间读起来像丢字
      const cut = block.lastIndexOf('\n', budgetLeft)
      const keep = cut > 200 ? block.slice(0, cut) : block.slice(0, budgetLeft)
      out += keep.trimEnd() + '\n（主角卡超出人物库注入预算，以上为截断）\n\n'
    }
    break
  }
  // 未命中角色只列名称（防"忘了有这人"）
  if (misses.length > 0) {
    out += '### 其他角色（本章未涉及）\n' + misses.map(h => `- ${h.s.title.split(/[（(]/)[0].trim()}`).join('\n') + '\n'
  }
  return out.trim()
}

// ===== 落盘前规则扫描（advisory，不阻断——InkOS 11条零LLM成本规则 + 计数一致性启发式） =====
// 定位：确定性 lint，非阻断——警告返回给助手自行修正后重新提交 text（spot-fix 思路，绝不整章重写）。
// 规则来源：novel-style/references/forbidden.md（Tier1）+ AI文避坑调研报告 §4.4。
// 改 forbidden.md 时同步这里的 tier1 列表（两处单源，注释互指）。
const LINT_TIER1_WORDS = [
  // 身体反应模板
  '瞳孔骤缩', '瞳孔收缩', '指节泛白', '脊背发凉', '心头一震', '眸光一闪', '眼神一凛',
  '勾起一抹', '眼中闪过一丝', '脸色发灰',
  // 环境套话/廉价比喻
  '空气里弥漫着', '像是被什么东西击中', '仿佛时间都静止', '像一块', '钻进骨头缝',
  // 总结腔/情绪命名
  '这一刻他明白了', '他终于明白了', '深吸一口气，眼神变得坚定', '心底涌起一股',
  '这一夜，注定', '更大的风暴即将来临', '人生就是这样',
  // 报告腔/元叙事
  '首先', '其次', '再者', '综上所述', '总而言之', '值得注意的是',
  // 平台 cliche_ratio 高频模板（阿里云/火山权威）
  '不由得一愣', '愣在原地', '眉头紧锁', '眉头微皱', '嘴角微微上扬',
]
const LINT_FATIGUE_WORDS = ['忽然', '竟然', '不禁', '猛地', '瞬间', '霎那间']  // 每3000字各≤1

/** 中文数字→数值（计数一致性检查用；支持 一~九十九） */
function cnNumToValue(s) {
  const m = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 }
  if (/^\d+$/.test(s)) return parseInt(s)
  if (s === '十') return 10
  if (s.startsWith('十')) return 10 + (m[s[1]] ?? 0)
  if (s.endsWith('十')) return (m[s[0]] ?? 0) * 10
  if (s.includes('十')) return (m[s[0]] ?? 0) * 10 + (m[s[2]] ?? 0)
  return m[s] ?? NaN
}

/**
 * 章节正文规则扫描——返回 {pass, warnings:[{rule, hits:[样本]}]}
 * 全部规则可机器判定、零 LLM 成本；误报由助手人工复核（advisory，不阻断落盘）
 */
/**
 * 量具规则 → prompts/l0-core.md 的哪一条
 *
 * 为什么：L0 有二十多条，量具报「句子太碎 / 开场过载 / 回声词」，
 * 人不知道去改哪一条，改完也不知道哪个数会动。这张表就是那条索引。
 * 没列到的规则说明 L0 里没有对应条款——那说明规则是量具自己长出来的，
 * 要么补进 L0，要么别当主规则报。
 */
const L0_OF_RULE = {
  '句子太碎': '【句长】',
  '重复动作逐项演': '【句长】',
  '碎段过多': '【分段】',
  '段落过长': '【分段】',
  '开头没有画面': '【第一句的画面】',
  '开场身体细节': '【第一句的画面】',
  '开场过载': '【开局】',
  '观察过载': '【观察上限】',
  '入场扫视': '【观察上限】',
  '镜面废镜头': '【观察上限】',
  '正文报账': '【规划不外露】',
  '计数不一致(强特征)': '【时间账·只给作者看】',
  '废话·介绍人物': '【禁解释】',
  '废话·解释台词': '【禁解释】',
  '元叙事': '【禁解释】',
  '废话·道具清单': '【信息来自场景】',
  '废话·陈词情绪': '【禁讲动机】',
  '人称漂移': '【人称】',
  '直角引号': '【引号】',
  '引号制式漂移': '【引号】',
  '对白无引号': '【引号】',
  '台词复读': '【不重复台词】',
  '回声词(近距重复)': '【不重复台词】',
  '比喻(判功能·非必删)': '【比喻】',
}

function lintChapterText(text, opts) {
  const warnings = []
  // ：每条警告带一句「怎么判」。
  //   为什么加：原来只报规则名，助手拿到报告不知道该怎么办——
  //   特别是「判功能·非必删」那两条，报了等于没报，因为没说清"怎么判有没有功能"。
  //   现在每条 warning 除了 rule/hits，还带 fix（判据 + 改法）。
  const RULE_FIX = {
    // 判据措辞翻新：从「像不像 AI」改成「读者会不会跳过」
    //
    //   为什么改：实测一本百万阅读的爆款和一篇自己的废稿
    //   在 lieflat 那套去 AI 味规则上得分一样干净（都是 8-9 项人类侧、0 项 AI 侧）。
    //   → 「不像 AI」不等于「好看」。原来这套判据都在教"怎么不显得像机器"，
    //     没在教"怎么让读者想往下翻"。
    //
    //   只改措辞，**不动检测逻辑**（行为完全一致）。
    'Tier1禁词': '模板词的共同点是"读者见过太多次"（指节泛白、瞳孔骤缩之类）。不是因为它像 AI 才删，是因为读者读到这儿会走神。换成这个人此刻真会有的反应——身体部位+具体动作，不许换另一个烂词。',
    '比喻(判功能·非必删)': '判据：删掉这个比喻，读者会不会少看到这个人的一样东西？会 → 留（「像谁拿拖把草草拖过一遍」）；不会 → 删（「像命运的齿轮开始转动」只抬语气）。★注意方向：不是"比喻越少越好"。实测人类用比喻是 AI 的 2.4 倍，问题从来不是用不用，是用得有没有画面。',
    '直角引号': '全书统一用中文弯引号“”，直角引号「」一律换掉。这是制式问题不是审美问题——读者读到一半换引号样式会出戏。',
    '排比否定(判功能·非必删)': '判据：是真空转折还是真判断？「这不是失败，而是成长」→ 删（假深刻）；「不是修养，是毛病」→ 留（自嘲，有立场）；「不是找上门，是往门缝里塞纸」→ 留（人物在改口）。★空转折的问题不是句式，是它什么都没说——读者读完没得到任何新东西。',
    '破折号超限': '一章不超过 3 处（真人爆款实测 2.91 个/万字，2500 字一章约 0.7 处；AI 稿 20.21 个/万字，是真人 6.94 倍）。改成逗号、句号、冒号，或者拆成两句。★读者能感觉到"这种停顿太刻意"。',
    '疲劳词超频': '忽然/突然/猛地这类每 3000 字不超过 1 次。换具体动作，或者干脆不要这个词——事情本来就在发生，不需要"忽然"提示。★读者不是被"忽然"吓到的，是被事情本身吓到的。',
    // 降级：数据不支持「了」是问题
    '连续了字句': '连续 6 句都带"了"。标注：这条**不当硬规则**——283 万字实测里，「了/就/很」这类单字虚词的比值 R=0.45，人类用得比 AI 还多。看到这行提示时先判断：是节奏真的瘫了，还是只是碰巧连着几句有"了"？只在前者的情况下动它。',
    '段落过长': '两段以上超过 300 字。按镜头断开：换地点、换时间、换人说话，就断段。★理由不是"段落太长像 AI"，是读者在手机上划不完一屏会烦。',
    '元叙事': '叙述里出现"第X章""前文""本章"这类，读者看到的是文档结构不是故事。删掉。★这是最伤沉浸感的一类，读者会瞬间从故事里掉出来。',
    '引号制式漂移': '跟全书主制式不一致（本书用中文弯引号）。统一。',
    '计数不一致(强特征)': '说了"X个字"但引号里不是那么多个字。数字和内容必须对得上。★读者里真有人会数——这种便宜不能占。',
    '回声词(近距重复)': '同一个词 5 行内出现两次以上。判据：核心道具隔十行出现十次没事；量词/动词短距离重复就是错。改法：第二次换代词、省主语，或换个动作。★读者记不住你写了什么，但记得住"这个词刚才是不是出现过"。',
    '相邻同主语': '连续两句都是「他把X」。省掉第二处主语（「单子压回玻璃板底下」），或者换主动宾顺序。★连续的同一个句式会让节奏变平——读者不会指着说错，但会觉得"读着闷"。',
    '重复动作逐项演': '同一个动作演了三遍以上（「他拿起第一张…拿起第二张…」）。演一次就够——读者已经知道结论，不需要看过程。★这是读者跳读的起点：一旦他开始跳，这一章就白写了。',
    '成分残缺(缺宾语)': '动词后面缺对象（「那地方他去年骑过」——骑什么？）。补上交通工具，或者改成"去过"。★读者会卡一下——卡一下的地方多了，他就不看了。',
    '对白无引号': '对话没有引号——"苏晚说，单子我看了"这种。引号是读者分辨谁在说话的路标，丢了整章读起来就变成转述。要么全书统一用引号（推荐），要么统一用无引号体，不许一半一半。',
    '台词复读': '同一句话原样出现了两次（≥8 字）。学舌、回声、复读都别演第二遍——一句叙述交代就行："它把我刚说的话连停顿一起还了回来"。读者会自己比对，演两遍就是注水。',
    '人称漂移': '人称前后不一致：要么细纲要第一人称而正文满篇"他……他……"，要么"我"和"他"混着当主语。人称一换，读者跟主角的距离就散了。改法：按细纲定的那一人称统一；细纲没写就全书统一第三人称限知，不许两章之间乱换。',
    '镜面废镜头': '用镜子/车窗玻璃/手机屏照自己，然后说"镜子里的人跟我一样"。那是他自己，当然一样——这句话一个字的信息都没有；而且他为什么要照，也没交代。删掉，换成一个有目的的动作。',
    '开头没有画面': '第一句里既没有地点，也没有人（专名）做动作，只有关系句或状态（"我妈的最后通牒是十二点"）。读者第一句要看见画面：在哪、谁、在做什么。改法：第一句给一个看得见的动作或一个地点，关系放到第二段再交代。',
    '观察过载': '主角一直在"看/数/核/盯/扫"，没有在做事。真人第一章这个密度是 2.3–9.1 /千字（三本样本 2.3 / 6.9 / 8.4）；超过 10 就是"观察机器"——读者会觉得这人从早看到晚，什么都没有发生。改法：把一次观察换成一个决定（起身、推门、下车、开口、拒绝）。',
    '正文报账': '正文里在算账：「两站六分钟，出站五分钟，一共十一分钟，富余两分钟」。规划是给作者看的，读者不需要看算式；紧迫感用动作、看表、别人的催促来表现。数字最多出现一个。',
    '句子太碎': '平均句长过短、四五个字的短句连发，读起来像打拍子。真人第一章平均 22–32 字，八个字以下的短句只占 8–19%。改法：把相邻的两三句短句并成一句带逗号的长句，短句只留在爆点和钩子上。',
    '碎段过多': '一段一句、甚至一句拆两段。真人第一章的段均 24–45 字，不到 15 字的碎段不超过 22%（三本样本 21% / 22% / 1.6%）；这里碎段占比过高，读起来像提纲。改法：把同一场景、同一动作链的短段并成一段，三段并一段最稳。',
    '开场过载': '第一段塞了太多事：字数超过 60，或者逗号四个以上。真人第一章的第一段是 9–54 字、0–2 个逗号（实测两本爆款开篇，一本 9 字只交代地点加场景，一本 24 字两句话把"考上名校"说完）。第一段只写一件事：一个动作，或者一句台词。时间、地点、心理、因果全部往后挪。',
    '开场身体细节': '第一段写的是"主角躺着/坐着 + 手背、棉球、胶带、输液针、被面"这类身体和随身物件，而没有任何他对外界的动作。读者第一句要知道"他在跟谁、跟什么事发生关系"，不是他身上的配件。改法：第一段让他对外做一个动作、说一句话，或者让这一场的第一个动作落在他身上。',
    '入场扫视': '一段里连着好几个"看/扫/瞄/盯/打量/确认"，而且中间用"才/然后/先…又"串起来——人物一进门先看一圈再动手。真人一出现就在做事（捣药的、骂床单的——第一句就是动作），环境是后补的。改法：让他第一下就做这场戏里他真正要做的那个动作。',
    '废话·道具清单': '一句里报了三件以上的静物，而且没有一件承担信息或施加压力。道具要么有用（挡路/有血/是别人的），要么别摆。',
    '废话·介绍人物': '替读者总结了这个人是什么样的人。删掉，让他说一句带身份腔的话、或者做一个只属于他的动作。',
    '废话·解释台词': '台词本身已经说了，后面又补一句「他明白/听出意思」。这一句是在替读者理解，删掉读者也懂。',
    '废话·陈词情绪': '「心里一紧/嗓子发紧/那根弦】」是通用词。换成他手上正在做的事（攥笔、把纸推回去、咽一下）。',    '开局环境起手': '第一句从环境写起（窗/灯/天/雨/风/钟…）。第一句决定读者留不留：先让人出现，让他在做事或说话，环境往第二句以后放。★实测：同一份细纲连出六次，六次都以「灯泡在响+一个比喻」开场——因为细纲第一行就写着那个意象，模型把它当成了第一句的素材。',
  }
  const add = (rule, hits) =>
    warnings.push({ rule, hits: hits.slice(0, 5), fix: RULE_FIX[rule] || '（未写判据，按规则名判断）' })
  // 剥除HTML注释（test-gen等工具的元数据头会携带"第N章"字样污染元叙事检测）
  const body = text.replace(/<!--[\s\S]*?-->\s*/g, '').replace(/^#.*$/m, '')

  // 1. Tier1 禁词
  const t1 = LINT_TIER1_WORDS.filter((w) => body.includes(w))
  if (t1.length) add('Tier1禁词', t1)

  /* 1.5 开局：第一句从环境起手。
   *   为什么单独查：这是模型最顽固的一个默认动作——给它一份带场景描述的细纲，
   *   它会拿细纲第一行的那个意象当第一句，再补一个比喻。
   *   （实测：同一份细纲连出六次，六次都是「灯泡在响 + 像……」。）
   *   只查第一句，不查别处：环境描写本身不是错，错在拿它开场。 */
  {
    const firstSent = (body.trim().match(/^[^。！？…\n]{2,80}/) || [''])[0].trim()
    /* 判据：第一句里有环境物件，但没有人在做事，也没有人说话。
     *   只按"句首是不是环境词"判会漏——实测最常见的写法是
     *   「登记室的灯泡在响。」（环境词在第二个词上），照样是拿环境开场。 */
    const ENV_WORD = /(窗|屋|房间|走廊|灯泡|灯管|灯|钟|表|月光|夜色|暮色|天空|雨|风|雪|空气|街|墙)/
    const PERSON_ACTION = /(推|走来|走进|走进来|坐|站|伸|抬|拿|捏|翻|看|问|说|答|喊|笑|低头|抬头|递|接|收|转|穿|脱|挂|摸|按|拉)/
    const hasQuote = /[“"「]/.test(firstSent)
    if (firstSent && ENV_WORD.test(firstSent) && !PERSON_ACTION.test(firstSent) && !hasQuote) {
      add('开局环境起手', [firstSent.slice(0, 40)])
    }
  }

  /* 1.6 废话四型（从自己生成的稿子里逐句挑出来的四种填充）
   *   判据一句话：删掉这句，读者会不会少知道一件新事？不会 → 它就是在占地方。
   *   ① 道具清单：连续三件以上的静物，且没有一件承担信息或压力
   *   ② 介绍人物：一上来就替读者总结这个人是什么样的人
   *   ③ 解释台词：台词说完，紧跟一句"他心里明白/听出话里的意思"
   *   ④ 陈词情绪：心里那根弦/嗓子发紧/心头一沉 —— 换成他手上正在做的事
   */
  {
    // ① 道具清单：一句里三个以上"物 + 状态"的短句
    const propsLine = body.toLowerCase().split(/[。！？\n]/).find((p) => {
      const items = (p.match(/[，、]/g) || []).length
      return items >= 2 && /(桌子|椅上|桌上|砚台|茶杯|镇纸|册子|簿子|门把|窗台|灯罩|椅子)/.test(p) && p.length < 60
    })
    if (propsLine) add('废话·道具清单', [propsLine.trim().slice(0, 40)])

    // ②·四 台词复读：同一句 ≥8 字出现两次
    {
      const seen = new Map()
      const quoteRe = /[“"]([^”"]{8,})[”"]/g
      let m
      while ((m = quoteRe.exec(body))) {
        const k = m[1].trim()
        seen.set(k, (seen.get(k) || 0) + 1)
      }
      const dup = [...seen.entries()].filter(([, n]) => n >= 2).map(([k]) => k.slice(0, 30))
      if (dup.length) add('台词复读', dup.slice(0, 2))
    }

    // ②·二 镜面废镜头：照自己 + 同义反复
    {
      const mirror = /(照镜子|镜子里的|玻璃里的自己|车窗里的自己|屏幕里的自己)/
      const same = /(跟我一样|一模一样|和(?:我|他|她)一样)/
      if (mirror.test(body) && same.test(body)) {
        const m = body.match(/[^\n]{0,40}(?:照镜子|镜子里的|玻璃里的自己|跟[我他她]一样|一模一样)[^\n]{0,30}/)
        add('镜面废镜头', [m ? m[0].trim().slice(0, 40) : '照镜/同义反复'])
      }
    }

    // ②·三 开头没有画面：第一句既无地点，也无人做动作
    {
      /* 跳过章节标题行：'第001章 考上了…'、'第一章 穿越农家'、'## 第1章《x》' 都算标题，不是第一句。 */
      const lines = body.split(/\n+/).map((x) => x.trim()).filter(Boolean)
        .filter((x) => !/^#{0,6}\s*第\s*[0-9一二三四五六七八九十百]+\s*章/.test(x))
      const first = lines[0] || ''
      const sents = first.split(/(?<=[。！？…])/).filter(Boolean)
      const s = (sents[0] || first).trim()
      const hasPlace = /(府|县|城|路|站|楼|厅|房|室|车厢|车|店|街|院|校|牢|寺|洞|山|河|村|镇|巷|桥|市|场|港|仓)/.test(s)
      const hasAction = /(走|坐|站|推|拿|抬|按|看|听|进|出|跑|掏|摸|撕|踹|开|举|捏|攥|抓|扔|递|塞|探|跪|爬|趴|躺|醒|吃|喝|点|敲|搁|放下|翻|收|藏|压|踩|转|低|抬|闭|睁|蹲|靠|抱|扛|背|拖|端|拎|提|捡|摇|晃|抛|甩|拨|挑|戳|刺|劈|砍|锤|悬|闪|炸响|响|考上|考|娶|嫁|当上|死|活|来|去|到|变|升|落|飞)/.test(s)
      const isRelation = /的(?:最后通牒|通牒|规矩|决定|命令|要求|习惯|毛病|安排|打算|死线)/.test(s)
      if (!hasPlace && !hasAction) add('开头没有画面', [s.slice(0, 34)])
      else if (isRelation && !hasPlace) add('开头没有画面', [s.slice(0, 34)])
    }

    // ②·五 人称漂移：只在「细纲要第一人称」或「我/他 混着当主语」时报。
    //   原来这条是「满篇"他"就报」，于是**每本书的第三人称章节都会被报一次**，
    //   而 L0 又写着"细纲没写人称就默认第三人称限知" —— 量具和规则互相打架。
    //   后果不是多一条噪音，是**引导作家往错的方向改**：他会去把"他"改成"我"，
    //   把本来一致的第三人称改乱。判据收窄成两件事：细纲点名要第一人称，或者真的混着用。
    {
      const woStart = (body.match(/(?:^|[。！？…\n])\s*我/g) || []).length
      const taStart = (body.match(/(?:^|[。！？…\n])\s*他/g) || []).length
      const expected = opts && opts.expectedPerson
      const mixed = woStart >= 3 && taStart >= 3
      if ((expected === 'first' && woStart < 3) || mixed) {
        add('人称漂移', ['"他"开头 ' + taStart + ' 句 / "我"开头 ' + woStart + ' 句' + (expected === 'first' ? '（细纲要第一人称）' : '')])
      }
    }

    // ①·零·三 正文报账：一段里出现两个以上「数字+分钟/站/点」并带算式词
    {
      const paras = body.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)
      for (const p2 of paras) {
        const nums = (p2.match(/[0-9一二三四五六七八九十两]+\s*(?:分钟|站|小时|秒钟)/g) || []).length
        const calc = /(一共|加起来|合计|富余|差|剩|总共)/.test(p2)
        if (nums >= 2 && calc) {
          add('正文报账', [p2.slice(0, 44)])
          break
        }
      }
    }
    // ①·零·五 句子太碎：平均句长过短 / 短句占比过高
    {
      const sents = body.split(/(?<=[。！？…])/).map((x) => x.trim()).filter((x) => x.length > 1)
      const lens = sents.map((x) => (x.match(/[\u4e00-\u9fa5]/g) || []).length).filter((n) => n > 0)
      if (lens.length >= 15) {
        const avg = lens.reduce((a, b) => a + b, 0) / lens.length
        const shortPct = lens.filter((n) => n <= 8).length / lens.length
        if (avg < 18 || shortPct > 0.25) {
          add('句子太碎', ['平均 ' + avg.toFixed(1) + ' 字/句，≤8字占 ' + Math.round(shortPct * 100) + '%（真人 22–32 字、8–19%）'])
        }
      }
    }
    // ①·零 观察过载：看/数/核/盯 的密度超标（真人 2.3–9.1 /千字）
    {
      const look = (body.match(/[数看盯核扫瞅瞄]/g) || []).length
      const han = (body.match(/[\u4e00-\u9fa5]/g) || []).length || 1
      const per1k = look / han * 1000
      if (han > 400 && per1k > 12) {
        add('观察过载', [look + ' 处 / ' + han + ' 汉字 = ' + per1k.toFixed(1) + ' /千字（真人 2.3–9.1）'])
      }
    }

    // ①·一 碎段过多：<15 字的段占比过高（真人第一章 ≤22%）
    {
      const paras = body.trim().split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)
      if (paras.length >= 20) {
        /* 对话段本来就该一句一段，不计入碎段（真人也是这么排的）；
         *   只算叙述段，否则对话多的章会被误判。 */
        const isDialogue = (p) => /[“”「」"]/.test(p) || /^(?:我说|他说|她说|我问|他问|她问)[，,：:]/.test(p)
        const tiny = paras.filter((p) => !isDialogue(p) && p.replace(/[\s“”"「」]/g, '').length < 15).length
        const pct = Math.round((tiny / paras.length) * 100)
        if (pct > 25) {
          add('碎段过多', [tiny + '/' + paras.length + ' 段不到 15 字（' + pct + '%）'])
        }
      }
    }

    // ①·二 对白无引号：说话标签后面直接跟内容
    {
      const bare = body.match(/(?:[^，。！？\n“”"]{0,6})(?:说|问|答|喊|叫)[，,：:]\s*[^“”"\n]{6,}/g) || []
      const quoted = (body.match(/[“”"]/g) || []).length
      if (bare.length >= 3 && quoted < bare.length) {
        add('对白无引号', bare.slice(0, 3).map((x) => x.trim().slice(0, 26)))
      }
    }

    // ①·三 开场过载：第一段字数/逗号数超标（真人实测 9–54 字、0–2 个逗号）
    {
      const firstPara = body.trim().split(/\n{2,}/)[0] || ''
      const commas = (firstPara.match(/[，、；]/g) || []).length
      /* 阈值：>60 字，或逗号 ≥5。44 字 4 逗号是正常的中文长句（真人也这么写），
       *   把 4 个逗号就判过载，等于逼它写碎句——那正好是另一个毛病。*/
      if (firstPara.length > 60 || commas >= 5) {
        add('开场过载', [firstPara.slice(0, 40) + '…（' + firstPara.length + ' 字 / ' + commas + ' 个逗号）'])
      }
    }

    // ①·四 开场身体细节：第一段只有"主角躺着 + 身上配件"，没有对外动作
    {
      const firstPara = body.trim().split(/\n{2,}/)[0] || ''
      const BODY = /(手背|手掌|手指|指节|手腕|胳膊|手臂|嘴角|喉咙|嗓子|胸口|棉球|胶布|胶带|输液|留置针|针头|被面|被子|病号服)/
      const OUT = /(说|问|答|喊|叫|骂|笑|哭|看|望|盯|听|推|拉|递|塞|接|拿|掏|按|敲|站起|坐起|走|进来|出去|冲|摔|砸)/
      if (BODY.test(firstPara) && !OUT.test(firstPara)) {
        add('开场身体细节', [firstPara.slice(0, 46)])
      }
    }

    // ①·五 入场扫视：一段里 ≥3 个观察动词且该段没有台词 —— 人物进门先看一圈
    /* 这条只在"没有对话"的段落里报：真人写十个人同时醒来，那一段确实全是"看"，
     * 但那种段里有台词、有别人在动。纯叙述段里的连串"看"就是站桩描写。 */
    for (const para of body.split(/\n+/)) {
      const p2 = para.trim()
      if (p2.length < 20) continue
      /* 判据不要求"进门"动词：实测最常见的扫视发生在人已经进屋之后——
       *   「她先看了看那杯凉透的水，又看了看他枕头底下露出的那个角，目光停了一下」。
       *   一条段里两个以上观察动作，还用"先…又/再、才、然后"串起来，就是站桩扫视。 */
      const looks = (p2.match(/[看扫瞄望盯打量端详注视瞅瞥确认]/g) || []).length
      const chain = /(?:先.{0,30}又|先.{0,30}再|才|然后|接着)/.test(p2)
      /* 口径取窄：要求这一段里出现"进门类动作"。放宽到"只要先…又 + 两个看"就会打到真人——
       *   实测三本爆款开篇都会命中（人本来就会写"先看看四周"），
       *   那种段落是必要的（十个人同时醒来），不能当毛病。宁可漏，不可乱报。 */
      const enters = /(?:进来|进门|走进|推门|走进来|进到|到了)/.test(p2)
      if (enters && looks >= 2 && chain && !/[“”"「」]/.test(p2)) {
        add('入场扫视', [p2.slice(0, 46)])
        break
      }
    }
    // ② 介绍人物
    const introHits = (body.match(/(?:他|她|这人|此人)?(?:是个|是个|是个|干了|做了|向来|一向|从来都是)[^。！？\n]{0,18}(?:的人|的性子|的脾气|这行|这一行)/g) || [])
    if (introHits.length) add('废话·介绍人物', introHits.slice(0, 3).map((s) => s.trim()))

    // ③ 解释台词
    const explHits = (body.match(/(?:听出|听明白|明白过来|意识到)[^。！？\n]{0,10}(?:意思|含义|瞒不住|说不得)/g) || [])
    if (explHits.length) add('废话·解释台词', explHits.slice(0, 3).map((s) => s.trim()))

    // ④ 陈词情绪
    const clicheHits = (body.match(/(?:心里|心头|胸口|喉咙|嗓子)[^。！？\n]{0,6}(?:一紧|一沉|一凉|发紧|发堵|那根弦|绷紧|翻涌)/g) || [])
    if (clicheHits.length) add('废话·陈词情绪', clicheHits.slice(0, 3).map((s) => s.trim()))
  }

  // 2. 比喻 —— 改口径：从「全禁」改成「报出来 + 判功能」
  //   为什么改：原来一律禁，结果写的时候绕道走，能用的表达越来越少，
  //     最后只剩最安全、最平均的客观描述——那正好是最像 AI 的那一层。
  //   判据（作家定的）：
  //     空比喻  「像命运的齿轮开始转动」   → 只抬语气，没画面，删
  //     实比喻  「像谁拿拖把草草拖过一遍」 → 有画面、有人的手，留
  //   所以这条现在是**线索**，不是**判决**：报出来，由人判有没有功能。
  const simileHits = []
  for (const m of body.matchAll(/仿佛|如同|宛如|似的|(?<![图摄录遗素不])像(?![话样素])/g)) {
    simileHits.push(body.slice(Math.max(0, m.index - 6), m.index + 8))
  }
  if (simileHits.length) add('比喻(判功能·非必删)', simileHits)

  // 2.5 引号制式（全书双引号铁律——「」混入即改；真人语料库直角引号作品易渗透）
  const corner = body.match(/[「」]/g)
  if (corner && corner.length) add('直角引号', [corner.length + '处'])

  // 3. "不是A而是B" / "不是X，是Y" —— 改口径：同「判功能」
  //     空转折  「这不是失败，而是成长」   → 假深刻，删
  //     真判断  「不是修养，是毛病」       → 人物自嘲，留
  //     纠正说法「不是找上门，是往门缝里塞纸」→ 人物在改口，留
  const notButHits = []
  for (const m of body.matchAll(/不是[^。，；\n]{1,20}[，,\s]{0,2}(?:而是|是)[^。！？\n]{1,25}/g)) {
    // 疑问句豁免：匹配结束后紧跟问号=设问，非排比否定
    const after = body.slice(m.index + m[0].length).trimStart()
    if (after.startsWith('？') || after.startsWith('?')) continue
    notButHits.push(m[0])
  }
  if (notButHits.length) add('排比否定(判功能·非必删)', notButHits)

  // 4. 破折号 >3 处
  //    这是**宽松上限**不是目标值。真人爆款实测 2.91 个/万字（2500 字一章
  //    约 0.7 处），AI 稿 20.21 个/万字。阈值定 3 是为了只抓"明显滥用"，不误伤
  //    正常的对话停顿；真要贴近真人密度，目标应该是每章 0~1 处。
  const dashCount = (body.match(/——/g) || []).length
  if (dashCount > 3) add('破折号超限', [`共${dashCount}处（宽松上限 3；真人一章约 0.7 处）`])

  // 5. 疲劳词密度：每3000字各≤1次
  const units = Math.max(1, Math.ceil(body.length / 3000))
  const fatigue = []
  for (const w of LINT_FATIGUE_WORDS) {
    const n = (body.match(new RegExp(w, 'g')) || []).length
    if (n > units) fatigue.push(`${w}×${n}`)
  }
  if (fatigue.length) add('疲劳词超频', fatigue)

  // 6. 连续"了"字句 ≥6
  let run = 0, maxRun = 0
  for (const s of splitSentences(body)) {
    if (!s.trim()) continue
    run = s.includes('了') ? run + 1 : 0
    if (run > maxRun) maxRun = run
  }
  if (maxRun >= 6) add('连续了字句', [`最长连续${maxRun}句`])

  // 7. 段落过长 ×2（≥300字）
  const longParas = body.split(/\n\s*\n/).filter((p) => p.replace(/\s/g, '').length >= 300)
  if (longParas.length >= 2) add('段落过长', [`${longParas.length}段≥300字`])

  // 8. 元叙事（卷/章/前文出现在叙述里——读者看到的是故事不是文档结构）
  const metaHits = []
  for (const m of body.matchAll(/卷[一二三四五六]|第[一二三四五六七八九十百千\d]+章|前文|后文|上章|本章/g)) {
    metaHits.push(m[0])
  }
  if (metaHits.length) add('元叙事', [...new Set(metaHits)])

  // 10. 引号制式漂移：出现直角引号「」（默认书系为 " "——若本书约定直角引号，助手可忽略此条）
  const cornerCount = (body.match(/[「」]/g) || []).length
  if (cornerCount > 0) {
    add('引号制式漂移', [`「」×${cornerCount}处`])
  }

  // 9. 计数一致性启发式："XXX"+紧邻N个字 / N个字：+紧邻"XXX"
  //    二次修正：直角引号 " 开闭同形，正则交替匹配会跨对白错配（第14/22章实测误报）——
  //    改顺序状态机切引号段（奇开偶闭），只对完整段做闭引号后紧邻计数校验；段内允许换行但清洗时剔除
  const cnChar = '[0-9一二两三四五六七八九十]+'
  const countErrors = []
  {
    let cur = null
    // 直引号（"）原来永远走不到闭引号分支：第一个分支 `ch === '"'`
    //   先命中并把 cur 重开，else if 里的 `ch === '"'` 是死代码，
    //   于是全书用直引号时 countErrors 恒为空——这条一致性规则一直没在工作。
    //   实测本书章节里 " 出现 180 次、中文弯引号 0 次，正好踩中这个洞。
    //   改成按状态判别：直引号出现时，cur 为空就是开、不为空就是闭。
    for (let i = 0; i < body.length; i++) {
      const ch = body[i]
      const isStraight = ch === '"'
      const isOpen = ch === '“' || (isStraight && cur === null)
      const isClose = ch === '”' || (isStraight && cur !== null)
      if (isOpen) {
        cur = { buf: '' }   // 开引号（嵌套异常时直接重开——宁漏勿错）
      } else if (isClose && cur !== null) {
        // 闭引号：看后面 ≤6 个非句界字符是否是 "N个字" 声明
        const after = body.slice(i + 1, i + 7).replace(/[）)。、\s]/g, '').match(new RegExp(`^(${cnChar})\\s*个字`))
        if (after) {
          const clean = cur.buf.replace(/[，,。！？、…\s\n]/g, '')
          const claimed = cnNumToValue(after[1])
          if (!isNaN(claimed) && clean.length > 0 && clean.length <= 30 && claimed !== clean.length) {
            // 枚举豁免（第40章实测误报三连）："命"。+ 邻句"九个字…：债、泪、房、抵、血、名、契、命、换"——
            // 单字引号若是邻近"N个字+顿号枚举"的成员且枚举项数==N，属名单成员而非计数声明对象，跳过
            let exempt = false
            if (clean.length === 1) {
              const win = body.slice(Math.max(0, i - 150), Math.min(body.length, i + 250))
              const listM = win.match(new RegExp(`${after[1]}个字[^：:\\n]{0,24}[：:]\\s*([\\u4e00-\\u9fff](?:[、]\\s*[\\u4e00-\\u9fff])+)`))
              if (listM) {
                const items = listM[1].split(/[、]/).map((s) => s.trim()).filter(Boolean)
                if (items.length === claimed && items.includes(clean)) exempt = true
              }
            }
            if (!exempt) countErrors.push(`"${cur.buf.trim()}"(${clean.length}字) 被说成 ${after[1]}个字`)
          }
        }
        cur = null
      } else if (cur !== null) {
        cur.buf += ch
      }
    }
  }
  for (const m of body.matchAll(new RegExp(`(${cnChar})\\s*个字[：:]\\s*[“"]([^”"\\n]{1,30})`, 'g'))) {
    const quoted = m[2].replace(/[，,。！？、…\s]/g, '')
    const claimed = cnNumToValue(m[1])
    if (!isNaN(claimed) && quoted.length !== claimed) {
      countErrors.push(`说好的 ${m[1]}个字 实际 "${m[2]}"(${quoted.length}字)`)
    }
  }
  if (countErrors.length) add('计数不一致(强特征)', countErrors)

  // ===== 新增四条：治「一顿一顿」和「每物必有瑕疵」=====
  // 背景：跟作家改了八版第 151 章，最后他朋友两句话定性——
  //   「这门是必出问题的，纸是必须折的，反正就是AI特有文风」
  //   「他放下，他拿第二张第三章，一顿一顿的，就重复没什么区别」
  // 两句话指向同一条：**同一个东西被演了太多次**。词是、句式是、动作也是。
  // 前 11 条查的是"某个词不该出现"，查不出"同一个词/动作在近处反复出现"。

  // 12. 回声词（echo words）—— 同一个词在 5 行内出现两次以上
  //   编辑行话定义："repeated a little too often, too close together"
  //   关键在"近"不在"重复"：核心道具隔十行出现十次没事，量词挨着出现两次就是错。
  {
    const rows = body.split('\n').map((s) => s.trim()).filter(Boolean)
    const seen = new Map()
    for (let i = 0; i < rows.length; i++) {
      const parts = rows[i].split(/[，。！？、；：""''"（）()「」]/)
      const cands = new Set()
      for (const seg of parts) {
        const s = seg.trim()
        if (s.length >= 2 && s.length <= 4) cands.add(s)
      }
      for (const w of cands) {
        if (!seen.has(w)) seen.set(w, [])
        seen.get(w).push(i)
      }
    }
    const echo = []
    for (const [w, idx] of seen) {
      if (idx.length < 2) continue
      for (let j = 1; j < idx.length; j++) {
        if (idx[j] - idx[j - 1] <= 5) {
          echo.push(w + '(第' + (idx[j - 1] + 1) + '、' + (idx[j] + 1) + '行)')
          break
        }
      }
    }
    if (echo.length) add('回声词(近距重复)', echo)
  }

  // 13. 相邻同主语 —— 连续两句都是「他把X」，就是"一顿一顿"
  {
    const rows = body.split('\n').map((s) => s.trim()).filter(Boolean)
    const pos = []
    for (let i = 0; i < rows.length; i++) {
      const m = rows[i].match(/^(他|她|[一-龥]{2,3})把/)
      if (m) pos.push({ i, h: m[1] })
    }
    const rep = []
    for (let j = 1; j < pos.length; j++) {
      if (pos[j].i - pos[j - 1].i <= 3 && pos[j].h === pos[j - 1].h) {
        rep.push(pos[j].h + '把(第' + (pos[j - 1].i + 1) + '、' + (pos[j].i + 1) + '行)')
      }
    }
    if (rep.length) add('相邻同主语', rep)
  }

  // 14. 重复动作逐项演 —— 「第X张/第二遍/又一回」连续出现就是流水账
  //   茅盾的说法：「动作多、抽象叙述少，容易成为'流水账'，缺乏感动人的力量」
  {
    /* 「第一个/第七个/第八个」是序数，不是动作逐项演（实测误报：
     *   "共3处：第一个、第七个、第八个" ← 那只是说了三个序数，没有重复演动作）。
     *   只认 第X张/第X遍/第X次/又一回 这类"重复执行"的词。 */
    const beats = []
    for (const m of body.matchAll(/第[一二三四五六七八九十百]+(张|遍|次|回)|又一回|再一次/g)) {
      beats.push(m[0])
    }
    const uniq = [...new Set(beats)]
    if (beats.length >= 3 && uniq.length >= 2) {
      add('重复动作逐项演', ['共' + beats.length + '处：' + uniq.slice(0, 5).join('、') + '——演一次就够，不必演N次'])
    }
  }

  // 15. 成分残缺 —— 动词 + 过 + 直接句末，没有宾语
  //   例：「那地方他去年骑过。」骑什么？——病句里的"缺宾语"
  {
    const frag = []
    for (const m of body.matchAll(/(他|她)[^。\n]{0,4}(骑|走|跑|拿|带|找|翻)过[。；]/g)) {
      frag.push(m[0])
    }
    if (frag.length) add('成分残缺(缺宾语)', frag)
  }

  return { pass: warnings.length === 0, warnings }
}

// ===== 存在型扫描（穗穗补——治「10 条禁止 / 0 条存在」） =====
// 定位：lintChapterText 只查「不该有的」，永远发现不了「该有的没有」。
//
// 阈值来源：本机实测（量具 v2，5 真人作者 51 章 / 124,339 字 vs 本书 150 章 / 269,545 字，
//   两侧完全相同的解析）：
//     口语标记/千字  真人 0.77 / 0.88 / 0.99 / 1.08 / 1.24（区间 0.77~1.24，作者间跨度 0.46）
//                    本书 0.18 → 越界 0.59 = 作者方差 127%  强判别
//     对话字数%     真人 23.2 / 22.1 / 36.7 / 35.7 / 28.5（区间 22.1~36.7，跨度 14.6）
//                    本书 21.4 → 越界 0.68 = 作者方差 5%  ✗ 无区分度，不做规则
//
// ===== 声音方差（AI 味判别：判别力在方差，不在均值）=====
//
// 出处与实测（两件事合起来才有意义）：
//   ① Oxford《Digital Scholarship in the Humanities》2026 的文体计量研究：AI 生成文本的显著特征是**风格均一**，
//      人类写作的标记是**变异性与个体性**（stylometric detection, doi 10.1093/llc/fqag064）。
//   ② 我在 5 位真人声音卡上实测：唯一活过作者方差检验的判别式是口语颗粒密度
//      （AI 0.18 处/千字 vs 真人 0.77~1.24），而"均值"类指标完全没区分度。
//
// 推论（本节存在的理由）：
//   一本书里所有章节说话腔调一个样，就算人均语气词达标也还是 AI 味。
//   真人书写里每章的颗粒密度本来就该抖——抖得适度才像人。
//   所以这里报的是【章与章之间的离散度】，不是某一章够不够。
//   方向：抖得太少 = AI 味；抖得太多 = 某几章写飞了。

/** 取一章正文（剥掉标题行与注释） */
function chapterBody(text) {
  return String(text || '').replace(/^#{1,6} .*$/gm, '').replace(/<!--[\s\S]*?-->/g, '')
}

/** 一章的口语颗粒密度（处/千字）；正文太短返回 null */
function particleDensity(body) {
  const clean = chapterBody(body)
  if (clean.length < 200) return null          // 太短的章（楔子/尾声）不参与统计
  const n = (clean.match(new RegExp(VOICE_SPEECH, 'g')) || []).length
  return (n / clean.length) * 1000
}

/**
 * 书级声音方差体检。
 * cv = 变异系数（标准差/均值），越接近 0 越像 AI。
 */
// 三个阈值提成具名常量并导出（审计修复）：
//   起因——同一个「书级离散度」判定，`novel_voice_profile.ts` 里**另写了一份 1.6**，
//   而引擎内部用的是 1.0。这是「同一语义在多处写死」这个模式的**第三次复发**
//   （前两次：VOICE_SPEECH 在 bookVoiceAudit.js 里有一份手写副本；BASELINE 与
//   VOICE_SPEECH_MIN 系同源却分居两文件）。前两次都是修数值，这次从根上掐：
//   数值只留这一处，消费方 import 常量或直接读返回值里的 判定 —— 不再自带数字。
//   消费方：tools/novel_voice_profile.ts（action=variance 的 判读 字段）。
// 三个数都是经验值，不是实测标定出来的（手里没有真人长篇的多章密度样本）。
//   跑满十几章后应该用他自己的书重新标定——和 VOICE_SPEECH_MIN 是同一批待办。
const VOICE_VARIANCE = {
  /** CV 低于此值判「过于均一」（全书一个腔调 = AI 味最强信号） */
  UNIFORM_MAX: 0.35,
  /** 离群章判定：|偏离| = |该章密度-均值|/均值 超过此值即算离群 */
  OUTLIER_MIN: 0.8,
  /** 有离群章**且** CV 高于此值 → 判「某章走样」（跑偏而不只是抖） */
  DRIFT_MIN: 1.0,
}
function bookVoiceVariance(dir = projectDir()) {
  const base = chapterDir(dir)
  const files = listChapters(dir)
  const chapters = []
  const densities = []
  for (const f of files) {
    const d = particleDensity(readFileSafe(path.join(base, f)))
    if (d == null) continue
    chapters.push(f)
    densities.push(d)
  }
  if (densities.length < 3) {
    return { 可用: false, 原因: `只有 ${densities.length} 章有足够正文（至少要 3 章才能谈方差）`, 章节数: densities.length }
  }
  const mean = densities.reduce((a, b) => a + b, 0) / densities.length
  const std = Math.sqrt(densities.reduce((a, b) => a + (b - mean) ** 2, 0) / densities.length)
  const cv = mean > 0 ? std / mean : 0
  const outliers = densities
    .map((d, i) => ({ 章: chapters[i], 密度: +d.toFixed(2), 偏离: mean > 0 ? +((d - mean) / mean).toFixed(2) : 0 }))
    .filter(x => Math.abs(x.偏离) > VOICE_VARIANCE.OUTLIER_MIN)
    .sort((a, b) => Math.abs(b.偏离) - Math.abs(a.偏离))
  // 判定与结论都在这里定死——消费方（novel_voice_profile.ts）不要按数字重写一遍，
  // 直接读 判定/结论。分支顺序即优先级：过于均一 > 某章走样 > 正常。
  let 判定, 结论
  if (cv < VOICE_VARIANCE.UNIFORM_MAX) {
    判定 = 'warn'; 结论 = `过于均一（CV=${cv.toFixed(2)}）——全书说话腔调几乎一个样，这是 AI 味最强的信号之一`
  } else if (outliers.length > 0 && cv > VOICE_VARIANCE.DRIFT_MIN) {
    // 离群章 + 明显离散，优先报"某章走样"——比只报一个 CV 数字有用
    判定 = 'watch'; 结论 = `离散过大（CV=${cv.toFixed(2)}，${outliers.length} 章离群）——通常是那几章写飞了，回看一下离群章`
  } else {
    判定 = 'ok'; 结论 = `正常（CV=${cv.toFixed(2)}）——各章语感有起伏，像人写的`
  }
  return {
    可用: true, 章节数: chapters.length, 平均密度: +mean.toFixed(3), 标准差: +std.toFixed(3),
    变异系数: +cv.toFixed(3), 判定, 结论, 离群章: outliers,
    阈值说明:
      `CV<${VOICE_VARIANCE.UNIFORM_MAX} 判过于均一；` +
      `|偏离|>${VOICE_VARIANCE.OUTLIER_MIN} 记为离群章；` +
      `离群章>0 且 CV>${VOICE_VARIANCE.DRIFT_MIN} 判某章走样。三个数均为经验值，未实测标定。`,
  }
}

// ===== 角色语气档案（从已写章节反推，不靠手填）=====
// 素材库模板里那张表是空的，只有「角色A/角色B」示例行——作家不填就永远是模板。
// 下面从已有正文把每个角色的腔调统计出来，作家确认后落盘。

/** 抽出一章里所有引号内容（本书用直引号，兼容中文弯引号） */
/**
 * 提取引号内文本（全仓唯一权威实现）
 *
 * ## 为什么要统一
 * 原来有两套：
 *   novel-core:   /["“]([^"”\n]{1,400})["”]/g   ← 不认直角引号、限长 400、不跨行
 *   novel_pacing: /[“"]([^”"]*)[”"]/g + /「([^」]*)」/g  ← 认直角引号、无限长
 * 两套算出来的「对话字数」不一样，而「对话占比」整个指标就建立在这个数上。
 *
 * ## 合并后的口径
 * · 两种引号都认：弯引号 “” （含 ASCII "）+ 直角引号 「」
 * · 不限长度：小说里的独白 300+ 字是常态，限 400 会截断
 * · 不跨行：跨段续接需要状态机，正则做不了；宁可少算不漏算
 *
 * ## 返回
 * [{ text, start, end, quote }] —— 按正文位置排序
 */
function extractQuotedSpans(text) {
  const body = chapterBody(text)
  const out = []
  const reCurly = /[“"]([^”"]*)[”"]/g
  let m
  while ((m = reCurly.exec(body))) {
    if (m[1].trim()) out.push({ text: m[1], start: m.index, end: m.index + m[0].length, quote: 'curly' })
  }
  const reCorner = /「([^」]*)」/g
  while ((m = reCorner.exec(body))) {
    if (m[1].trim()) out.push({ text: m[1], start: m.index, end: m.index + m[0].length, quote: 'corner' })
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * extractQuotes 兼容包装。buildVoiceProfiles 仍按该名调用，
 * 去掉会让 novel_voice_profile 的 build/apply 直接 ReferenceError。
 * 返回结构与 extractQuotedSpans 一致（{text,start,end,quote}）。
 */
function extractQuotes(text) {
  return extractQuotedSpans(text)
}

/** 统计一个角色的腔调特征 */
function profileOf(name, lines) {
  const joined = lines.join('\n')
  const sentences = lines.flatMap(l => splitSentences(l))
  const lens = sentences.map(s => s.replace(/[，,、；;：:\s]/g, '').length).filter(n => n > 0)
  const avg = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0
  const std = lens.length ? Math.sqrt(lens.reduce((a, b) => a + (b - avg) ** 2, 0) / lens.length) : 0
  const parts = (joined.match(new RegExp(VOICE_SPEECH, 'g')) || [])
  const grams = new Map()
  for (const s of sentences) {
    const t = s.replace(/[，,。！？、…\s]/g, '')
    for (let n = 3; n <= 6; n++) {
      for (let i = 0; i + n <= t.length; i++) {
        const g = t.slice(i, i + n)
        grams.set(g, (grams.get(g) || 0) + 1)
      }
    }
  }
  const 口头禅 = [...grams.entries()]
    .filter(([g, c]) => c >= 2 && !/^(什么|怎么|这个|那个|一个|他们|自己|没有|就是)/.test(g))
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g)
  const n = Math.max(1, lines.length)
  return {
    角色: name,
    样本句数: sentences.length,
    平均句长: +avg.toFixed(1),
    句长标准差: +std.toFixed(1),
    语气词密度: +((parts.length / Math.max(1, joined.length)) * 1000).toFixed(2),
    语气词种类: [...new Set(parts)],
    口头禅,
    问句率: +(lines.filter(l => /[？?]/.test(l)).length / n).toFixed(2),
    叹句率: +(lines.filter(l => /[！!]/.test(l)).length / n).toFixed(2),
    省略号率: +(lines.filter(l => l.includes('…') || l.includes('...')).length / n).toFixed(2),
  }
}

/**
 * 从已写章节反推每个角色的腔调。
 *
 * 难点（实测确认）：这本书的对白九成不带说话人标签——
 *   "三个月。"沈昭把笔拿起来,"意思是落户、买房那些全算断?"
 * 说话人靠上下文推断。所以两条路：
 *   ① 直接归属：引号前 24 字内出现「名字 + 说话动词」
 *   ② 轮替归属：下一句引号用紧邻叙述句里出现的名字来定
 * 归属不到就如实报覆盖率——宁可说"这个角色数据不够"，也不能编一份档案
 * 注入写章提示词，那比没有更糟。
 */
function buildVoiceProfiles(dir = projectDir()) {
  const charMd = readFileSafe(path.join(novelInfoDir(dir), '人物库.md'))
  // 剥括注再匹配（这是覆盖率只有 3% 的真正原因）
  //
  //   人物库的小节标题是 `## 林哲（主角）` / `## 宋昭（主任）` —— 带定位括注。
  //   而正文里只写「林哲」「宋昭」。原来拿整串 "林哲（主角）" 去 includes 正文，
  //   永远匹配不上 → 实测全书 4073 句对白只归属成功 117 句（覆盖率 3%），
  //   **主角林哲 0 句台词**，9 个角色全被判"数据不足"。
  //   只有「曹姐」因为标题不带括号才侥幸取到 148 句。
  //   → 这不是"数据不够"，是解析器不认带括注的标题。
  //
  //   修法：显示名保留原样（带括注，方便人读），匹配时把剥掉括注的短名也放进候选。
  const rawNames = [...charMd.matchAll(/^##\s+(.+?)\s*$/gm)]
    .map((m) => m[1].trim())
    .filter((n) => n && n.length >= 2 && !/^(角色名|人物库|定位|性格|当前状态)/.test(n))
  const names = rawNames
  if (names.length === 0) {
    return { 可用: false, 原因: '人物库.md 里没有 `## 角色名` 小节——先让作家建好人物小节，才知道要给谁建档' }
  }
  // 每个显示名 → 一组可用于正文匹配的写法（全称 + 剥括注的短名）
  const aliasOf = new Map()
  for (const n of names) {
    const short = n.replace(/[（(][^）)]*[）)]/g, '').trim()
    const set = [n]
    if (short && short.length >= 2 && short !== n) set.push(short)
    aliasOf.set(n, set)
  }
  // 反向：某个写法命中时该记到谁头上（长名优先，避免"林建军"被"林哲"抢）
  const aliasToName = new Map()
  for (const n of names) {
    for (const a of aliasOf.get(n)) {
      const prev = aliasToName.get(a)
      if (!prev || a.length > prev.length) aliasToName.set(a, n)
    }
  }
  const matchName = (text) => {
    // 命中多个时取最长的那个写法（最具体）
    let best = null
    let bestLen = 0
    for (const [alias, owner] of aliasToName) {
      if (text.includes(alias) && alias.length > bestLen) {
        best = owner
        bestLen = alias.length
      }
    }
    return best
  }

  const byName = new Map(names.map(n => [n, []]))
  let totalQuotes = 0, attributed = 0
  const base = chapterDir(dir)
  for (const f of listChapters(dir)) {
    const text = readFileSafe(path.join(base, f))
    const quotes = extractQuotes(text)
    totalQuotes += quotes.length
    for (let qi = 0; qi < quotes.length; qi++) {
      const q = quotes[qi]
      const before = text.slice(Math.max(0, q.start - 24), q.start)
      const after = text.slice(q.end, q.end + 30)
      const hasVerb = /[说问答喊叫吼笑骂答应点摇看转身走递缩]/.test(before)
      // ① 直接归属：引号前出现名字（且附近有说话动词，或名字就在引号紧邻处）
      //    用 matchName（读别名表：全称和剥括注的短名都认），不再拿整串 "林哲（主角）" 去 includes
      let speaker = null
      const hit = matchName(before)
      if (hit) {
        const shortForms = aliasOf.get(hit) || [hit]
        const tight = shortForms.some((s) => before.trimEnd().endsWith(s))
        if (hasVerb || tight) speaker = hit
        else speaker = hit // 没有动词但有名字，也算弱归属
      }
      // ② 轮替归属：叙述句里出现的人往往是刚说完/将说话的那个
      if (!speaker) {
        speaker = matchName(after)
      }
      if (speaker && byName.has(speaker)) { byName.get(speaker).push(q.text); attributed++ }
    }
  }

  const 档案 = []
  const 数据不足 = []
  for (const [name, lines] of byName) {
    if (lines.length < 8) { 数据不足.push({ 角色: name, 取到台词数: lines.length }); continue }
    档案.push(profileOf(name, lines))
  }
  const 覆盖率 = totalQuotes ? +(attributed / totalQuotes).toFixed(2) : 0
  return {
    可用: 档案.length > 0,
    覆盖率,
    全书对白总数: totalQuotes,
    成功归属: attributed,
    档案: 档案.sort((a, b) => b.样本句数 - a.样本句数),
    数据不足的角色: 数据不足,
    可信度: 覆盖率 >= 0.5 ? '高' : 覆盖率 >= 0.25 ? '中（对白多不带说话人标签，抽样估计）' : '低（建议作家手工校对后再用）',
  }
}

/** 把档案格式化成写章提示词里的一段（限长——注意力稀释护栏）
 *
 *  一处容易自我欺骗的地方：语气词密度 0 时，不能对模型说
 *    「该角色几乎不用语气词——克制型人设，照此写」。
 *    因为 0 可能是这个角色真的克制，也可能是**整本书都缺口语颗粒**
 *    （实测本书第1章两个角色都是 0，这是缺陷不是人设）。
 *    所以这里用全书中位数做对照：明显低于中位数的话，提示词里要写成
 *    「这一章偏低，按整体节奏补回去」，而不是固化成角色设定。
 */
function formatVoiceProfiles(result, maxChars = 800) {
  if (!result || !result.可用 || !result.档案 || !result.档案.length) return ''
  const densities = result.档案.map(p => p.语气词密度).sort((a, b) => a - b)
  const median = densities[Math.floor(densities.length / 2)] || 0
  const lines = result.档案.map(p => {
    const seg = [`${p.角色}：平均句长 ${p.平均句长} 字（±${p.句长标准差}）`]
    if (median === 0) {
      // 全书一个语气词都没有——这不是人设，是整本都欠口语，必须直说
      seg.push('全书目前口语颗粒为 0——这是缺陷不是人设，对白要主动补口语（句尾语气词/口语连接），别顺着原稿的寡淡往下写')
    } else if (p.语气词密度 < median * 0.5) {
      seg.push(`口语颗粒 ${p.语气词密度} 处/千字——比本书中位数（${median}）明显低，这是欠口语不是人设，对白要往回补`)
    } else if (p.语气词密度 === 0) {
      seg.push('几乎不用语气词（克制型人设，照此写）')
    } else {
      seg.push(`语气词 ${p.语气词密度} 处/千字${p.语气词种类.length ? `（惯用「${p.语气词种类.slice(0, 4).join('」「')}」）` : ''}`)
    }
    if (p.口头禅.length) seg.push(`口头禅「${p.口头禅.join('」「')}」`)
    seg.push(`问句 ${(p.问句率 * 100).toFixed(0)}% / 感叹 ${(p.叹句率 * 100).toFixed(0)}% / 省略号 ${(p.省略号率 * 100).toFixed(0)}%`)
    return `- ${seg.join('；')}`
  })
  let out = `【角色语气档案（从已写章节统计，写对白时按这个腔调来）】\n${lines.join('\n')}`
  if (out.length > maxChars) out = out.slice(0, maxChars) + '\n…（档案过长已截断）'
  return out
}

// 纪律：本文件只放「实测越界过半方差」的规则。作者间方差 > 人机差距的一律不进。
//   B 类姿态项全部实测为「两侧近零命中」，降级为 watch（观察项，不计入 pass）。
// 性质：advisory 不阻断。误报由作家复核。
// 白名单：命中 ~/.config/wuqiao/.wuqiao-whitelist.md 登记的写法不报警
// 补词（审计）：
//   原表只有方言/生僻词（俺/咱/甭/啥/咧…），**漏掉了中文里最高频的一批语气词**
//   —— 吧/呢/啊/嗯/哦/呀/啦/喔/唉/哎。后果不是"少统计几个词"，是**方向性误报**：
//   一个通篇用「吧/呢/啊」的章会被判成"全章零口语/方言标记"。
//   而 novel-style/SKILL.md 自己有一整条「语气词是人物的一部分」，
//   prompt-templates.ts:667 那个自检也写着「有没有语气词（吧、呢、啊、嘛）？」——
//   也就是说规则层认为这些词是"人味"的证据，量具层却看不见它们。
//   补词依据 = 规则层自己列举的那批 + 口语常用：
//   啊/呀/哇/啦/吧/呢/嘛/呗/哦/喔/噢/嗯/唉/哎/诶/嘞/咧/咯/唔/唉
//   误伤风险已知：叙述里也可能出现"啊/呀"（"他啊了一声"）——属可接受噪声，
//      真要精确就得按引号切对白，那是另一件事，不在这里做。
//   注意"呐"没加：易与"呐喊/纳"混淆，收益不抵误报。
const VOICE_SPEECH = /俺|咱|甭|贼|嘎|啥|咋|哪能|撒|咧|嘞|咯|咗|唔|嘿|嗨|嗷|嘛|呗|吧|呢|啊|呀|哇|啦|哦|喔|噢|嗯|唉|哎|诶/
// 阈值待重标定（审计留的待办——**不要拍一个看着合理的新数字**）
//   0.50 的来源是「真人下限 0.77，取中间值留缓冲；本书 0.18」——
//   但 0.77 / 0.18 这两个数**是用上面那张缺词的旧表量出来的**。
//   现在表里补进了 吧/呢/啊/嗯 这类高频词，**分子会系统性变大**，需要重标定。
//
//   本次实测本机 105 章 / 196,467 字，同一批文件、同一口径）：
//       旧表 0.290 处/千字   新表 1.512 处/千字   →  **放大 ≈ 5.2 倍**
//       （仅对白口径：旧 0.204 / 新 1.135）
//     也就是旧阈值 0.50 在补词后**已经失去意义**（新表下它落在"本书实测值"的量级里，
//     等于这条观察项对本书不再报警）。
//
//   为什么这次**没有**给出新数字（这是刻意的，不是偷懒）：
//     标定必须用**同一本书、同一口径**的真人基线 vs 本书基线，取两者中点。
//     而本次实测扫到的 105 章来自 3 个不同书的「章节内容」目录，
//     是**混合书**，不是"本书"——拿它算出来的 0.290 / 1.512 只能证明"放大 5.2 倍"
//     这个**比例**，不能当作任何一本书的基线值。
//     另外真人那侧（0.77~1.24）对应的 51 章语料**不在本机可测范围**（我没有那批文件），
//     所以真人值在补词后会变成多少，我**测不出来**。
//     结论：手上缺一侧基线 → 不能标定。**宁可留一个明确待办，也不编一个看着合理的数。**
//
//   重标定怎么做（留给能跑语料的人）：
//     只取**真人语料**（那批 51 章 / 124,339 字），用同一套新正则重算 per1k，取真人区间下沿当门槛。
//     不许拿「本书均值」参与标定——本书大概率是 AI 稿，AI 稿的均值不是标准。
//     把真人区间和 AI 稿均值取中点，等于让 AI 稿定义"及格线"。作者已明确否定这条。
//     在此之前，这个常量**不参与任何判定**（只在文档里留个历史值，谁要用谁先重标定）。
const VOICE_SPEECH_MIN = 0.50   // ⚠️ 旧量具标定值——对应补词前的 VOICE_SPEECH；补词后放大 5.2 倍，待重标定

/** 存在型观察项（有出处但实测无区分度，只提示不判定） */
const VOICE_WATCH = [
  ['叙述者高于人物(V1·萧红)', /他(?:不知道的是|其实心里明白|心里清楚得很)|她(?:不知道的是|其实心里明白)|这一刻他(?:终于)?明白了/g],
  ['情绪高点写外貌(E1·网文编辑)', /(?:冲突|爆点|争执|动手|撕|吼|摔|拍桌)[^。！？\n]{0,30}[，,][^。！？\n]{0,60}(?:容貌|眉眼|身段|五官|唇色|双颊|肌肤|衣襟|裙摆)/g],
  ['命名情绪(N1)', /老泪纵横|百感交集|感慨万千|心如刀绞|泪如雨下|痛彻心扉|五味杂陈/g],
  ['预告效果(N2)', /令人(?:动容|心酸|震撼|唏嘘)|不禁(?:让人|令人)|让人(?:不禁|忍不住)/g],
  ['章末升华(N3)', /(?:归根结底|说到底|说穿了|而这一切最终|历史将会证明|多年以后)/g],
]

/** 书级白名单（文件不存在即空集——首次运行零摩擦）
 *  语法两种：
 *    - 词条        命中上下文含该词则放过
 *    - # 关闭: 规则名   整条规则关闭（用于「本书有意如此」的情况）
 */
function voiceWhitelist() {
  const home = require('os').homedir()
  const raw = readFileSafe(path.join(home, '.config/wuqiao/.wuqiao-whitelist.md'))
  const off = []
  if (!raw) return { patterns: [], off }
  const patterns = []
  for (const line of raw.split('\n')) {
    const m = line.match(/^#\s*关闭[:：]\s*(.+?)\s*$/)
    if (m) { off.push(m[1]); continue }
    const p = line.match(/^-\s*[「"']?(.+?)[」"']?\s*$/)
    if (p && p[1].trim().length >= 2) patterns.push(p[1].trim())
  }
  return { patterns, off }
}

/**
 * 存在型扫描——返回 {pass, warnings, watch}
 *
 * 章级 vs 书级（这是本文件最容易搞错的地方）：
 *   实测区分度只在**书级加权**成立（真人 0.77~1.24 处/千字）。
 *   本书自己的数不写在这里——它是 AI 稿，不是标准。
 *   章级阈值会把 53% 的真人章节误判为报警（实测），属弱判别——
 *   所以口语颗粒在章级只作 watch，判据由 bookVoiceAudit.js 在书级给。
 *
 * 与 lintChapterText 互补：这里只报「缺了什么」，不报「多了什么」。
 *
 * 语义定死（审计澄清——不要再改错）：
 *   本函数是**纯 advisory**，它的产出**不参与任何 pass/fail 判定**，也**不阻断落盘**。
 *   · warnings —— **故意保持为空**。原因不是"忘了 push"，而是：这里查的全是
 *     "该有的没有"，而实测只有书级加权才有区分度（章级阈值会把 53% 的真人章节
 *     误判为报警）。章级判不出真假的东西，不能让它把 pass 打 false。
 *   · watch —— 真正的产出。调用方（novel_write_chapter.ts）读的就是它：
 *     `if (!voice.pass || voice.watch.length)` → 落盘 `章节内容/.lint-第N章.json`
 *     给助手看，仅此而已。
 *   · 所以 `pass` 恒为 true 是**设计如此**，不是死闸门。谁要把它改成"会 false"，
 *     先解决章级误报率，否则等于给写手加一条无法自证的硬闸门。
 *   不要去 novel-write/SKILL.md 里找"硬闸门"——那段文档已按本函数实际行为改正。
 */
function lintHumanVoice(text) {
  // warnings 故意留空（见上方说明）；不得往里 push —— push 会让 pass 变 false，
  // 而调用方会把它当"文风扫描未通过"展示给助手，等于凭空造出一条假闸门。
  const warnings = []
  const watch = []
  const body = text.replace(/<!--[\s\S]*?-->\s*/g, '').replace(/^#.*$/m, '')
  const wl = voiceWhitelist()
  const allowed = (s) => wl.patterns.some((p) => s.includes(p))
  const off = (n) => wl.off.some((o) => o.includes(n) || n.includes(o))

  const chars = body.replace(/\s/g, '').length
  if (chars >= 500 && !off('口语颗粒')) {
    let hits = 0
    const samples = []
    // 白名单命中即跳过整个上下文窗口（±6 字符）：**刻意粗放**。
    //   已经有一行 # 关闭: 口语颗粒 可以整条关掉，所以这里不需要"逐处精算"——
    //   宁可整窗放过（少报），也不要为了精确删掉作者有意保留的写法（误报）。
    for (const m of body.matchAll(new RegExp(VOICE_SPEECH, 'g'))) {
      const ctx = body.slice(Math.max(0, m.index - 6), m.index + 8)
      if (allowed(ctx)) continue
      hits++
      if (samples.length < 3) samples.push(ctx)
    }
    const per1k = hits / chars * 1000
    const note = hits === 0
      ? '全章零口语/方言标记'
      : `${per1k.toFixed(2)} 处/千字（**未标定**：这个数只能和真人语料对比看，现阶段不设章级门槛）`
    // 章级弱判别 → 只观察，不计入 pass；判据见 bookVoiceAudit.js 的书级加权
    watch.push({
      rule: hits === 0 ? '口语颗粒为零(观察)' : '口语颗粒偏少(观察)',
      kind: 'watch',
      hits: samples.length ? samples : [note],
      判定: `章级（${note}）｜书级判据：真人 0.77~1.24（只跟真人比；本书自己的数不作为标准）`,
    })
  }

  // ── B 类：观察项（实测两侧近零命中，不计入 pass）──
  for (const [name, re] of VOICE_WATCH) {
    if (off(name)) continue
    const hits = []
    for (const m of body.matchAll(re)) {
      const ctx = body.slice(Math.max(0, m.index - 4), m.index + m[0].length + 6)
      if (!allowed(ctx)) hits.push(ctx)
    }
    if (hits.length) watch.push({ rule: name, kind: 'watch', hits: hits.slice(0, 3) })
  }

  // pass 恒为 true（warnings 故意恒空，见函数头）——调用方不要据此判断"通过/不通过"，
  // 要看 watch.length。判定依据在 bookVoiceAudit.js 的书级加权。
  return { pass: warnings.length === 0, warnings, watch }
}

/**
 * redlineCheck —— 扫细纲里「机器能验」的红线。
 *
 * 为什么要这个实拍）：配额版第一章把「霜字写什么」换掉了，
 *   lint 只查句法、checkStyle 只查节奏，**没有一把尺子量"细纲说的事发生了没有"**。
 *   但红线里有一类根本不用模型判断：
 *     · 禁用词：正文里出现就算错（系统面板/弹窗/属性…）
 *     · 唯一数字：这一章只允许一个数字，出现别的数字就是作者算错了
 *   这两条在字符串层面就能判死，而且不产生"疑似"这种噪音。
 *
 * 细纲格式要求（novel_plan 的模板里已写）：
 *   · 禁用词：系统面板、弹窗、属性、提示音
 *   · 唯一数字：38
 * 没写这一栏就返回 pass（不假装检查过）。
 */
function redlineCheck(text, planText) {
  const plan = String(planText || '')
  const body = String(text || '')
  const problems = []

  const bannedLine = plan.match(/禁用词[：:]\s*([^\n]+)/)
  if (bannedLine) {
    const words = bannedLine[1].split(/[、,，\/／|]/).map((s) => s.trim()).filter((s) => s.length >= 2)
    for (const w of words) {
      const n = body.split(w).length - 1
      if (n > 0) problems.push('禁用词「' + w + '」出现了 ' + n + ' 次（细纲红线：不许出现）')
    }
  }

  const numLine = plan.match(/唯一数字[：:]\s*([^\n]+)/)
  if (numLine) {
    const allowed = new Set((numLine[1].match(/\d+(?:\.\d+)?/g) || []))
    if (allowed.size) {
      const found = new Set(body.match(/\d+(?:\.\d+)?/g) || [])
      const extra = [...found].filter((x) => !allowed.has(x))
      if (extra.length) problems.push('正文里出现了细纲没允许的数字：' + extra.join('、') + '（本章只许 ' + [...allowed].join('、') + '）')
    }
  }

  return { pass: problems.length === 0, problems, checked: Boolean(bannedLine || numLine) }
}

/**
 * 细纲自身的数字自检：正文（时间账/事实表/节拍表）里出现的数字，
 * 必须都被「唯一数字」那一行覆盖。
 *
 * 为什么要在 plan 阶段查：redlineCheck 是拿「唯一数字」去卡正文的，
 * 细纲自己写了「剩 20 分钟」却没把 20 列进允许清单时，按细纲写出来的正文
 * 必然被判红线——这不是模型写错，是细纲自相矛盾。写完再报就晚了。
 *
 * 忽略：第N章这类章节号、行首的列表序号；「唯一数字」行本身。
 */
function planNumberAudit(planText) {
  const plan = String(planText || '')
  const numLine = plan.match(/唯一数字[：:]\s*([^\n]+)/)
  const allowed = new Set(numLine ? (numLine[1].match(/\d+(?:\.\d+)?/g) || []) : [])
  if (!numLine || !allowed.size) return { checked: false, allowed: [], extra: [] }

  const body = plan
    .split('\n')
    .filter((l) => !/^唯一数字[：:]/.test(l.trim()))
    .map((l) => l.replace(/^(?:#{1,6}\s*)?第\s*\d+\s*章/g, ''))
    .filter((l) => !/^\s*\d+[.、)]\s/.test(l))
    .join('\n')

  const found = [...new Set(body.match(/\d+(?:\.\d+)?/g) || [])]
  return {
    checked: true,
    allowed: [...allowed],
    extra: found.filter((x) => !allowed.has(x)),
  }
}

/**
 * 快速连贯体检：只做**机器能判死**的两条，供写章流程自动调用（不花 token）。
 *
 *   ① 时间线记着某角色已死，本章又出现这个名字；
 *   ② 正文里"某某说/问/道"的某某，人物库里根本没有。
 *
 * 为什么要做成共享函数：novel_consistency 工具和 novel_write_chapter 的落盘流程
 * 要查的是同一件事。两处各写一份正则，迟早一处改了另一处没改——那时候两边都"通过"，
 * 而通过的是两个不同的东西。
 *
 * 返回 { problems, checked, notes }：checked 是"这两项到底查没查"，
 * 时间线空 / 人物库空时对应项为 false，调用方**不许把它当通过**。
 */
function quickConsistency(dir, chapter, text) {
  const problems = []
  const soft = []
  const notes = []
  const checked = { dead: false, speaker: false }
  /** 这些词不是人名：加引号说话也按人名算的坑（「众人说」） */
  const NOT_NAMES = new Set(['他们', '她们', '有人', '众人', '所有人', '没人', '我们', '你们', '大家'])

  // ① 已死角色复现
  const deathAt = new Map()
  try {
    for (const e of readTimeline(dir)) {
      if (e && e.type === 'char_state' && e.entity && /死|身亡|断气|咽气|去世|没了/.test(String(e.change || ''))) {
        const at = Number(e.chapter) || 0
        const prev = deathAt.get(e.entity)
        if (prev === undefined || at < prev) deathAt.set(e.entity, at)
      }
    }
  } catch { /* 时间线读不了当没查 */ }
  if (deathAt.size) {
    checked.dead = true
    for (const [name, at] of deathAt) {
      if (Number(chapter) > at && String(text).includes(name)) {
        problems.push(`「${name}」在第 ${at} 章已经死了，第 ${Number(chapter)} 章又出现了`)
      }
    }
  } else {
    notes.push(readTimeline(dir).length === 0
      ? '时间线是空的——没有「谁在第几章死了」的记录'
      : '时间线里没有角色死亡记录——「已死角色复现」这一项没查')
  }

  // ② 说话的人没进人物库
  let roster = new Set()
  try {
    const lib = readFileSafe(path.join(dir, '小说资料', '人物库.md'))
    for (const raw of lib.split(/\r?\n/)) {
      const line = raw.trim()
      const m = line.match(/^#{1,4}\s*([^\s#：:（(]{1,12})/) || line.match(/^[-*]\s*\*\*([^*]{1,12})\*\*/)
      if (m) roster.add(m[1].trim())
    }
  } catch { /* 没有人物库 */ }
  if (roster.size) {
    checked.speaker = true
    const seen = new Set()
    const re = /(?:^|[。！？”\n])\s*([\u4e00-\u9fa5]{2,3})(?:说|问|道)[：，]?\s*[“"]/g
    let m
    while ((m = re.exec(String(text))) !== null) {
      const name = m[1]
      if (seen.has(name) || roster.has(name) || NOT_NAMES.has(name)) continue
      seen.add(name)
      soft.push(`「${name}」带引号说话了，但人物库里没有——可能只是路人，确认要不要登记`)
    }
  } else {
    notes.push('人物库是空的——「说话的人有没有进人物库」这一项没查')
  }

  return { problems, soft, checked, notes }
}


/**
 * chapterDelta —— 写前对账
 *
 * 为什么要它：细纲是一次排好的，于是最常见的坏法是「连着三章推同一条线、
 * 做同一件事」——单章看没问题，连起来读就是原地打转。
 * 这里在写之前把「本章 vs 前三章」对一遍，只做确定性比较（不调模型）。
 *
 * 返回 { warnings, block }；没有可比对象时 warnings 为空、block 为空。
 */
function chapterDelta(dir, chapterNumber) {
  const out = { warnings: [], block: '' }
  let plan = ''
  try { plan = fs.readFileSync(path.join(dir, '小说资料', '细纲.md'), 'utf8') } catch { return out }
  const secs = new Map()
  // 小节识别走 parsePlanChapters（唯一口径），不再另写 `## 第N章` 正则
  for (const [n, blk] of parsePlanChapters(plan)) secs.set(Number(n), blk.text)
  const grab = (sec, label) => {
    const r = new RegExp('·\\s*' + label + '[：:]\\s*(.+)')
    const hit = sec.match(r)
    return hit ? hit[1].replace(/[（(].*?[）)]/g, '').trim() : ''
  }
  const cur = secs.get(chapterNumber)
  if (!cur) return out
  const curLine = grab(cur, '推进哪条线')
  const curTask = grab(cur, '本章必须推进的一件事')
  const norm = (t) => (t || '').replace(/[\s，。、；：""''（）()]/g, '')
  const bigrams = (t) => { const a = norm(t); const s = new Set(); for (let i = 0; i < a.length - 1; i++) s.add(a.slice(i, i + 2)); return s }
  const sim = (a, b) => {
    const A = bigrams(a); const B = bigrams(b)
    if (!A.size || !B.size) return 0
    let n = 0
    for (const x of A) if (B.has(x)) n++
    return (2 * n) / (A.size + B.size)
  }
  for (const k of [1, 2, 3]) {
    const prev = secs.get(chapterNumber - k)
    if (!prev) continue
    const pLine = grab(prev, '推进哪条线')
    const pTask = grab(prev, '本章必须推进的一件事')
    if (k === 1 && curLine && pLine && norm(curLine) === norm(pLine)) {
      out.warnings.push(`第${chapterNumber}章和第${chapterNumber - 1}章推的是同一条线（${curLine}）——连着两章同一条线，读者会觉得没动`)
    }
    if (curTask && pTask) {
      const r = sim(curTask, pTask)
      if (r >= 0.6) out.warnings.push(`第${chapterNumber}章的推进事项和第${chapterNumber - k}章几乎一样（相似 ${Math.round(r * 100)}%）：${curTask}`)
    }
  }
  if (out.warnings.length) {
    out.block = [
      '【写前对账——这一章必须和前面不一样】',
      ...out.warnings.map((w) => '- ' + w),
      '要么换一条线推，要么把这件事实质推进一大步（换了谁、换了什么代价）。别原地再演一遍。',
    ].join('\n')
  }
  return out
}

/**
 * retractChapterState —— 销一章的旧账引入，重写）
 *
 * 为什么要它：写完的稿会被记进 时间线.jsonl 和 章节摘要.md。
 * 作家回头重写同一章时，旧账还在——于是"新正文"配"旧事实"，
 * 后面每一章都在读一份已经不存在的事。这不是提示词能修的，是账没销。
 * 删除一章时也用同一份逻辑（UI 的 chapter:delete 直接调它）。
 *
 * 只撤这一章的：时间线里 chapter 字段等于 N 的行、摘要里该章那一节。
 * 不碰别的章，不调模型。返回撤销条数（写章/删章时记进返回体，让人看见）。
 *
 * 调用顺序：必须在正文落盘成功之后才调它。
 *   先撤账再落正文时，写盘失败（磁盘满 / 被占用）会留下旧正文与已删的
 *   摘要、时间线，账稿互相矛盾且旧账无备份。现在先写正文再撤账，
 *   本函数自带备份与原子写，删错可恢复。
 *
 * @returns {number} 撤掉的账目条数（时间线行数 + 摘要节数）
 */
function retractChapterState(dir, chapterNumber) {
  const n = Number(chapterNumber)
  let dropped = 0
  const tlPath = path.join(dir, '小说资料', '时间线.jsonl')
  let tlRaw = null
  try { tlRaw = fs.readFileSync(tlPath, 'utf8') } catch { /* 没时间线就算了 */ }
  if (tlRaw && tlRaw.trim()) {
    let removed = 0
    const keep = tlRaw.split(/\r?\n/).filter((line) => {
      if (!line.trim()) return false
      let o = null
      try { o = JSON.parse(line) } catch { return true }
      const ch = Number(o.chapter ?? o.章 ?? NaN)
      if (ch === n) { removed++; return false }
      return true
    })
    if (removed > 0) {
      backupInfoFile(tlPath, dir)
      writeFileSafe(tlPath, keep.join('\n') + (keep.length ? '\n' : ''))
      dropped += removed
    }
  }
  const sumPath = path.join(dir, '小说资料', '章节摘要.md')
  try {
    const raw = fs.readFileSync(sumPath, 'utf8')
    const re = summaryBlockRe(n)
    if (re.test(raw)) {
      backupInfoFile(sumPath, dir)
      writeFileSafe(sumPath, raw.replace(re, '').replace(/\n{3,}/g, '\n\n'))
      dropped++
    }
  } catch { /* 没摘要就算了 */ }
  return dropped
}

/**
 * reviseChapterTask —— 写之前把"这一章要做的那件事"改掉
 *
 * 为什么要它：实测过「写前对账」只会告警没用——细纲写着"拆收音机"，
 * 模型手上没有替代指令，只能换个说法再拆一遍。
 * 所以重复一旦发生，必须在动笔之前就把要求换掉，而不是写的时候唠叨。
 *
 * 只调一次小模型（220 token），结果缓存到 .wuqiao/chapter-task/第N章.json，
 * 同一章重写不会重复花钱。失败就返回 null，调用方退回原细纲。
 */
async function reviseChapterTask(dir, chapterNumber, warnings) {
  const cacheDir = path.join(dir, '.wuqiao', 'chapter-task')
  const cache = path.join(cacheDir, '第' + chapterNumber + '章.json')
  try {
    const hit = JSON.parse(fs.readFileSync(cache, 'utf8'))
    if (hit && hit.task) return hit
  } catch { /* 没缓存 */ }

  const plan = (() => { try { return fs.readFileSync(path.join(dir, '小说资料', '细纲.md'), 'utf8') } catch { return '' } })()
  // 小节识别走 parsePlanChapters（唯一口径），不再另写 `## 第N章` 正则
  const planParsed = parsePlanChapters(plan)
  const grab = (n, label) => {
    const blk = planParsed.get(Number(n))
    if (!blk) return ''
    const m = blk.text.match(new RegExp('·\\s*' + label + '[：:]\\s*(.+)'))
    return m ? m[1].replace(/[（(].*?[）)]/g, '').trim() : ''
  }
  const prev = [1, 2, 3].map((k) => {
    const n = chapterNumber - k
    const t = grab(n, '本章必须推进的一件事')
    return t ? `第${n}章：${t}（${grab(n, '推进哪条线') || '未标线'}）` : ''
  }).filter(Boolean)
  const cur = grab(chapterNumber, '本章必须推进的一件事')
  const line = grab(chapterNumber, '推进哪条线')
  const volume = (() => { try { return fs.readFileSync(path.join(dir, '小说资料', '卷纲.md'), 'utf8').slice(0, 800) } catch { return '' } })()

  const system = [
    '你是在帮作者排下一章要发生什么，不是写正文。',
    '下面列出前面几章"推进了什么"，以及这一章原本要做的事——它和前面重复了。',
    '请给出一条**替换**这一章要求的方案：一句话，写清"这一章必须发生的那一件不同的事"。',
    '要求：①必须真的往前推（换人、换代价、换信息）；②不要写过程和细节；③不超过 40 字。',
    '只输出两行：第一行「新要求：…」，第二行「为什么不同：…」。不要别的。',
  ].join('\n')

  const prompt = [
    prev.length ? '【前面几章推进了什么】\n' + prev.join('\n') : '（前面没有可比章节）',
    volume ? '【这一卷要打到哪】\n' + volume : '',
    '【这一章原本要做的事】' + (cur || '（未写）') + (line ? '（' + line + '）' : ''),
    '【重复判定】\n' + (warnings || []).map((w) => '- ' + w).join('\n'),
  ].filter(Boolean).join('\n\n')

  try {
    const out = await deepseek({ system, prompt, maxTokens: 220, temperature: 0.7, purpose: 'outline' })
    const text = String(out || '').trim()
    const mTask = text.match(/新要求[：:]\s*(.+)/)
    const mWhy = text.match(/为什么不同[：:]\s*(.+)/)
    if (!mTask) return null
    const result = { task: mTask[1].trim(), why: mWhy ? mWhy[1].trim() : '', at: new Date().toISOString() }
    try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(cache, JSON.stringify(result, null, 2), 'utf8') } catch { /* 缓存失败不影响 */ }
    return result
  } catch {
    return null
  }
}

/**
 * applyRevisedTask —— 把对账改出来的新要求写回细纲
 *
 * 为什么必须写回：对账是拿细纲和细纲比。如果只在 prompt 里临时覆盖，
 * 正文写了"拿去修理铺"，细纲还写着"拆收音机"——下一章再对账，比对的就是
 * 一个已经没发生的版本。机制自己会失真。
 *
 * 写回时留痕：`· 本章必须推进的一件事：<新>  ←（按对账自动修正；原：<旧>）`，
 * 第一次改动前把原文件复制到 `.wuqiao/细纲.原.md`，只备一次。
 */
function applyRevisedTask(dir, chapterNumber, revised) {
  if (!revised || !revised.task) return false
  const file = path.join(dir, '小说资料', '细纲.md')
  let raw = ''
  try { raw = fs.readFileSync(file, 'utf8') } catch { return false }
  // 小节定位走 parsePlanChapters（唯一口径），按行号切片替换，不再另写章标题正则
  const hit = parsePlanChapters(raw).get(Number(chapterNumber))
  if (!hit) return false
  const lines = raw.split('\n')
  const sec = lines.slice(hit.startLine, hit.endLine).join('\n')
  const lineRe = /(·\s*本章必须推进的一件事[：:]\s*)([^\n]*)/
  const lm = sec.match(lineRe)
  if (!lm) return false
  if (sec.includes('按对账自动修正')) return false
  const oldTask = lm[2].replace(/[（(].*?[）)]/g, '').trim()
  if (!oldTask || oldTask === revised.task) return false
  const newLine = lm[1] + revised.task + '  ←（按对账自动修正；原：' + oldTask + '）'
  const nextSec = sec.replace(lineRe, newLine)
  const backup = path.join(dir, '.wuqiao', '细纲.原.md')
  try {
    if (!fs.existsSync(backup)) { fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.writeFileSync(backup, raw, 'utf8') }
  } catch { /* 备份失败不拦 */ }
  lines.splice(hit.startLine, hit.endLine - hit.startLine, nextSec)
  fs.writeFileSync(file, lines.join('\n'), 'utf8')
  return true
}

/** ── 团队黑板 ─────────────────────────────────────────────
 *  各领域（拆书 / 评审 / 大纲 / 体检）把自己的结论写成一行 JSON 追加到
 *  `<书>/.wuqiao/board.jsonl`；写章时按 key 取最新一条注入。
 *
 *  为什么用文件而不是"让模型记住"：换模型、换会话、上下文一压，记忆就没了；
 *  文件是唯一不会被压缩吃掉的东西。append-only，谁写谁不覆盖，出事能倒查。
 */
function boardPath(dir) { return path.join(dir, '.wuqiao', 'board.jsonl') }

function boardAppend(dir, entry) {
  try {
    const p = boardPath(dir)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const rec = { at: new Date().toISOString(), ...entry }
    fs.appendFileSync(p, JSON.stringify(rec) + '\n', 'utf-8')
    return true
  } catch { return false }
}

function boardRead(dir, opts = {}) {
  const limit = typeof opts.limit === 'number' ? opts.limit : 8
  const only = Array.isArray(opts.keys) && opts.keys.length ? new Set(opts.keys) : null
  /* 按章过滤：写第 N 章时，只保留「全书级（chapter 0/缺省）」和「最近 window 章内」的结论。
   *  不加这条，写到第 60 章还会看到第 1 章那句"开头想跳读"——那不是提醒，是噪音。 */
  const chapter = typeof opts.chapter === 'number' && opts.chapter > 0 ? opts.chapter : null
  const window = typeof opts.window === 'number' ? opts.window : 3
  let lines = []
  try {
    lines = fs.readFileSync(boardPath(dir), 'utf-8').split(/\r?\n/).filter(Boolean)
  } catch { return [] }
  const latest = new Map()
  for (const line of lines) {
    let rec = null
    try { rec = JSON.parse(line) } catch { continue }
    if (!rec || !rec.key || !rec.text) continue
    if (only && !only.has(rec.key)) continue
    if (chapter) {
      const c = typeof rec.chapter === 'number' ? rec.chapter : 0
      if (c > 0 && c < chapter - window) continue
    }
    latest.set(rec.key, rec)
  }
  return [...latest.values()].slice(-limit)
}

/** 把某个 key 的最新一条标成 done / open（采纳记录的第一步：至少知道"这条处理过没有"）。
 *  不是"验收"，只是记账——真要判"这章照做了没有"得靠人看，机器只能记事件。 */
function boardMark(dir, key, status) {
  try {
    const p = boardPath(dir)
    const rows = fs.readFileSync(p, 'utf-8').split(/\r?\n/).filter(Boolean)
    let hit = -1
    for (let i = rows.length - 1; i >= 0; i--) {
      try { if (JSON.parse(rows[i]).key === key) { hit = i; break } } catch { /* 跳过坏行 */ }
    }
    if (hit < 0) return false
    const rec = JSON.parse(rows[hit])
    rec.status = status === 'done' ? 'done' : 'open'
    rec.markedAt = new Date().toISOString()
    rows[hit] = JSON.stringify(rec)
    fs.writeFileSync(p, rows.join('\n') + '\n', 'utf-8')
    return true
  } catch { return false }
}

/** 两条结论互相打架吗——只认"同样想动同一处、方向相反"这一种。
 *  这不是语义理解，是词面反向：一个人说删/砍，另一个人说加长/展开。
 *  判不准就不报（误报比漏报更烦人：作家看到假冲突就不再看第三条真冲突）。
 */
const BOARD_DROP = /删掉|删去|砍掉|砍了|去掉|不要写|cut|remove/i
const BOARD_ADD = /扩写|加长|展开|补写|多写|写长|加一段|再细一点/i
function boardConflicts(recs) {
  const out = []
  for (let i = 0; i < recs.length; i++) {
    for (let j = i + 1; j < recs.length; j++) {
      const a = recs[i], b = recs[j]
      if (!a || !b || !a.text || !b.text) continue
      const aDrop = BOARD_DROP.test(a.text), aAdd = BOARD_ADD.test(a.text)
      const bDrop = BOARD_DROP.test(b.text), bAdd = BOARD_ADD.test(b.text)
      if ((aDrop && bAdd) || (aAdd && bDrop)) {
        out.push({ a, b })
      }
    }
  }
  return out
}

function boardBlock(dir, opts = {}) {
  const recs = boardRead(dir, opts)
  if (!recs.length) return ''
  const body = recs.map(r => `· [${r.from || '?​'}] ${r.text}`).join('\n')
  const conflicts = boardConflicts(recs)
  const warn = conflicts.length
    ? `\n\n⚠ 下面这几组方向相反，别两边都照做——挑一个，或者在正文里说清为什么只做一个：\n` +
      conflicts.map(c => `  · [${c.a.from || '?'}] ${String(c.a.text).slice(0, 60)}  ⟷  [${c.b.from || '?'}] ${String(c.b.text).slice(0, 60)}`).join('\n')
    : ''
  return `【团队结论（其它领域留下的，写之前先看一眼——别写出跟它们打架的东西）】\n${body}${warn}`
}
/* ===== 小说资料文档表：工具侧的唯一口径 =====
 *
 * 界面把这份表当「资料页的行」（src/shared/book-docs.ts），工具把它当 file 参数的取值。
 * 两份表必须一致：src/shared/__tests__/book-docs.test.ts 直接 require 这里的
 * BOOK_DOCS 对拍，改一边漏一边门就红。
 *
 * writtenBy：这份文档归哪个工具写。novel_update_state 只收**没有** writtenBy 的
 * （整文件覆盖语义）；有 writtenBy 的走专用工具，因为它们的写入有额外结构契约
 * （细纲要按 `## 第N章` 分节、大纲与卷纲要能被 readOutline/volumeOf 解析）。
 *
 * injectMax：写章时这份文档最多注入多少字。超出的尾部作者以为生效了、其实没进上下文。
 * 只在 reader 有明确常量时登记，不猜数字。
 */
const BOOK_DOCS = [
  { key: 'worldbuilding', name: '世界观', file: '世界观.md', mergeEntries: true },
  { key: 'characters', name: '人物库', file: '人物库.md', mergeEntries: true },
  { key: 'material', name: '素材库', file: '素材库.md', injectMax: MATERIAL_INJECT_MAX },
  { key: 'author_intent', name: '创作罗盘', file: 'author_intent.md', injectMax: AUTHOR_INTENT_INJECT_MAX },
  { key: 'outline', name: '全书大纲', file: '大纲.md', writtenBy: 'novel_plan' },
  { key: 'volume_plan', name: '卷纲', file: '卷纲.md', writtenBy: 'novel_plan' },
  { key: 'chapter_plan', name: '细纲', file: '细纲.md', writtenBy: 'novel_plan' },
  { key: 'summary', name: '章节摘要', file: '章节摘要.md' },
  /* 伏笔：novel_foreshadow 管登记/回收；整份改（改错的名字、重排章号）走 update_state。
   * 落盘后必须还能被 readForeshadows 解析出至少一行，否则写进去等于把账本砸了。 */
  { key: 'foreshadows', name: '伏笔', file: '伏笔.md', verifyRows: true },
  { key: 'style_memory', name: '文风记忆', file: '文风记忆.md', injectMax: STYLE_INJECT_MAX },
  { key: 'voice_profile', name: '角色语气档案', file: '角色语气档案.md', injectMax: VOICE_PROFILE_INJECT_MAX },
]

/**
 * 文档键 / 显示名 / 文件名 → 文档定义。
 * 三种写法都认：模型的参数值写成 `author_intent`、`创作罗盘`、`author_intent.md`
 * 都是同一份文件——「未知文件」这种拒绝只该发生在真的没有这份文档时。
 */
function resolveBookDoc(raw) {
  const text = String(raw || '').trim()
  if (!text) return undefined
  const lower = text.toLowerCase()
  return BOOK_DOCS.find((d) => d.key === lower)
    || BOOK_DOCS.find((d) => d.name === text)
    || BOOK_DOCS.find((d) => d.file === text)
    || BOOK_DOCS.find((d) => d.file.replace(/\.md$/i, '') === lower)
}

/** 文档的真实路径：<书>/小说资料/<file>。文件名不按显示名拼——创作罗盘是 author_intent.md */
function bookDocFile(def, dir = projectDir()) {
  return path.join(novelInfoDir(dir), def.file)
}

module.exports = {
  boardAppend,
  boardRead,
  boardBlock,
  boardConflicts,
  boardMark,
  /* 原子写（同目录 tmp → rename）：工具层落盘统一走这里，别再各自 writeFileSync */
  writeFileSafe,
  readFileSafe,
  rolePrompt,
  applyRevisedTask,
  reviseChapterTask,
  retractChapterState,
  chapterDelta,
  deepseek,
  // 测试钩子：验证「写作用模型」解析（业务路径不经过它）
  _llm: { resolveLLM, readWritingModel, readModelRoles, MODEL_ROLES },
  read3md,
  listChapters, listChapterNumbers, readChapterText, pickChapterFileName, chapterWriteFile, nextChapterNumber, readRecentChapters, saveChapter,
  chapterTitlesPath, chapterTrashDir, resolveChapterTarget, moveChapterToTrash, removeChapterTitle, recordChapterTitle, deleteChapter,
  listChapterTrash, restoreChapterFromTrash, deleteChapterTrashItem, emptyChapterTrash, pruneChapterTrash,
  smartTruncate,
  styleRules,
  lintChapterText,
  L0_OF_RULE,
  redlineCheck,
  planNumberAudit,
  quickConsistency,
  lintHumanVoice,
  bookVoiceVariance,
  
  buildVoiceProfiles,
  formatVoiceProfiles,
  novelInfoDir, chapterDir,
  /* 资料文档表：界面路径解析、update_state 的参数解析、测试对拍共用这一份 */
  BOOK_DOCS, resolveBookDoc, bookDocFile,
  styleRulesL0, styleRulesFull, styleRulesPart,
  checkStyle,
  checkBeats,
  projectDir,
  sourceDirs, resolveSourceFile, listSources,
  searchKnowledge, KB_AUTO_INJECT,
  readStyleMemory,
  readVoiceProfile,
  readAuthorIntent, ensureAuthorIntent,
  readMaterialLibrary,
  readRealDetailSamples,
  // 真人段落池：以前只有 styleRules()（仅直写模式）用它 → 接管模式下这些样本从没进过模型。
  // 现在 novel_read_state 每章直接注入，人写原句才是文风真源。
  realPassages, formatPassages, genreGapHint, readStyleAnchor, readStyleRules,
  readVolumePlan, writeVolumePlan, volumeOf,
  readAnchorConfig, writeAnchorConfig,
  createProject,
  readOutline, readOutlineForChapter, writeOutline, readPlan, writePlan, getChapterPlan, isPlanDone, markPlanDone, clearPlanDone,
  extractConcretes, checkPlanThickness,
  readForeshadows, addForeshadow, recycleForeshadow, checkForeshadows, autoRecycleDue, foreshadowCore,
  readRecentSummaries, readBriefSummaries, parsePlanChapters, findChapterHeading, readKnowledgeEvents, pickByEntity, splitSentences, extractQuotedSpans, readRecentPlanSections, assembleCharacters,
  appendTimeline, readTimeline, hasChapterReflow, markChapterReflow, clearChapterReflow, clearChapterEntries,
  markReflowFailed, clearReflowFailed, readReflowFailures,
  /* 账本整体快照：回灌失败时五份账本一起回到写前状态（逐份回滚，如实报告） */
  snapshotStateFiles, restoreStateFiles,
  clearWorldSection,
  writebackCharacters, writebackWorld, upsertSummary,
  /* 章号口径（中文数字与文件名）：测试与工具共用同一份 */
  cnNumeralToArabic, chapterNumberFromName,
  /* 删章：界面删章与 AI 删章走同一份移动实现，别一边进回收站一边真删 */
  moveChapterToTrash, deleteChapter, chapterTrashDir,
  /* 回收站面板：列表 / 恢复 / 单个永久删 / 清空与按天数清理 */
  listChapterTrash, restoreChapterFromTrash, deleteChapterTrashItem, emptyChapterTrash, pruneChapterTrash,
}
