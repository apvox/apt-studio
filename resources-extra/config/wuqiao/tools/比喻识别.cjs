#!/usr/bin/env node
/**
 * 精确的比喻识别（中文）
 *
 * 为什么需要单独一个：`novel-metrics.js` 的 explicitSimilePerK 数的是「像/似/仿佛」这些**字**，
 * 而中文里大量「像」不是比喻标记——
 *   遗像 / 图像 / 画面 / 摄像头 / 像素 / 录像 / 肖像 / 雕像 / 偶像 / 镜像
 *   像…这样（举例）/ 好像（不确定）/ 如同…说的（按照）/ 小菜一碟（习语）
 *
 * 实测：拿它扫一本 160 章的样书，8 处「命中」里有 5 处是「遗像」「摄像头」「像素」。
 * 所以"按标记词禁比喻"会让「遗像」都写不出来。
 *
 * 本文件的做法：
 *   ① 先把「像」作为词内字的位置全部剔除（前后各看一个字）
 *   ② 再剔除举例/不确定/按照/习语
 *   ③ 剩下的才是候选比喻
 *   ④ 对候选，判喻体是否"具体"（能否被感官/身体经验感知）
 */

'use strict'

// ── ① 「像」作为词内字的词（前后各一个字就够判断）──
const XIANG_AS_MORPHEME = [
  '遗像', '图像', '画面', '视频', '录像', '摄像', '像素', '影像',
  '肖像', '雕像', '偶像', '镜像', '照像', '人像', '影像', '头像',
  '图像', '相像', '好像', '像是', '像样', '像话', '不像话',
  '一样', '同样', '异样', '多样', '两样', '别样', '各式各样',
]

// ── ② 非比喻用法 ──
const NON_SIMILE_PATTERNS = [
  { re: /像[^，。！？]{0,12}(这样|那样|这种|那种|之类)/, kind: '举例' },
  { re: /不(像|如|似)/, kind: '否定比较' },
  { re: /(好像|似乎是|仿佛)(?![^，。！？]{0,10}(一样|一般|似的))/, kind: '不确定' },
  { re: /(如同|犹如)[^，。！？]{0,6}(说|讲|前述|上文)/, kind: '按照' },
  { re: /(小菜一碟|易如反掌|如鱼得水|如火如荼|如坐针毡|一如既往|如出一辙)/, kind: '习语' },
  { re: /像(我|你|他|她|它|我们|你们|他们|她们)[^，。！？]{0,4}(一样|这样|那样)/, kind: '人事比较' },
]

// ── ③ 具体喻体（能否被感官/身体经验感知）──
const CONCRETE_VEHICLE = [
  // 器物/工具
  '拖把', '扫帚', '刀', '枪', '绳子', '纸', '布', '铁', '木头', '石头', '玻璃', '碗', '杯', '锅', '盆',
  '门', '窗', '墙', '路', '街', '桥', '车', '船', '灯', '盒', '箱', '包', '册', '镜子', '面具',
  // 自然物
  '水', '火', '冰', '雪', '雨', '风', '雾', '泥', '灰', '烟', '石头', '河', '海', '山', '树', '草', '花',
  // 动物
  '狗', '猫', '鼠', '鸟', '鱼', '虫', '蛇', '兽', '马', '牛',
  // 身体
  '手', '脚', '脸', '眼', '头', '背', '胸', '骨', '皮', '血', '肉', '牙', '舌', '喉', '尾巴',
  // 具体动作
  '吃', '喝', '吞', '咬', '抓', '掐', '扯', '拽', '拖', '碾', '砸', '敲', '磨', '钉', '缝', '缠', '裹',
  '淋', '泡', '擦', '蹭', '捞', '拧', '撕', '剪',
  // 感官
  '冷', '烫', '疼', '痒', '麻', '酸', '软', '硬', '糙', '滑', '沉', '重',
  // 具体物象（爆款里出现过的）
  '皮球', '气球', '吊灯', '颜料', '墨汁', '春笋', '洪水', '开闸',
]

/**
 * 找出一个句子里所有「真正的」比喻标记位置
 * @returns {Array<{index:number, marker:string}>}
 */
function findSimileMarkers(sentence) {
  const out = []
  const MARK_RE = /(像|似的|仿佛|如同|宛如|犹如|好似)/g
  let m
  while ((m = MARK_RE.exec(sentence)) !== null) {
    const idx = m.index
    const marker = m[0]

    // ① 词内字剔除：前后各看 1-2 个字
    const prev2 = sentence.slice(Math.max(0, idx - 2), idx)
    const prev1 = sentence.slice(Math.max(0, idx - 1), idx)
    const next1 = sentence.slice(idx + marker.length, idx + marker.length + 1)

    let isMorpheme = false
    for (const w of XIANG_AS_MORPHEME) {
      // 「遗像」：像 前面是「遗」
      if (w.endsWith(marker) && prev1 && w.includes(prev1 + marker)) { isMorpheme = true; break }
      // 「像样」「像话」：像 后面是「样/话」
      if (w.startsWith(marker) && next1 && w.includes(marker + next1)) { isMorpheme = true; break }
      // 「一样」「同样」：marker 不是"像"时不用这层；对"像"看 前2字构成
      if (prev2 && (prev2 + marker) === w) { isMorpheme = true; break }
    }
    if (isMorpheme) continue

    // ② 非比喻用法剔除（看整句一次就够，但这里逐标记判更准：看标记附近）
    let isNon = false
    for (const { re } of NON_SIMILE_PATTERNS) {
      if (re.test(sentence)) { isNon = true; break }
    }
    if (isNon) continue

    out.push({ index: idx, marker })
  }
  return out
}

/**
 * 判一个候选比喻的喻体是否具体
 * @param {string} sentence
 * @param {number} markerIndex
 */
function vehicleIsConcrete(sentence, markerIndex) {
  const vehicle = sentence.slice(markerIndex + 1, markerIndex + 1 + 20)
  return CONCRETE_VEHICLE.some((w) => vehicle.includes(w))
}

const classify = (sentence) => {
  const markers = findSimileMarkers(sentence)
  if (!markers.length) return { hasSimile: false, reason: '无比喻标记' }

  const concrete = markers.filter((mk) => vehicleIsConcrete(sentence, mk.index))
  if (concrete.length) return { hasSimile: true, verdict: 'concrete', markers: concrete.length }
  return { hasSimile: true, verdict: 'abstract', markers: markers.length }
}

module.exports = { findSimileMarkers, vehicleIsConcrete, classify, CONCRETE_VEHICLE, XIANG_AS_MORPHEME }

// ── CLI：统计一个目录的真比喻密度 ──
if (require.main === module) {
  const fs = require('fs')
  const path = require('path')
  const dirs = process.argv.slice(2)
  if (!dirs.length) {
    console.error('用法: node 比喻识别.cjs <目录> [更多目录...]')
    process.exit(2)
  }

  const walk = (d, out) => {
    let st; try { st = fs.statSync(d) } catch { return }
    if (st.isDirectory()) for (const e of fs.readdirSync(d)) walk(path.join(d, e), out)
    else if (d.endsWith('.md')) out.push(d)
  }

  const splitSent = (t) => t.split(/(?<=[。！？…])/).map((s) => s.trim()).filter(Boolean)

  for (const dir of dirs) {
    const files = []; walk(dir, files)
    let han = 0, nConcrete = 0, nAbstract = 0
    const absExamples = []
    for (const f of files) {
      const t = fs.readFileSync(f, 'utf-8')
      han += (t.match(/[\u4e00-\u9fa5]/g) || []).length
      for (const s of splitSent(t)) {
        const r = classify(s)
        if (!r.hasSimile) continue
        if (r.verdict === 'concrete') nConcrete += r.markers
        else { nAbstract += r.markers; if (absExamples.length < 5) absExamples.push(s) }
      }
    }
    const total = nConcrete + nAbstract
    console.log('')
    console.log('  ' + path.basename(dir))
    console.log('    汉字: ' + han.toLocaleString())
    console.log('    真比喻（具体喻体）: ' + nConcrete + '（' + (nConcrete / han * 1000).toFixed(2) + '/千字）')
    console.log('    待删（抽象喻体）:    ' + nAbstract + '（' + (nAbstract / han * 1000).toFixed(2) + '/千字）')
    if (absExamples.length) {
      console.log('    抽象喻体样例:')
      for (const s of absExamples) console.log('      ' + s.slice(0, 90))
    }
  }
}
