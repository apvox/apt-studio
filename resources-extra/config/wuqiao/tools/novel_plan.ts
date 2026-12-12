/**
 * novel_plan — 细纲系统（全书大纲 + 每章细纲）
 *
 * 场景：长篇连载的骨架。建书/设定完成后，规划全书（init）、分卷（volume）、
 * 逐章细纲（chapter）——写章时注入细纲，保证每章有明确情节/冲突/钩子，不崩盘。
 * 数据：小说资料/大纲.md + 小说资料/细纲.md（纯文件，人可手改）。
 * 成本：init/chapter 各 1 次 LLM（规划成本，非写章成本）；volume/list 纯文件 0 LLM。
 */
import { tool } from '../plugin'
import {
  deepseek, read3md, readOutline, writeOutline, readPlan, writePlan,
  getChapterPlan, isPlanDone, smartTruncate, readRecentChapters, readTimeline, parsePlanChapters,
  readKnowledgeEvents, pickByEntity, readRecentPlanSections,
  checkBeats,
  planNumberAudit,
  readVolumePlan, writeVolumePlan, volumeOf, rolePrompt,
} from './novel-core.js'

const SYSTEM = '你是资深网文策划编辑，擅长把世界观和人物变成可执行的连载大纲。输出 Markdown，不废话。'
  + (rolePrompt('outline') ? '\n\n' + rolePrompt('outline') : '')

/** 生成全书大纲（1 次 LLM） */
async function genOutline() {
  const st = read3md()
  const world = smartTruncate(st.worldbuilding, 1500)
  const chars = smartTruncate(st.characters, 1200)
  // let(不能 const——下面追加正文对照 prompt +=)——曾因 const 赋值导致工具加载 BuildMessage 报错→所有 message 500
  let prompt = `基于以下世界观和人物，写一份可执行的《全书大纲》：

【世界观】${world}

【人物库】${chars}

大纲必须包含：
## 三问（写给谁看/燃点在哪/与同类有何不同）
## 故事主线（一句话 + 起因→发展→转折→高潮→结局）
## 结局锁定（防烂尾——全书结局一句话锁死：主角最后怎样/最大悬念如何收/书以什么收尾。先写结局然后锁起来——写完全书不许悄悄改结局，除非作家明确推翻；网文差评主因=烂尾）
## 分卷结构（2-4 卷，每卷标章节范围/字数/核心冲突/卷末钩子）
## 黄金三章（第1-3章分别完成什么：核心设定展示/核心矛盾引爆/首个爽点或悬念）
## 主要燃点列表（10 个以上，沿主线分布，标注大概章节位置）
## 伏笔计划（本卷埋什么/本卷收什么）

不要写成设定集——要可执行的规划，每卷有明确冲突走向。`
  // 一致性根治：生成大纲前读已有正文（若有）——关键设定/时间线必须与正文一致（用户实测:大纲收音机时机与正文矛盾）
  const written = readRecentChapters(3)
  if (written.length > 0) {
    const writtenText = written.map(c => `【第${c.number}章】\n${c.content.slice(-800)}`).join('\n\n')
    prompt += `\n\n【已有正文（对照一致性——大纲中的事件/时间线/角色状态必须与正文一致，冲突以正文为准）】\n${writtenText}`
  }
  const text = await deepseek({ system: SYSTEM, prompt, temperature: 0.7, maxTokens: 6000, purpose: 'outline' })
  writeOutline(text.trim())
  return text.trim()
}

/** 生成第 N 章细纲（1 次 LLM） */
async function genChapterPlan(n) {
  const outline = smartTruncate(readOutline(), 1800)
  // 细纲不能等比例压缩：它按 `## 第N章` 分节（68 章 = 68 节），
  // 8 万字压进 1500 字符后每章只剩标题残句，模型会编造主角与道具。
  // 改为保留最近几章完整：写第 97 章只需要 91-96 章的细节。
  const plan = readRecentPlanSections(n, 6)
  const st = read3md()
  const summary = smartTruncate(st.summary, 1200)
  // 一致性根治（用户实测:大纲收音机时机与正文矛盾——规划不读正文是根因）：
  //   细纲生成对照最近正文——人物状态/事件时间线以正文为准，发现冲突先修正
  const recent = readRecentChapters(2)
  const recentText = recent.length > 0
    ? recent.map(c => `【第${c.number}章】\n${c.content.slice(-1200)}`).join('\n\n')
    : '（暂无正文）'
  // 排期检查（治「每章同一个开头」和「每章都留钩子」）：
  //   背景：全书 150 章，作者抱怨"无论怎么改都是那种开头"、"每章都留钩子致钩子失效"。
  //   根因：细纲模板里没有"开头方式/结尾方式"这两栏，所以每章都自动落到同一种。
  //   做法：读前两章的细纲，把它们的开头/结尾方式提出来，明确禁止本章重复。
  const scheduleNote = (() => {
    const full = readPlan()
    // 小节识别走 core 的 parsePlanChapters（唯一口径），不另写 `## 第N章` 正则
    const parsed = parsePlanChapters(full)
    const openKinds: string[] = []
    const endKinds: string[] = []
    for (let k = n - 1; k >= Math.max(1, n - 2); k--) {
      const blk = parsed.get(k)
      if (!blk) continue
      const openM = blk.text.match(/-\s*开头[：:]\s*([^\n]{0,40})/)
      const endM = blk.text.match(/-\s*结尾[：:]\s*([^\n]{0,40})/)
      if (openM) openKinds.push(`第${k}章用了「${openM[1].trim()}」`)
      if (endM) endKinds.push(`第${k}章用了「${endM[1].trim()}」`)
    }
    if (openKinds.length === 0 && endKinds.length === 0) return ''
    return `\n【排期约束（前两章的写法，本章不许重复）】\n${[...openKinds, ...endKinds].join('\n')}\n`
  })()

  // 细纲阶段注入知情状态
  //
  //   为什么加在这一层（而不是写章 prompt）：
  //   助手是接管模式——自己写正文，用 text 参数传给 novel_write_chapter 落盘，
  //   那条路不会走 LLM 直写，写章 prompt 压根用不到。它真正必然经过的只有：
  //   细纲 → 正文。所以状态必须在细纲这一步就摆到它眼前。
  //   （novel_read_state 也加了同样的一栏，但那条是"动笔前先看一眼"的建议，
  //     助手可能不调；细纲是它写一章必经的，这里更硬。）
  //
  //   注什么：截至第 n 章之前，主要人物已经知道的；以及第 n 章之后才发生的（防说漏）。
  //   各取信息量最大的 4 个角色 × 最近 4 条，控制在几百字。
  const knowledgeNote = (() => {
    try {
      // 去重：改用 novel-core 的 readKnowledgeEvents / pickByEntity
      //   （原来这段在 novel_plan / novel_read_state / novel_write_chapter 里各写了一遍）
      const kn = readKnowledgeEvents()
      if (!kn.length) return ''
      const pick = (rows: ReturnType<typeof readKnowledgeEvents>) => pickByEntity(rows)
      const known = pick(kn.filter((e) => Number(e.chapter) < n))
      const unknown = pick(kn.filter((e) => Number(e.chapter) > n))
      let out = '\n【人物知情状态（写【知识状态】栏的依据——必须和这里对得上）】\n'
      if (known.length) {
        out += '截至本章之前，主要人物已经知道的：\n'
        for (const g of known) {
          out += `  ${g.name}：\n`
          for (const e of g.list) out += `    · ${e.change}\n`
        }
        out += '  ★ 以上按信息量排序，不是本章出场名单；本章视角人物不在这几位的，只取相关的用。\n'
      }
      if (unknown.length) {
        out += '★ 本章之后才发生的——别让任何人在本章说漏、也别写成他们已经知道了：\n'
        for (const g of unknown) {
          out += `  ${g.name}：\n`
          for (const e of g.list) out += `    · ${e.change}\n`
        }
      }
      return out
    } catch {
      return ''
    }
  })()

  const prompt = `为《第${n}章》写细纲（章节名你定）。

【全书大纲】${outline}

【已有细纲（供衔接，勿重复）】${plan || '（暂无）'}

【章节摘要（前文进度）】${summary || '（暂无）'}
${scheduleNote}${knowledgeNote}
【前文正文（对照一致性——人物状态/事件时间线/关键设定必须与正文一致，发现冲突以正文为准先修正）】${recentText}

细纲格式（严格执行，这是写章的唯一依据）：
## 第${n}章 《章名》
- 场景：地点 + 时间（★时间**可选**。原书 150 章实测：68% 的章开头没有时间词，直接进场景。
        只有在"时间是这场戏的一部分"时才写具体时间。写的话，连续三章不许同一个时段
        ——连着三章都"上午十点"，就是时间锚指纹）
- 功能：这场戏解决什么（一句话）+ 定位（主线推进/副线推进/立人物/埋线/回收/过渡）
- ★节奏位置：这一章在呼吸曲线的哪一格（开场立势 / 小高潮 / 中高潮 / 大高潮 / 回落期 / 日常推进）
  ★ 依据 novel-pacing：小高潮每 2-3 章、中高潮每 8-10 章、大高潮每卷（30-50章）。
    高潮后必须有回落期（长度是高潮的 1/3-1/2）——一直紧绷读者会疲劳。
    写完对照前几章：连着三章都是"小高潮"就是节奏平了。
- ★开篇功能（不是句式！）：这一章开头要干什么——五选一，功能不同才换
  · 甜蜜陷阱：先给甜头再埋刀（读者知道真相，角色不知道）
  · 暴力破冰：极端场景/视觉冲击，瞬间抓住注意力
  · 温情破题：平静表面下暗流，用角色反应暗示重量（不直接说"很感人"）
  · 诡异迷局：有方向的困惑（所有谜题指向同一个核心问题）
  · 宏大叙事：用"邀请"代替"展示"
  改：原来是"动作/对话/物件/环境/悬念"五选一，**那是句式，换句式≠换效果**。
    实测爆款的开篇靠的是"功能"（制造信息差/悬念/共情），不是靠"第一句是什么类型"。
- ★**把"这一场的第一下动作"写在最前面**（这条决定开场第一句）：
  · 实测：把"在场：陈默（躺着，手背贴棉球）"放在第一条，写出来第一句就是
    「陈默躺在六床，手背上的棉球还没揭，胶带翘起一个角。」——**你给的第一项，就是它的第一句**。
  · 所以第一条写动作，不写状态：谁推门进来、谁先开口、谁先递东西。"躺着/坐着/靠着/身上的伤"往后放。- ★**时间账（必须先算，再写正文；算不通就改设定）**：
  · 现在几点 / 死线几点 / 正常需要几分钟 / 已经耽误几分钟 / 还差多少。
  · 例：现在 23:50，死线 00:00，正常 8 分钟到站再走 3 分钟，共 11 分钟——**本来就已经迟到一分钟**，
    所以他一开始就该是"已经晚了"，而不是"还来得及"。
  · 时间账不许含糊：读者会算。算不通的设定（比如还剩 1 分钟还差三站）就是"写文不带脑子"。
- ★**这一章他做的决定（至少两个，缺了这章就是"观察机器"）**：
  · 必须是改变处境的**动作**：起身/推门/下车/开口问/拒绝/把东西塞回去/当着他的面做某件事。
  · **不许写"他看出了什么""他明白了什么""他数了几遍"** —— 那都不算决定。
  · 每个动作都要能当场回答"他为什么现在做这个"；**答案不许是"因为他有这个习惯/毛病"**（那就是给剧情硬安行为）。
  · 关键信息（人数/时间/顺序）从场景里露出来（别人的话、广播、票、屏幕），**不许靠主角的特殊习惯去数**。
  · ★实测：一章 1216 字里主角主动决定 0 个、观察词 26.3/千字（真人 2.3–9.1），
    读者读完只记得三条广播，记不住人。
- ★**人称与语气（口径只有一处：L0）**：
  · L0 定的是「细纲写明就照细纲，没写默认第三人称限知」。**这里不许另立口径**——
    以前这一栏写的是"默认定第一人称"，跟 L0 打架：量具报人称漂移，作家照着改，把一致的第三人称改乱。
  · 所以这栏要么写明"第一人称/第三人称"，要么留空（留空＝第三人称限知）；两章之间不许换人称。
  · 语气跟着叙述者走：他的用词、他的偏见、他嘴上那句碎话（"你说这人，六年了，撒个谎还学不会"）。
  · 语气要能听出是谁在说：他怎么损人、怎么骂自己、怎么说反话。
- - ★**事实表（写了的地方要自洽，没写的地方模型会自己编）**：
  · 逐条写清：这一场里"谁在第几秒在哪、身体状态如何、钱和关键物件在谁手上、有没有外人在场"。
  · **凡是你没写的空缺，模型都会用一个现成套路补上。**实测：没写点滴状态，它就写出
    "我按了铃，护士忙"——而回血是急事，护士忙不忙跟按不按铃无关。
  · 判据：每一个"需要解释的空缺"，要么写死，要么明确写"这里不许补"。
- ★**这一章最大的事实/异常（读者第一段就必须知道）**：
  一件事，写清"有多大、后果是什么"。它通常在后半章才发生，但开场就要交出去（后果前置）。
  ★判据：把这句话单独念一遍——念完读者会不会想知道"然后呢"？不会，就还没找到最大的那件事。
  ★实测（同一内容，三次生成的第一句）：
    · 按时间顺序从最小动作起手 →「沈迟把登记册推过去。」（读者三行就走）
    · 加"谁在讲" →「这本破册子最烦人的地方，就是它比我还较真。」（有声音，但事还是太小）
    · 最大的事实前置 →「名字改多了会淡。淡没了，人就等于"走"了……下一个淡的就是我。」
  → **网文的开场是"后果/规模前置"，不是"时间顺序"。**- ★**谁在讲**（这一条比其他所有要求都重要，缺了整章就是机器在报事）：
  · 叙述者是谁：紧贴哪个角色的第三人称（他的用词、他的偏见都在字里），还是第一人称
  · 他此刻的态度：他嫌什么、怕什么、护着什么；他对这件事有火气还是没有
  · 他怎么看人、怎么说话：先看手还是先看脸；客气还是不客气
  · **每一句都要能听出是他在说。**"沈昼把登记册推过去"这种是中立镜头——谁在看？他什么态度？
    没有，那就不是小说，是记录。
  ★实测：同一份细纲、同一字数，只加"谁在讲、他什么态度"，
  第一句从「沈迟把登记册推过去。」变成「这本破册子最烦人的地方，就是它比我还较真。」- ★这一章的四件事（缺一条就重想，别急着写节拍）：
  · **他要什么**：这一章里要办成的一件具体事（能办成或办砸，不许写"想弄清真相"这种无限任务）
  · **他怕什么**：具体到一件能被拿走的东西（钱 / 名字 / 一个名额 / 一个人的命 / 一个不能丢的脸面）
  · **这一章结束时他丢了什么或得到了什么**：不许写"他知道得更多了"——那是没变化
  · **谁在看**：在场之外的旁观者是谁，他们什么反应（羞耻和面子都来自别人）
- ★**拍数按这一章的事拆，不按字数凑**：一拍一件事，事不够就少写几拍、宁可短。
  ★不要为了凑长度加描写：灯泡响、笔描三遍、透明胶粘过——全是废话。
  → 事不够就别写那么长。要么加一件真事，要么这一章就短，不许用描写撑。
- **每一拍只写三样：谁想干什么 → 谁挡着 → 结束时什么变了。不写动作过程。**- ★可算的矛盾：这一章里要有一个读者能自己核对的数量差错（人数 / 时长 / 笔画 / 银钱 / 名字少了半边），
  并且由主角**当场算出来**。★"看起来不对劲"不算，得是能数出来的。
- 节拍：1. … 2. … 3. …
    ★ 每一拍**必须**写全这三样（缺一不可）：
      ① **在场**：这一拍有谁？（写名字。不足两人 → 必须写清"他和谁说话"——
         电话/门口的人/回忆里的对话。一个人闷头做事的拍最多连两拍，第三拍必须有人进来或有个声音）
      ② **交换**：这一拍谁告诉谁什么？谁知道了新东西？（没有信息交换的拍 = 可以删）
         ★ **阻力**：这条信息为什么不容易说出来？
           （不想说 / 说了有代价 / 说的人自己也不确定 / 说的时候被打断 / 得先付点什么）
           ★ 为什么要有这条（实测）：
             同一段审问，只写「谁告诉谁什么」→ 模型写成「A问→B答→A再问→B答」，
               每句精确回答，像审讯记录（"复查什么？""三号厅近半年的记录"）。
             加了「阻力」→ 出现答非所问、反问、被别的事打断、沉默、别人抢话，
               信息是被挤出来的（"管理处哪科？" / 沈砚嘴张了张，没出声 / "小满。"沈砚打断她）。
           ★ 判据：这一拍里，有没有**两句话之间插进了别的事**（别人的伤/快灭的香/一个岔子）？
             全是直线问答 = 这拍有问题。
      ③ **变化**：这一拍结束时什么状态变了？（人/物/谁知道了什么）
    ★ 为什么这么要求（实测，不是推测）：
      同一场景、同一模型、只改「这场有没有人能说话」——
        纯独处（沈砚一个人在化妆间）  动作密度 0.55、对话句 0%
        加个门口保安搭两句话          动作密度 0.24、对话句 21%
      另一次：电梯里有个沉默乘客 0.06 vs 殡仪馆一个人值夜班 0.47（8 倍）
      → **场景里没人说话时，写手只能用动作填**。这就是"一步一步，走了多少步也要说"。
      → 所以细纲必须保证：不能连续三拍没人说话。
    ★ 判据：读完这一拍，能不能说出"谁和谁谈了什么"？说不出 → 这拍有问题。
- 【人物此刻】他在想什么/在意什么/烦什么（★这一栏是写章时视角渗透的唯一依据）
- 【知识状态】人物：谁此刻知道什么｜读者：读者此刻知道什么、还不知道什么
- ★断章钩子：从下面六类里**挑具体的那一个**，并且标强度
  · 悬念类（最常用）关键信息即将揭露 / 意外人物出现 / 真相即将浮出 / 危机即将爆发 / 秘密即将暴露
  · 危机类（最紧张）生死关头 / 强敌降临 / 陷阱触发 / 计划失败 / 背叛发生
  · 反转类（最意外）身份即将揭露 / 真相反转 / 敌友转换 / 局势逆转 / 意外变故
  · 期待类（最上头）即将突破 / 宝物即将到手 / 比赛结果 / 考核成绩 / 表白回应
  · 情感类（最扎心）情感爆发 / 误会即将解开 / 重逢离别 / 牺牲 / 告白回应
  · 信息类（最烧脑）重大消息 / 阴谋揭露 / 世界观重大信息 / 前世记忆觉醒 / 系统提示音
  强度：弱（日常章）/ 中（普通章）/ 强（关键章）/ 超强（卷末·大转折）
  ★★ 硬规矩：**上一章的钩子必须在本章前 1/3 处被碰到**（回收或推进）。
     连续 3 章只设不收 = 读者失去信任，比文笔差更致命。
  改：原来是"钩子/收束/留白 三选一"，那三种是"怎么收尾"，不是"钩子类型"。
- 角色：出场角色及目的
- 金手指/规则：本章是否涉及（涉及必须遵守设定）
- ★**本章账目（写前定，写完对账——这是账，不是文笔）**：
  · 场景数：____（有转折或信息量大的章 ≥2 个场景，逐场景写再合并）
  · 对话段数：____（少于 6 段就别指望对话占比到 14%——真人基线就是 14.3%）
  · 本章必须推进的一件事：____（一句话写死；写完整章要能回答"这件事动到哪一步了"）
  · 推进哪条线：____（主线 / 情感线 / 势力线，**只挑一条**，写清这条线本章走到哪一步）
  · ★**可写场面（3–5 个，写完这一章就照它们写）**：
    · 每场一行，写死五样：**谁 / 在哪 / 手上一个具体物 / 一个障碍 / 这场结束时局面变成什么**
      例：闻折 / 站厅失物窗口 / 印歪一格的复写认领单 / 白钩不肯撤回只肯转交 / 他主动要求验手套，押上母子关系
    ★ 为什么要有这一栏（2026-11-24 实拍）：同一份细纲只写"一句话事件"，模型要拿两千字去撑，
      只能靠通用腔和解释来填；两版对照里写得好的那版，恰好是"物件密度高"的那版。
    ★ 不要写成大纲摘要（"他发现了真相"这种）——**每一场都必须落在一个物件和一次阻挡上**，
      没有物件和阻挡的场面，写出来就是废话。
    ★ 只挑一条不是偷懒：三线并进的章节，读者哪条都没记住。连续两章同一条线也不行——那是另一条断了。
- ★**红线（写完机器会逐条扫——只写机器能验的，判断类的写在别处）**：
  · 禁用词：____（正文里一个都不许出现；例：系统面板、弹窗、属性、提示音）
  · 唯一数字：____（这一章正文里允许出现的阿拉伯数字，多个用顿号隔开；例：38、0）
    ★ 只列"读者会拿去对账"的数字（温度/时间/人数/金额）。章节号、序号不算。
    ★ **细纲正文里出现的数字（时间账的 23:40、20 分钟、3 件…）必须全部列进来**——
      漏一个，按这份细纲写出的正文就会被红线判"出现未允许的数字"，而那不是模型写错，是细纲自相矛盾。
    ★ 为什么写这一栏（2026-11-21 实拍）：写完之后 lint 只查句法、checkStyle 只查节奏，
      **没有一把尺子量"细纲说的事发生了没有"**。禁用词和数字是字符串层面就能判死的那部分，
      先让机器把这一层兜住，剩下的才交给人看。
- 篇幅：跟着这一章的事走，不设配额、不按固定字数写。
  · 事多就多写，事少就短；写完这一章该发生的事就停。
  · 禁止为凑长度加描写、加解释、拉长对话；也禁止为压字数砍掉必要的转折。
  · 不写"目标字数"栏——篇幅不是账，事件才是。
- 【读者体验合同】上面各栏说明这一章写什么、怎么写；这一栏单独看读者为什么愿意读完，以及读完后得到了什么。
  章节任务能交代本章要完成的事，但不一定能让读者愿意读下去。只按任务写，容易出现框架齐全但回报偏少、主角被动、场景缺转折，或只留下新问题的章节。
  逐项填写，不要合并：
  - 读者进门时的问题：____（他为什么翻这一章？心里悬着什么）
  - 承诺的回报及级别：setup（铺垫）/ partial（给一半）/ major（给足）+ 具体是什么
    ★ 只有这三档。不许写 full——回报完全兑现也不能写 full，那是"兑现比例"，不是"计划强度"
  - 主角此刻想要的：____（这一章的即时欲望，不是全书目标）
  - 主要阻力：____（谁/什么在挡他）
  - 关键转折：____（这一章在哪一句翻的）
  - 情绪位移：进门 __ → 出门 __（必须不同，至少移动半步）
  - 信息交付：____（读者读完比读之前多知道了什么）
  - 净变化：____（章末相对章初，什么变了。★空 = 这章白写）
  - 承接的旧钩子：____（上一章留下的问题，这一章必须碰；最多列 4 条）
  - 章末新钩子：____（留给下一章的问题）
  - ★本章靠哪种信息差驱动（四选一，一种都没有 = 这章没理由被读）：
    · 读者知道·角色不知道 → 戏剧张力（★信息必须带威胁性，单纯的秘密不造张力）
    · 角色知道·读者不知道 → 悬念钩（★你自己必须清楚答案，否则读者觉得被骗）
    · 读者和角色都不知道 → 同步震惊（★必须提前埋线索，否则叫硬编不叫反转）
    · 多角色信息博弈 → 上帝视角看棋局（★每个角色分配独特信息，交汇才有化学反应）

★ 七个硬约束（违反就是废纲）：
1. 功能栏必须写清主线/副线——连续三章同一线就是单线情节，要穿插。
2. ★节奏位置不许连着三章都是同一格。连着三章"小高潮"=节奏平了；连着三章"日常推进"=水。
3. ★开篇功能五选一，且不许与前两章同一种**功能**（不是不许同一种句式）。
   全书 150 章都用"暴力破冰"=读者麻木；都用"温情破题"=书没了燃点。
4. ★断章钩子**必须挑六类里具体的那一个**，标强度，且不许与前两章同一类。
   ★ 而且上一章的钩子必须在本章前 1/3 处被碰到。连续 3 章只设不收 = 读者失去信任。
5. 知识状态必须分"人物"和"读者"两栏。只写人物，会写出"读者听不懂"或"读者早就知道"。
6. 【人物此刻】必须写成**这个人的口气**，不许写通用情绪。
   ❌ 「他感到疑惑」        ← 通用，谁都可以
   ❌ 「他有些不安」        ← 通用
   ✅ 「他不踏实——这东西不该出现在他店里」
   ✅ 「他有点堵：那老头撂下句话就走，一年后才找上门」
   why：写章时叙述要贴着他的判断走（不写"纸是硬的"，写"这纸硬得不像话"）。
        细纲里没有这个"口气"，写章时就只能写客观描述——那就是最像 AI 的那一层。
6. ★节拍第一条那个**具体细节**，不许跟前两章撞。
   ★ 为什么（2026-10-20 实测）：同一张细纲连写三遍，写手会**极其忠实**地原样重复第一个具体细节——
     细纲写"玻璃柜台上留着指印"，三次生成的开头全是"玻璃柜台上的指印"。
     换掉的只是数量（七八个/五六个/四五个）。
   → 想让它不一样，**必须在施工图这一层换细节**，写章时改不了。
   ❌ 三章都从"柜台上的指印"起
   ✅ 这章从"指印"起，下章从"门口铃铛响"起，再下章从"纸柜第二格空了"起
7. ★★【读者体验合同】不许写成"这章讲什么"。它回答的是"读者为什么愿意读完"。
   三条判死线：
   · 净变化为空 = 这章白写
   · 承接的旧钩子为空 = 只设不收（连续多章只加新问题不给旧问题回报，读者会失去信任）
   · 情绪位移起点 = 终点 = 原地踏步
   还要注意：读者进门时的问题必须是**读者真会问的**，不是"主角能否成功"这种万金油。

要求：承接前文摘要；每章至少一个情绪波动点（升级/打脸/反转/紧张）；与大纲分卷节奏吻合。
★长度控制（：max_tokens 是强制截断不促使简洁——要在提示里限定）：细纲正文控制在 500-700 字，每个字段 1-2 行、短句要点式，不写长句不重复。`
  const text = await deepseek({ system: SYSTEM, prompt, temperature: 0.7, maxTokens: 3000, purpose: 'outline' })
  return applyChapterPlan(n, text.trim())
}

/** 写入第 N 章细纲（幂等：已有该章则替换——保留标题行 ✅ 标记）。LLM 路径与会话直写路径共用 */
function applyChapterPlan(n: number, section: string): string {
  const existing = readPlan()
  const wasDone = isPlanDone(n) // 已写过的章保留 ✅
  const sectionWithMark = wasDone ? section.replace(/^##\s*第\d+章/, (m) => m + ' ✅') : section
  // 小节定位走 core 的 parsePlanChapters（唯一口径）：同一章的不同写法
  //   （无空格 `##第5章`、补零 `## 第05章`、`## 5《验单》`、`**61《…》**`）都能认出来，
  //   不会再出现"旧小节没匹配上 → 追加一节，getChapterPlan 只取前一段"的重复块。
  const hit = parsePlanChapters(existing).get(Number(n))
  const updated: string = hit
    ? (() => {
        const lines = existing.split('\n')
        lines.splice(hit.startLine, hit.endLine - hit.startLine, sectionWithMark)
        return lines.join('\n')
      })()
    : existing.trimEnd() + (existing.trim() ? '\n\n' : '') + sectionWithMark + '\n'
  writePlan(updated)
  return section
}

export default tool({
  description: '细纲系统：init 全书大纲 / chapter N 第N章细纲 / volume 分卷。写章前先规划（无细纲写章会报错）。',
  args: {
    action: tool.schema.enum(['init', 'chapter', 'volume', 'list']).describe('init=生成全书大纲（1次LLM，作家确认后写）；chapter N=生成第N章细纲（1次LLM，直接写入细纲.md）；volume=纯文件查看分卷；list=查看细纲进度'),
    chapterNumber: tool.schema.number().optional().describe('action=chapter 时：章号'),
    content: tool.schema.string().optional().describe('内容直写（纯文件写入，0 LLM）：volume=分卷内容（不传则查看）；init=全书大纲全文；chapter=该章细纲全文——传了直接落盘不调 LLM'),
  },
  async execute(args: { action: string; chapterNumber?: number; content?: string }) {
    const action = String(args.action || '')
    if (action === 'init') {
      // 接管模式：传 content=会话模型已写好的大纲直接落盘（0 LLM）
      if (args.content && args.content.trim()) {
        writeOutline(args.content.trim())
        return JSON.stringify({ 结果: '大纲.md 已写入（content 直写，0 LLM）', 说明: '展示给作家确认；可手改；确认后即可开始逐章细纲（novel_plan chapter N）' }, null, 2)
      }
      const outline = await genOutline()
      return JSON.stringify({ 结果: '大纲.md 已生成（1次LLM）', 说明: '展示给作家确认；可手改；确认后即可开始逐章细纲（novel_plan chapter N）', 大纲: outline.slice(0, 500) + (outline.length > 500 ? '…' : '') }, null, 2)
    }
    if (action === 'chapter') {
      const n = Number(args.chapterNumber)
      if (!Number.isInteger(n) || n < 1) throw new Error('需要 chapterNumber（正整数）')
      if (isPlanDone(n)) return JSON.stringify({ 结果: `第${n}章细纲已存在`, 细纲: getChapterPlan(n) }, null, 2)
      // 接管模式：传 content=会话模型已写好的细纲直接落盘（0 LLM）
      const direct = (args.content || '').trim()
      const section = direct ? applyChapterPlan(n, direct) : await genChapterPlan(n)

      /* 细纲节奏体检—— 查「连续独处节拍」。
       *
       * 实测：纯独处场景动作密度 0.55 / 对话 0%；加个能说话的人 0.24 / 21%。
       * 另一次：电梯（有沉默乘客）0.06 vs 殡仪馆一个人值夜班 0.47（8 倍）
       * → 连续三拍没人说话，写手只能用动作填，就是"一步一步"。
       * advisory 非阻断，但必须让助手看见。
       */
      let beatCheck: { pass: boolean; problems: string[]; [k: string]: unknown } = { pass: true, problems: [] }
      try {
        const whole = getChapterPlan(n) || section
        beatCheck = checkBeats(whole) as typeof beatCheck
      } catch (e) {
        console.error('[novel_plan] 细纲体检失败(不阻塞):', e instanceof Error ? e.message : String(e))
      }

      let numberCheck: { checked: boolean; allowed: string[]; extra: string[] } = { checked: false, allowed: [], extra: [] }
      try {
        numberCheck = planNumberAudit(getChapterPlan(n) || section)
      } catch (e) {
        console.error('[novel_plan] 数字自检失败(不阻塞):', e instanceof Error ? e.message : String(e))
      }

      return JSON.stringify({
        结果: `第${n}章细纲已生成并写入 细纲.md${direct ? '（content 直写，0 LLM）' : '（1次LLM）'}`,
        细纲体检: beatCheck.pass
          ? '✓ 节奏正常（没有连续独处节拍）'
          : {
              结论: '连续独处节拍太多 —— 写出来会是流水账',
              节拍数: beatCheck.beats,
              独处占比: beatCheck.soloPct + '%',
              最长连续独处: beatCheck.maxConsecutiveSolo + ' 拍',
              具体问题: beatCheck.problems,
              怎么改:
                '给独处的节拍加一个能说话的对象（门口的人/电话/回忆里的对话），或把两拍合成一拍。'
                + '实测：加个能说话的人，动作密度从 0.55 降到 0.24。改完用 content 重交。',
            },
        数字口径: !numberCheck.checked
          ? '细纲没写「唯一数字」——写章时的数字红线没有分母可查'
          : numberCheck.extra.length
            ? {
                结论: '细纲自相矛盾：正文里这些数字没进「唯一数字」允许清单',
                漏列: numberCheck.extra,
                允许清单: numberCheck.allowed,
                后果: '按这份细纲写出的正文，会被写章红线判成「出现了细纲没允许的数字」——这是细纲的问题，不是模型写错。',
                怎么改: '把漏列的数字补进「唯一数字：…」（顿号隔开），或把正文里对应表述改成允许的数字。改完用 content 重交。',
              }
            : '✓ 细纲正文里的数字都已在「唯一数字」里列明',
        细纲: section,
      }, null, 2)
    }
    if (action === 'volume') {
      // 接管模式：传 content=会话模型已写好的卷纲直接落盘（0 LLM）
      if (args.content && args.content.trim()) {
        const full = writeVolumePlan(args.content.trim())
        const v = volumeOf(1)
        return JSON.stringify({
          结果: '卷纲.md 已写入（content 直写，0 LLM）',
          文件: full,
          第一卷: v ? v.head : '（没解析出卷名与章号区间——检查是不是写成 `## 第一卷（第1-30章）`）',
          说明: '卷纲只管卷级：卷名与章号区间、主角这一卷要付出什么、挡路的是什么、卷末处境必须变成什么样、三到五个节奏点落在第几章、与上一卷的区别。不写「第N章发生什么」——章级交给 chapter 细纲的场面表。',
        }, null, 2)
      }
      const volumeTxt = readVolumePlan()
      if (volumeTxt.trim()) {
        const chapter = Number(args.chapterNumber)
        const v = Number.isInteger(chapter) && chapter > 0 ? volumeOf(chapter) : volumeOf(1)
        return JSON.stringify({
          结果: '卷纲',
          已解析: v ? { 卷: v.head, 章区间: `第${v.from}-${v.to}章`, 节奏点: v.beats } : '没解析出卷名与章号区间',
          全文: volumeTxt.slice(0, 1500),
        }, null, 2)
      }
      // 退回大纲里的分卷结构（还没单独写卷纲时）
      const outline = readOutline()
      if (!outline.trim()) return JSON.stringify({ 结果: '大纲.md 和 卷纲.md 都是空的——先 novel_plan init 生成全书大纲', 提示: '或手工写入 小说资料/大纲.md' }, null, 2)
      const m = outline.match(/##\s*分卷结构[\s\S]*?(?=\n##\s|$)/)
      return JSON.stringify({
        结果: '还没有独立的卷纲.md，先看大纲里的分卷结构',
        分卷: (m ? m[0] : outline).slice(0, 1500),
        下一步: '用 novel_plan action=volume content=… 写一份卷纲：每卷记卷名与章号区间、卷目标、卷内节奏点',
      }, null, 2)
    }
    if (action === 'list') {
      const plan = readPlan()
      if (!plan.trim()) return JSON.stringify({ 结果: '细纲.md 为空', 提示: '用 novel_plan chapter N 逐章生成，或手工写入' }, null, 2)
      // 修「同类型」问题：这里原来只认 `## 第N章` 一种写法。
      //
      //   跟 getChapterPlan 早上的 bug 一模一样——我们的细纲实际有三种写法：
      //     ① `## 第1章《夜班》`
      //     ② `### 第4章《验单》`
      //     ③ `**61《松山》✅已生成落盘**`
      //   只认①的话，`list` 会报「共 3 章」（实际 68 章），下一章会算成 4（实际 97）。
      //
      //   改成调 novel-core 的 parsePlanChapters()（三种格式都认），
      //   跟 getChapterPlan / markPlanDone 走同一口径。
      const parsed = parsePlanChapters(plan)
      const written = [...parsed.keys()].sort((a, b) => a - b)
      const total = written.length
      let done = 0
      for (const n of written) {
        const blk = parsed.get(n)
        if (blk && /✅|✓/.test(blk.text)) done++
      }
      const next = written.length === 0 ? 1 : Math.max(...written) + 1
      const latest = written.length ? Math.max(...written) : 0
      return JSON.stringify({
        结果: `细纲进度：共 ${total} 章，已完成 ${done} 章`,
        已认出的章号范围: written.length ? `${written[0]}-${written[written.length - 1]}` : '（无）',
        下一章: next,
        最新细纲: latest ? getChapterPlan(latest).slice(0, 600) : '（细纲里还没有任何章节标题）',
      }, null, 2)
    }
    throw new Error('action 必须是 init / chapter / volume / list')
  },
})
