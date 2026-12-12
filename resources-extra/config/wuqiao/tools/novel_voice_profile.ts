/**
 * novel_voice_profile — 角色语气档案 + 声音方差体检
 *
 * 为什么有这个东西（两件独立的事凑在一起）：
 *   ① 素材库模板里「角色语气档案」那张表是空的，只有「角色A/角色B」示例行。
 *      作家不手工填，它就永远是模板——写章时没有任何按角色区分腔调的东西可注入。
 *   ② 语体计量研究（doi 10.1093/llc/fqag064, Oxford《Digital Scholarship in the Humanities》2026）指出：
 *      AI 文本的显著特征是**风格均一**，人类写作的标记是**变异性**。
 *      我在 5 位真人声音卡上实测也印证了：唯一有判别力的指标（口语颗粒密度）
 *      恰恰是"方差型"指标，均值型指标全部没通过作者方差检验。
 *
 * 所以这里做两件事：
 *   profile  从已写章节反推每个角色的腔调统计（作家确认后落盘，写章时自动注入）
 *   variance 书级离散度体检——抖得太少就是 AI 味，抖得太多是某章写飞了
 *
 * 诚实性纪律：对白大多不带说话人标签，归属靠推断——所以一律报覆盖率/可信度，
 * 覆盖率低于 25% 时明确要求人工校对，不允许把低可信度的档案直接注入写章。
 */
import { tool } from '../plugin'
// 不再 import VOICE_VARIANCE：判读改为直接读 bookVoiceVariance() 返回的 判定，
//   连"拿阈值比数字"这一步都不做了 —— 数字只留在 novel-core.js 一处，这里一个都不留。
//   （常量已导出，将来若要展示阈值再按需 import。）
import { buildVoiceProfiles, formatVoiceProfiles, bookVoiceVariance, novelInfoDir } from './novel-core.js'
import fs from 'node:fs'
import path from 'node:path'

const PROFILE_FILE = '小说资料/角色语气档案.md'

function profileFilePath(): string {
  return path.join(novelInfoDir(), '角色语气档案.md')
}

export default tool({
  description: '角色语气档案与声音方差体检。action=build 从已写章节反推每个角色的腔调统计；action=apply 确认落盘（写章时自动注入）；action=variance 书级离散度体检（AI 味判别）；action=list 看当前档案。',
  args: {
    action: tool.schema.enum(['build', 'apply', 'variance', 'list']).describe('build=反推统计（不落盘）；apply=确认写入 小说资料/角色语气档案.md；variance=书级方差体检；list=查看已落盘的档案'),
  },
  // 必须 async：wuqiao 侧对 execute 的返回值直接 `.then()`。
  //   同步函数返回字符串会报 `xxx.then is not a function`，工具运行时直接 error。
  //   （novel_foreshadow 一直是这么写的，端到端跑才炸出来——别再抄这个错。）
  async execute(args: { action: string }) {
    const action = String(args.action || '')

    if (action === 'variance') {
      const v = bookVoiceVariance()
      if (!v.可用) return JSON.stringify({ 结果: `方差体检跳过：${v.原因}` }, null, 2)
      // 判读按引擎的 判定 分支：不在这里写死阈值
      //   ——而引擎内部用的是 1.0（见 novel-core.js 的 VOICE_VARIANCE.DRIFT_MIN）。
      //   同一本书的同一个数，两处阈值不同 = 迟早给出互相矛盾的结论，而且改一处忘一处。
      //   三个阈值已提成 novel-core.js 的具名常量（VOICE_VARIANCE）并导出；
      //   这里不再自带任何数字，只把引擎算好的 判定/结论 翻译成人话。
      const 判读 = v.判定 === 'warn'
        ? '全书的说话腔调太整齐了。真人写长篇，每章语感本来就会抖。建议挑几章把口语颗粒补回去，而不是全书统一改一遍。'
        : v.判定 === 'watch'
          ? '有几章明显跑偏（口语密度远超/远低于其余章），通常是那几章写飞了，回看一下离群章。'
          : '各章语感有起伏，保持现在的写法。'
      return JSON.stringify({
        结果: v.结论,
        章节数: v.章节数,
        平均密度: `${v.平均密度} 处/千字`,
        标准差: v.标准差,
        变异系数: v.变异系数,
        判定: v.判定,
        离群章: v.离群章,
        判读,
      }, null, 2)
    }

    if (action === 'list') {
      const p = profileFilePath()
      if (!fs.existsSync(p)) return JSON.stringify({ 结果: '还没有落盘的档案', 提示: '先跑 action=build 反推统计，确认后再 action=apply' }, null, 2)
      return JSON.stringify({ 结果: '已落盘的档案', 内容: fs.readFileSync(p, 'utf-8').slice(0, 3000) }, null, 2)
    }

    const r = buildVoiceProfiles()

    if (action === 'build') {
      if (!r.可用) {
        return JSON.stringify({
          结果: `反推不了：${r.原因 || '样本不足'}`,
          数据不足的角色: r.数据不足的角色,
          提示: '每个角色至少要有 8 句可归属的台词才会建档。',
        }, null, 2)
      }
      return JSON.stringify({
        结果: '已从已写章节反推出腔调统计（尚未落盘）',
        覆盖率: `${(r.覆盖率 * 100).toFixed(0)}%（${r.成功归属}/${r.全书对白总数} 句对白能归属到角色）`,
        可信度: r.可信度,
        档案: r.档案,
        数据不足的角色: r.数据不足的角色,
        下一步: '确认无误后调用 action=apply 落盘；写章时会自动注入这份档案。低可信度的话建议先手工校对一遍。',
      }, null, 2)
    }

    if (action === 'apply') {
      if (!r.可用) return JSON.stringify({ 结果: `落盘失败：${r.原因 || '样本不足'}` }, null, 2)
      const body = [
        '# 角色语气档案',
        '',
        `> 由 novel_voice_profile 从已写章节统计生成（${new Date().toISOString().slice(0, 10)}）。`,
        `> 覆盖率 ${(r.覆盖率 * 100).toFixed(0)}%，可信度${r.可信度}。写章时自动注入。`,
        `> 手工微调：直接改下面的数字即可，下次 apply 会覆盖——要保留手工修改就别再 apply。`,
        '',
        formatVoiceProfiles(r, 100000),
        '',
      ].join('\n')
      fs.mkdirSync(path.dirname(profileFilePath()), { recursive: true })
      fs.writeFileSync(profileFilePath(), body, 'utf-8')
      return JSON.stringify({
        结果: '已落盘',
        路径: PROFILE_FILE,
        覆盖角色数: r.档案.length,
        覆盖率: `${(r.覆盖率 * 100).toFixed(0)}%`,
        可信度: r.可信度,
      }, null, 2)
    }

    throw new Error('action 必须是 build / apply / variance / list')
  },
})