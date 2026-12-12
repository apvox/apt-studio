/**
 * 起名池：书名与人名。
 *
 * 为什么放在 shared：
 *   主进程的 `wuqiao:suggest-names` 要读书库已有名字做去重，渲染进程只管显示，
 *   两边不该各写一份词库——那样改一处忘一处，出来的名字会打架。
 *
 * 什么算"好名字"（这个项目的判据，不是通用审美）：
 *   - 书名：两个词组拼起来能立刻在脑子里出现一个画面，且不解释设定。
 *     「末班车，今日闭馆」比「无限恐怖世界」好，因为后者是分类不是名字。
 *   - 人名：姓 + 一到两个字的名，声调有落差（阴平配去声最不拗口），
 *     不用"轩/辰/昊/曦"这类被用烂的字（它们在平台热名黑名单里）。
 *
 * 去重分三层：本书人物库 → 书库所有书的目录名 → 平台热名黑名单。
 * 前两层由调用方传进来（只有主进程知道书库在哪），这一层只做挑选与自我去重。
 */

/** 书名词：前半截是"场景"，后半截是"规则/告示"，拼起来像一条能看见的告示 */
const BOOK_HEAD = [
  '末班车', '零点', '认领单', '闭馆日', '第七天', '门牌号', '值班表', '候车厅',
  '借阅卡', '保修单', '编号', '通行证', '病历本', '留言条', '收据', '寄存柜',
]
const BOOK_TAIL = [
  '今日闭馆', '禁止代领', '一次作废', '请勿回头', '已过期', '只认本人',
  '不找零', '照价赔偿', '缺页不补', '限时领取', '不得转借', '自动续期',
]

/** 姓：避开大姓扎堆，挑了常见但不出戏的 */
const SURNAMES = [
  '闻', '祝', '池', '岑', '裘', '霍', '滕', '苗', '樊', '闵',
  '祁', '阮', '洪', '邵', '骆', '顾', '钟', '许', '巩', '艾',
]
/** 名的字：都是具体的、有实感的字，不用抽象美字 */
const GIVEN_A = [
  '折', '棠', '盏', '迟', '砚', '屿', '栖', '檀', '岫', '禾',
  '舟', '歧', '潞', '枢', '帜', '穗', '珂', '琅', '殷', '绥',
]
const GIVEN_B = ['', '', '', '生', '年', '川', '野', '平', '和', '青']

/** 平台热名黑名单（写死的部分；用户可在 ~/.wuqiao/name-blacklist.txt 追加） */
export const HOT_NAME_WORDS = [
  '陈默', '林晚', '顾清寒', '苏晚', '陆沉', '叶辰', '萧炎', '林凡',
  '沈清', '楚天', '秦风', '叶尘', '白洛', '慕寒', '江辰', '苏辰',
  '轩', '辰', '昊', '曦', '梦', '瑶', '倾城', '无双', '至尊', '龙王',
]

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

function collides(s: string, taken: Set<string>, hot: string[]): boolean {
  if (taken.has(s)) return true
  return hot.some((w) => w && s.includes(w))
}

/** 起 `n` 个不重名的书名 */
export function suggestBookNames(existing: string[], n = 3, hot: string[] = HOT_NAME_WORDS): string[] {
  const taken = new Set(existing.map((s) => s.trim()))
  const out: string[] = []
  const usedHead = new Set<string>()   // 同一批里不重复前半截——三个都叫"门牌号"等于只给了一个
  for (let i = 0; i < n * 40 && out.length < n; i++) {
    const head = pick(BOOK_HEAD)
    if (usedHead.has(head) && usedHead.size < BOOK_HEAD.length) continue
    const tail = pick(BOOK_TAIL)
    // 两种形态：顿号连读（末班车，今日闭馆）与直接接（认领单·禁止代领）
    const sep = Math.random() < 0.5 ? '，' : '·'
    const name = `${head}${sep}${tail}`
    if (collides(name, taken, hot)) continue
    taken.add(name)
    usedHead.add(head)
    out.push(name)
  }
  return out
}

/** 起 `n` 个不重名的人名 */
export function suggestPersonNames(existing: string[] = [], n = 5, hot: string[] = HOT_NAME_WORDS): string[] {
  const taken = new Set(existing.map((s) => s.trim()))
  const out: string[] = []
  for (let i = 0; i < n * 40 && out.length < n; i++) {
    const name = `${pick(SURNAMES)}${pick(GIVEN_A)}${pick(GIVEN_B)}`
    if (collides(name, taken, hot)) continue
    taken.add(name)
    out.push(name)
  }
  return out
}
