/* 书库控制器：内置书架（列表 / 导入 / 删除 / 打开位置）与章节文件删除。
 *
 * 为什么从 project-controller 拆出来：
 *   project-controller 854 行里混了三件事——项目 CRUD、书库管理、文件监听。
 *   书库这一块（:wuqiao:get-books-dir / books:list / books:import / books:delete /
 *   project:reveal / file:delete）职责独立，只依赖「书库根目录」和「当前项目」两样东西，
 *   拆出来之后 project-controller 只留项目本身，改哪边不用再通读 800 行。
 *
 * 依赖为什么是参数而不是 import：
 *   stopProjectWatch 是 project-controller 闭包里的常量（它持有 projectWatchers Map），
 *   loadRecentProjects 与 RECENT_PROJECTS_PATH 也在那边。为了不把 projectWatchers
 *   提升成模块级可变状态（那会让两个控制器隐式耦合），这里用 deps 显式传进来。
 *   —— 显式传参的代价是调用方多写两行，收益是依赖关系一眼看得见。
 */
import { ipcMain, shell } from 'electron'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonFile, RECENT_PROJECTS_PATH, isInsideDir, getBooksRoot } from '../utils/config-utils'
import { mapLimit } from '../utils/async-pool'
import { statAndCountChapters, forgetChapterWords } from '../utils/chapter-words'
import { writeFileAtomic } from '../utils/atomic-write'
import { listChapterPicks } from '../utils/chapter-paths'
import { computeTodayWords } from '../utils/daily-words'
import { importBookDir, importStagingDir, sweepStaleImportStaging } from '../utils/book-import'
import { moveDirToTrash } from '../utils/book-trash'
import { closeConnection } from '../services/kb-store'
import { closeProjectDatabase, getCurrentProjectPath } from '../database'
import { suggestBookNames, suggestPersonNames, HOT_NAME_WORDS } from '../../src/shared/name-pool'

interface RecentProject {
  name: string
  path: string
  updatedAt: string
}

export interface BooksControllerDeps {
  /** 停止某个目录的 fs.watch（Windows 上句柄占用会让 rmSync 失败） */
  stopProjectWatch: (projectPath: string) => void
  /** 关掉全部在监听的目录（删别的书时，其它书残留的 watcher 句柄也可能占住目录）；可再按路径兜一次 KB 定时器 */
  stopAllProjectWatch: (projectPath?: string) => void
  /** 读 recent-projects.json（已做正斜杠规范化与去重） */
  loadRecentProjects: () => RecentProject[]
}

/** 自定义封面在书目录里的位置（相对书根） */
const COVER_REL = path.join('.wuqiao', 'cover.jpg')

/** 本次运行正在导入的暂存目录名；sweep 崩溃残留时跳过它们，避免把进行中的导入清掉 */
const activeStaging = new Set<string>()

/**
 * 规划总章数：`小说资料/卷纲.md` 里所有「第a-b章」区间的最大 b。
 *
 * 只认 `（第1-30章）` 会让 `第1章-第30章`、`（第1～30章）`、`（1-30）` 这类写法
 * 没有进度条。所以按行扫，凡含「章」的行里出现的 a-b 都算，破折号收全
 * （- – — ~ ～ － 至 到），第二段有没有「章」都行。
 * 同一行里若有多个区间（如「第1-10章 / 第11-20章」），取最大。
 */
async function readPlannedChapters(bookPath: string): Promise<number | null> {
  try {
    const text = await fs.promises.readFile(path.join(bookPath, '小说资料', '卷纲.md'), 'utf8')
    let max = 0
    const RANGE = /(\d{1,4})\s*(?:章)?\s*[-–—~～－至到]\s*(?:第\s*)?(\d{1,4})\s*章?/g
    for (const line of text.split(/\r?\n/)) {
      if (!line.includes('章')) continue
      for (const m of line.matchAll(RANGE)) {
        const n = Number(m[2])
        if (Number.isFinite(n) && n > max) max = n
      }
    }
    return max > 0 ? max : null
  } catch {
    return null
  }
}

/** 目录里有没有"书"的特征：资料目录 / 正文目录 / 第N章.md（老书只有后者） */
function looksLikeBookDir(full: string): boolean {
  if (fs.existsSync(path.join(full, '小说资料')) || fs.existsSync(path.join(full, '章节内容'))) return true
  try {
    return fs.readdirSync(full).some(n => /^第.+章.*\.md$/i.test(n))
  } catch {
    return false
  }
}

export function registerBooksController(deps: BooksControllerDeps): void {
  const { stopAllProjectWatch, loadRecentProjects } = deps

  ipcMain.handle('wuqiao:get-books-dir', async () => {
    const dir = getBooksRoot()
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch { /* 忽略 */ }
    return dir.replace(/\\/g, '/')
  })

  /* 起名：读三样东西再挑——书库已有目录名、本书系列都没有（新建时）、
   * 以及用户自己追加的热名黑名单（~/.wuqiao/name-blacklist.txt，一行一个）。
   * 不落盘、不花钱、不调模型——它只是"从两百个组合里挑三个没人用过的"。 */
  ipcMain.handle('wuqiao:suggest-names', async (_e, kind: 'book' | 'person' = 'book') => {
    const dir = getBooksRoot()
    let existing: string[] = []
    try {
      existing = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
    } catch { /* 书库还没建 */ }
    const hot = [...HOT_NAME_WORDS]
    try {
      const extra = fs.readFileSync(path.join(os.homedir(), '.wuqiao', 'name-blacklist.txt'), 'utf8')
      hot.push(...extra.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')))
    } catch { /* 没这份文件是常态 */ }
    return kind === 'book' ? suggestBookNames(existing, 3, hot) : suggestPersonNames([], 5, hot)
  })
  // V61: 书库列表（内置书架——列出所有书——打开书库用）
  ipcMain.handle('books:list', async () => {
    const dir = getBooksRoot()
    try {
      fs.mkdirSync(dir, { recursive: true })
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      return entries
        .filter(e => e.isDirectory() && !e.name.startsWith('.'))
        /* 只上架"像一本书"的目录：建书半途失败留下的空壳（只有 .wuqiao）不该
         * 出现在书架里——用户点开会发现里面什么都没有，比报错更困惑。 */
        .filter(e => looksLikeBookDir(path.join(dir, e.name)))
        .map(e => {
          const full = path.join(dir, e.name)
          return {
            name: e.name,
            path: full.replace(/\\/g, '/'),
            /* 有没有自己设的封面：有就让前端来要图（books:covers 一次取全部，
               不要把 base64 塞进 list——60 本书就是几十 MB 字符串） */
            cover: fs.existsSync(path.join(full, COVER_REL)),
          }
        })
    } catch {
      return []
    }
  })

  /* ── 封面 ──
   * 存成书目录里的 `.wuqiao/cover.jpg`（600×900，**2:3 竖版**，跟着书走）：
   *   换电脑、拷书、进回收站、还原，封面都在——不另建一套封面仓库。
   * 封面统一按 2:3 竖版处理：不能直接把任意比例图 `resize` 到固定宽高——
   *   nativeImage 会硬拉伸，横竖都变形；而且 3:2 横版摆在书架上一排像卡片、不像书。
   *   先按 2:3 居中裁一刀、再等比缩到 600×900。
   * 为什么在这里压：原图动辄几 MB，8 张一起放书架就是几十 MB 内存。
   */
  const coverCrop = (img: Electron.NativeImage, w: number, h: number): Electron.NativeImage => {
    const raw = img.getSize()
    /* 先给原图封个顶：手机图动辄 4000×3000，裁一刀就是几十 MB 的中间位图，
       而成品只有 320×480 / 600×900 —— 先把长边收到 1600 再裁，画质没有损失，内存差一个量级。 */
    const long = Math.max(raw.width, raw.height)
    const base = long > 1600
      ? img.resize(raw.width >= raw.height ? { width: 1600 } : { height: 1600 })
      : img
    const s = base.getSize()
    const target = w / h
    let cw = s.width
    let ch = Math.round(s.width / target)
    if (ch > s.height) {
      ch = s.height
      cw = Math.round(s.height * target)
    }
    const x = Math.max(0, Math.round((s.width - cw) / 2))
    const y = Math.max(0, Math.round((s.height - ch) / 2))
    return base.crop({ x, y, width: cw, height: ch }).resize({ width: w, height: h, quality: 'better' })
  }

  ipcMain.handle('books:set-cover', async (_e, bookPath: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const target = path.resolve(String(bookPath ?? ''))
    if (!isInsideDir(target, booksDir)) return { success: false, error: '只能给书库里的书设封面' }
    if (!fs.existsSync(target)) return { success: false, error: '这本书不在了' }
    const { dialog, nativeImage } = await import('electron')
    const picked = await dialog.showOpenDialog({
      title: '选一张封面图',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
    })
    if (picked.canceled || !picked.filePaths[0]) return { success: false, canceled: true }
    try {
      const img = nativeImage.createFromPath(picked.filePaths[0])
      if (img.isEmpty()) return { success: false, error: '这张图打不开（格式不支持？）' }
      const sized = coverCrop(img, 600, 900)
      const dest = path.join(target, COVER_REL)
      // 临时文件 + rename：写到一半被杀不会留下半截封面图
      await writeFileAtomic(dest, sized.toJPEG(84))
      return { success: true, cover: true }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  ipcMain.handle('books:clear-cover', async (_e, bookPath: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const target = path.resolve(String(bookPath ?? ''))
    if (!isInsideDir(target, booksDir)) return { success: false, error: '只能改书库里的书' }
    try {
      fs.rmSync(path.join(target, COVER_REL), { force: true })
      return { success: true }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /** 一次取回所有书的封面（path → dataURL）。没封面的不在返回里。 */
  ipcMain.handle('books:covers', async (_e, bookPaths: string[]) => {
    const booksDir = path.resolve(getBooksRoot())
    const out: Record<string, string> = {}
    for (const p of Array.isArray(bookPaths) ? bookPaths.slice(0, 200) : []) {
      const target = path.resolve(String(p ?? ''))
      if (!isInsideDir(target, booksDir)) continue
      const file = path.join(target, COVER_REL)
      try {
        if (!fs.existsSync(file)) continue
        const { nativeImage } = await import('electron')
        const img = nativeImage.createFromPath(file)
        if (img.isEmpty()) continue
        /* 给书架 320×480 就够（132–160 的卡位在 2 倍屏上也清楚）。
           这里必须再 crop 一次，不能只 resize：nativeImage.resize 收了 width+height 就是**硬拉**，
             而磁盘上的 cover.jpg 不一定已经是 2:3 —— 老版本按 900×600 横版存过，
             用户手动丢进 .wuqiao 的图更是任意比例。少了这一步，正确裁好的新封面没事，
             旧封面一上架就是"被压扁的书"（他说的「不是扁就是比例不对」走的正是这条路）。
             已经是 600×900 的话 crop 是恒等变换，多花不了什么。 */
        const small = coverCrop(img, 320, 480)
        out[p.replace(/\\/g, '/')] = `data:image/jpeg;base64,${small.toJPEG(78).toString('base64')}`
      } catch { /* 单本坏了不影响别的 */ }
    }
    return out
  })

  // 书架的数据源：书库里的每本书 × 写了多少 × 最后一次动过的时间
  //
  // 只数 `<书>/章节内容/第*.md`：资料/参考书/风格样本都不是正文，混进来数字就假了。
  // 逐文件读、去掉空白再数字符；单本超过 600 章只统计前 600 章——
  // 与其估一个假数，不如如实说明没数完。
  //
  // updatedAt 取「章节文件 / .wuqiao 里的文件 / 目录本身」三者的最大 mtime：
  // 首页「继续上次」靠它排序，比自己记的打开历史更接近真实——文件被外部改过也算数。
  ipcMain.handle('books:stats', async (_e, bookPaths: string[]) => {
    const paths = Array.isArray(bookPaths) ? bookPaths.slice(0, 60).filter(p => typeof p === 'string') : []
    // 「最近动过」= 落盘改动时间和打开时间的较大者。
    //   只看文件 mtime 的话，点开一本旧书不会刷新时间 → 回首页「继续上次」又跳回原来那本
    //   （用户 报的就是这个）。recent-projects.json 在 project:open 时就会写，
    //   正好补上"打开"这个动作。
    const openedAt = new Map<string, number>()
    try {
      for (const r of loadRecentProjects()) {
        const t = Date.parse(r.updatedAt)
        if (!Number.isNaN(t)) openedAt.set(normPath(r.path), t)
      }
    } catch { /* 没有历史是常态 */ }

    // 每本书独立算；书与书之间也有并发上限（首页 60 本时不必排队等 60 次）
    const results = await mapLimit(paths, 4, async (p) => {
      let newest = 0
      const noteMtime = (t: number) => { if (t > newest) newest = t }
      try { noteMtime((await fs.promises.stat(p)).mtimeMs) } catch { /* 书目录没了 */ }
      for (const sub of ['.wuqiao']) {
        try {
          const metaDir = path.join(p, sub)
          for (const f of await fs.promises.readdir(metaDir)) {
            // daily-words.json 是统计缓存：每次打开书架都会重写它。
            // 算进 mtime 的话，所有书都会变成"刚刚更新过"，"继续上次"直接失效。
            if (f === 'daily-words.json') continue
            try { noteMtime((await fs.promises.stat(path.join(metaDir, f))).mtimeMs) } catch { /* 忽略 */ }
          }
        } catch { /* 没有这个目录是常态 */ }
      }

      let chapters = 0
      let words = 0
      let wordsIncomplete = false
      const writeDays = new Set<string>()
      try {
        /* 章节口径与 chapters:list / novel-core 同一份（shared/chapter-files）：
           同一章的多个变体只算一章；旧书放在书根的章节也认。
           原来这里按文件名逐个算，`第3章.md` + `第3章_改造示范.md` 会数成两章。 */
        const { baseDir, picks } = listChapterPicks(p)
        const capped = picks.slice(0, 600)
        chapters = capped.length
        /* 字数走共享缓存：mtime+size 没变就不读盘（chapters:list 用的是同一份）。
           这里只需要「每章多少字 + 什么时候改的」，正文读完就丢。 */
        const stats = await statAndCountChapters(baseDir, capped.map((c) => c.file))
        for (const e of stats) {
          noteMtime(e.mtimeMs)
          words += e.words
          /* 有章节读失败：合计是偏小的部分和，不能当确定值报给书架；
             失败章的 words 记 0，这里只挂 incomplete 标记，界面据此显示「—」。 */
          if (e.readError) wordsIncomplete = true
          const d = new Date(e.mtimeMs)
          writeDays.add(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`)
        }
      } catch {
        // 没有 章节内容 目录 = 这本书还没写过正文
      }
      const todayWords = computeTodayWords(p, words)

      const opened = openedAt.get(normPath(p)) ?? 0
      const lastAt = Math.max(newest, opened)
      return {
        path: p,
        chapters,
        words,
        todayWords,
        wordsIncomplete: wordsIncomplete || undefined,
        /* 规划章数：从 `小说资料/卷纲.md` 里所有 `（第a-b章）` 取最大 b。
           书架上的"进度"就靠它：已写章数 / 规划章数，两个都是真实数据。
           卷纲没写区间就是 null——宁可不画进度条，也不编一个目标。 */
        planned: await readPlannedChapters(p),
        writeDays: [...writeDays],
        updatedAt: lastAt ? new Date(lastAt).toISOString() : '',
      }
    })
    return results
  })
  // 导入新书（选择外部文件夹——复制到暂存目录——原子 promote 进书库）
  ipcMain.handle('books:import', async (_e, externalPath: string) => {
    const dir = getBooksRoot()
    if (typeof externalPath !== 'string' || !externalPath.trim()) return { success: false, error: '没有选择文件夹' }
    const src = path.resolve(externalPath)
    try {
      if (!fs.statSync(src).isDirectory()) return { success: false, error: '只能导入文件夹' }
    } catch {
      return { success: false, error: '这个文件夹不在了' }
    }
    if (!looksLikeBookDir(src)) return { success: false, error: '这个文件夹不像一本书（没有 章节内容/ 或 小说资料/）' }
    /* 书库自己 / 书库的上级不能当导入源：那等于把整库（含正在导入的目标）复制进自己。 */
    const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase()
    if (norm(src) === norm(dir) || norm(dir).startsWith(norm(src) + '/')) {
      return { success: false, error: '不能把书库自己（或它的上级目录）导入到书库里' }
    }
    const name = path.basename(src)
    const target = path.join(dir, name)
    /* 同名不能"静默用已有的那本"：用户以为导入的是新目录，
     * 结果打开的是旧书——这是最容易让人误以为数据丢了的失败方式。 */
    if (fs.existsSync(target)) {
      return { success: false, error: `书库里已经有一本《${name}》，先改名或删掉再导入` }
    }
    try {
      fs.mkdirSync(dir, { recursive: true })
      // 先收拾上次崩溃留下的暂存目录；本次运行正在导入的由 activeStaging 兜住
      await sweepStaleImportStaging(dir, activeStaging)
      const staging = importStagingDir(dir)
      activeStaging.add(staging.name)
      try {
        const { target: finalTarget } = await importBookDir({ src, booksRoot: dir, name, staging })
        return { success: true, path: finalTarget.replace(/\\/g, '/') }
      } finally {
        activeStaging.delete(staging.name)
      }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /* 「打开书所在位置」——右侧边栏顶部书名右边那个小文件夹按钮。
   *
   * 为什么用 shell.openPath 而不是 showItemInFolder：
   *   用户要的是"打开这个文件夹"（能进去看/操作文件），不是"在父目录里高亮它"。
   *   openPath 传目录 → 资源管理器打开该目录本身 ✓
   *
   * 这条通道被刻意收窄成两点，和 llm-controller 那条"不收参数"的思路一致：
   *   ① **必须在书库目录内**（和 books:delete 同一个判据 isInsideDir）。
   *   ② **必须是存在的目录** —— 这条是安全边界：openPath 会用**默认程序**打开任意路径，
   *      传个 .exe 就等于"渲染侧能启动程序"。
   *      限制成"只能是目录"之后，能做的只剩"用资源管理器打开文件夹"。
   * 和 shell.openPath 的约定一致：失败**返回错误文本**（成功返回空串），不抛。
   *   （同一类坑：fs:write-file 失败也是返回 {success:false} 而不抛。） */
  ipcMain.handle('project:reveal', async (_e, projectPath: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const target = path.resolve(projectPath)
    /* allowSelf：书架左下的「书库文件夹」传的就是书库根本身。
       不给这一项，它会被自己的安全判据挡回去（"只能打开书库内的书"）——
       而"打开书库根"恰恰是最正当的用法之一。多开这一格不会放宽任何别的路径：
       仍然只能是书库根或它下面的一层。 */
    if (!isInsideDir(target, booksDir, { allowSelf: true })) return { success: false, error: '只能打开书库内的书' }
    try {
      if (!fs.statSync(target).isDirectory()) return { success: false, error: '不是目录' }
    } catch {
      return { success: false, error: '目录不存在' }
    }
    const err = await shell.openPath(target)
    return err ? { success: false, error: err } : { success: true }
  })

  // V61: 删除章节文件（安全校验——只能删项目 章节内容/ 目录内的文件）
  ipcMain.handle('file:delete', async (_e, projectPath: string, fileName: string) => {
    /* projectPath 是渲染层传进来的，不能只验「target 在 projectPath/章节内容 里面」——
       那样任何目录只要自带一个 章节内容 子目录，就能借这条通道删文件。
       书必须是「当前打开的书」或「书库里的书」，两者取其一。 */
    const bookPath = path.resolve(String(projectPath ?? ''))
    const booksDir = path.resolve(getBooksRoot())
    const current = getCurrentProjectPath()
    const isCurrent = !!current && path.resolve(current).toLowerCase() === bookPath.toLowerCase()
    if (!isCurrent && !isInsideDir(bookPath, booksDir)) {
      return { success: false, error: '只能删除当前书或书库内书籍的文件' }
    }
    // fileName 只能是文件名：带分隔符就是想把 target 挪到子目录/上级目录
    const name = String(fileName ?? '')
    if (!name || path.basename(name) !== name) return { success: false, error: '文件名不合法' }
    const dir = path.join(bookPath, '章节内容')
    const target = path.resolve(path.join(dir, name))
    // 必须补分隔符：`startsWith(dir)` 会让 `章节内容2\x.md`、`章节内容-evil\x.md`
    //   这类同前缀兄弟目录整个通过，然后 rmSync 把那一整个目录删掉。
    if (!isInsideDir(target, dir)) return { success: false, error: '路径不合法' }
    try {
      fs.rmSync(target, { force: true })
      // 作废这一章的字数缓存（单章粒度，不连累整本书的缓存）
      forgetChapterWords(listChapterPicks(bookPath).baseDir, name)
      return { success: true }
    } catch (e: unknown) {
      return { success: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

  /* 改书名 = 改目录名。
   *
   * 为什么不做「书名存在 db / 文件里，只改显示」：这本书的一切（章节、资料、
   *   `.wuqiao` 库）都以目录为根，书架、最近打开、回收站也都用目录名当书名。
   *   再存一份名字，就一定会出现"显示名和目录名不一致"的第二真相，
   *   而删除/还原/最近列表全按目录匹配——那种不一致是最难查的。
   *
   * 正开着的那本不给改：Windows 上 `章节内容` 里的 `wuqiao.db` 还持有句柄，
   *   renameSync 会 EBUSY/EPERM。与其把系统错误丢给作者，不如说清楚「先回书架」。
   *   最近列表里的旧路径要一起改：不改，下次点"继续上次"就找不到这本书。 */
  ipcMain.handle('books:rename', async (_e, bookPath: string, rawName: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const target = path.resolve(bookPath)
    if (!isInsideDir(target, booksDir)) return { success: false, error: '只能改书库内的书' }

    // 书名会变成目录名：换行/制表符会让目录名出现在资源管理器里像坏掉一样
    const name = String(rawName ?? '').replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
    if (!name) return { success: false, error: '书名不能为空' }
    if (name.length > 60) return { success: false, error: '书名最多 60 个字' }
    if (name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) {
      return { success: false, error: '书名里不能有 \\ / : * ? " < > |' }
    }

    const parent = path.dirname(target)
    const dest = path.join(parent, name)
    if (normPath(dest) === normPath(target)) return { success: true, path: target }

    const current = getCurrentProjectPath()
    if (current && normPath(current) === normPath(target)) {
      return { success: false, error: '这本书正开着，先回书架再改名' }
    }
    // 大小写不敏感地判重：Windows 上 `abc` 与 `ABC` 是同一个目录，
    //   用 existsSync(dest) 判会在"只改大小写"时误报（rename 本身允许）
    try {
      const clash = fs.readdirSync(parent).find(n => n.toLowerCase() === name.toLowerCase())
      if (clash && clash !== path.basename(target)) return { success: false, error: '同名的书已经有了' }
      if (clash && normPath(path.join(parent, clash)) !== normPath(target)) {
        return { success: false, error: '同名的书已经有了' }
      }
    } catch { /* 读不到父目录就交给 rename 自己报 */ }

    try {
      if (fs.existsSync(dest) && normPath(dest) !== normPath(target)) {
        return { success: false, error: '同名的书已经有了' }
      }
      fs.renameSync(target, dest)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      return { success: false, error: msg.includes('EPERM') || msg.includes('EBUSY') ? `目录被占用，改名没成：${msg}` : msg }
    }

    // 改名后清掉旧路径下的字数缓存；新路径冷启动即可
    for (const p of [target, path.join(target, '章节内容'), dest, path.join(dest, '章节内容')]) {
      forgetChapterWords(p)
    }

    // 最近列表跟着改（只改路径，不动次序）
    try {
      const list = loadRecentProjects()
      let touched = false
      const next = list.map((item) => {
        if (normPath(item.path) !== normPath(target)) return item
        touched = true
        return { ...item, name, path: dest }
      })
      if (touched) writeJsonFile(RECENT_PROJECTS_PATH, next)
    } catch { /* 最近列表写不了不影响改名本身 */ }

    return { success: true, path: dest }
  })

  // V61: 删除整本书（安全校验——只能删书库目录内的书）
  // V61.5 根治主进程内聚权威清理——不再依赖 UI 异步 fire-and-forget。
  //   之前"打开书后删不掉/数据没了目录残留"根因：wuqiao serve workdir=书目录 未等退出 +
  //   fs.watch 句柄占用 + recent 路径格式不一致(C:/ vs C:\) 匹配失败。
  ipcMain.handle('books:delete', async (_e, bookPath: string) => {
    const booksDir = path.resolve(getBooksRoot())
    const target = path.resolve(bookPath)
    // 只用 `startsWith(booksDir)` 会有两处能整树删掉不该删的东西：
    //   ① bookPath 就等于书库目录本身 → 通过 → rmSync 递归把整个书库连同所有书删光
    //   ② 同前缀兄弟目录（`小说_backup`、`小说2`）→ 通过 → 整树删除
    //   isInsideDir 补了分隔符，并且默认排除目录自身（allowSelf 不给）。
    if (!isInsideDir(target, booksDir)) return { success: false, error: '只能删除书库内的书' }

    // 1. 关掉全部在监听的目录，并按这本书兜一次 KB 入库定时器。
    //    旧实现只停 target 这一本：别的书残留的 fs.watcher 句柄、还没到点的
    //    入库定时器照样可能占住目录，删非当前书时就会 EPERM。
    stopAllProjectWatch(target)
    // 2. 摘掉这本书的 LanceDB 连接池连接：开过的书连接一直留到进程退出，
    //    `.wuqiao/lancedb/*.lance` 文件句柄是这类 EPERM 最可能的占用者。
    //    close 是异步、不 await 的；首次重试前的 300ms 退避正好当 settle，
    //    不额外加长等待。
    closeConnection(target)
    // 3. 关项目数据库（wuqiao.db 被 better-sqlite3 持有 → EPERM）
    // 只在被删的就是当前打开的那本时才关。
    //   原来无条件关：删 B 书会把正在开的 A 书的 DB 连接也关掉、引擎也杀掉，
    //   之后 ProjectCoreRepository.update 因 getProjectDb() 为 null 静默 return，
    //   而 db-controller 仍然回 {success:true}——用户以为保存成功了，其实写丢了。
    const currentPath = getCurrentProjectPath()
    if (currentPath && normPath(currentPath) === normPath(target)) {
      closeProjectDatabase()
      // 4. 停 wuqiao serve 并等真正退出（serve workdir=书目录——异步 kill 不等待会残留占用）
      try {
        const { stopWuQiaoServe } = await import('../wuqiao-manager')
        await stopWuQiaoServe()
      } catch { /* 忽略 */ }
    }

    // 5. 「删除」= 移到书库里的回收站，不是 rm -rf。
    //    真删过 8 本书，用户没备份、回收站里也没有——从那以后不再真删。
    //    回收站放在书库根下的 `.wuqiao-trash/`（books:list 只列非点目录，书架看不见它），
    //    目录名带时间戳，重名同书也能分辨；整目录 rename 是原子的，比复制快、也不会写一半。
    const trashDir = path.join(booksDir, '.wuqiao-trash')
    // 目录名用本地时间（作者看得懂）；ISO/UTC 会让人以为差了 8 小时
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
    const trashTarget = path.join(trashDir, `${stamp}-${path.basename(target)}`)
    fs.mkdirSync(trashDir, { recursive: true })

    // 退避重试 + 逐项兜底都在纯函数里；控制器只接真实 fs / 真实 sleep
    const moved = await moveDirToTrash({ target, trashTarget })
    const gone = moved.ok

    // 书已进回收站：作废这本书的字数缓存，避免旧路径复用拿到旧数字
    if (gone) {
      for (const p of [target, path.join(target, '章节内容')]) forgetChapterWords(p)
    } else {
      // 原始英文 EPERM 留在日志里备查；回给界面的是可行动的中文说明
      console.warn('[books:delete] 搬运到回收站失败:', moved.lastError)
    }

    // 5. 清 recent（路径规范化匹配——C:/ 与 C:\ 两种格式都清，根治"书名还在占位"）
    try {
      const norm = (p: string) => path.normalize(p).replace(/\\/g, '/').toLowerCase()
      const list = loadRecentProjects()
      const targetNorm = norm(target)
      const filtered = list.filter((p) => norm(p.path) !== targetNorm)
      if (filtered.length !== list.length) writeJsonFile(RECENT_PROJECTS_PATH, filtered)
    } catch { /* 忽略 */ }

    const deleteError = gone
      ? undefined
      : `目录仍被占用（可能有另一个窗口开着这本书，或杀毒正在扫描）：${path.basename(target)}；关掉后重试` +
        (moved.failedItems.length ? `；卡在：${moved.failedItems.join('、')}` : '')
    return { success: gone, trashedTo: gone ? trashTarget.replace(/\\/g, '/') : undefined, error: deleteError }
  })
}

/** 路径规范化（C:/ 与 C:\ 一致比较用） */
function normPath(p: string): string {
  return path.normalize(p).replace(/\\/g, '/').toLowerCase()
}
