/**
 * 磁盘上的目录布局，一处定义。
 *
 * 这个模块的全部意义是"路径只在这里拼一次"。以前每一处调用方各写各的字符串，
 * 结果同一个目录在四处出现、改一次漏三处。所以这里给出的是**相对 home 的相对路径**
 * （本模块是 shared，拿不到也不该拿 home），调用方统一写成 `${home}/${相对路径}`。
 *
 * 分两组：
 *   · 书内部：只有隐藏系统目录与定稿投影，别的东西都在数据库里；
 *   · wuqiao 全局配置：技能、人设、提示词真源，三者的父目录是同一个。
 */

/** 书目录里的隐藏系统目录（数据库、模板、锁屏配置都在它下面） */
export const DIR_WUQIAO_INTERNAL = '.wuqiao'

/** 自定义提示词模板目录。留在文件系统里，用户要能直接改 */
export const DIR_PROMPTS = '.wuqiao/prompts'

/* ────────────────────────────────────────────────────────────
   wuqiao 全局配置。
   四条路径同属一个父目录，所以先定父目录、再往下拼——加一个子目录时不用再记一遍前缀。
   ──────────────────────────────────────────────────────────── */

/** 全局配置根（相对 home） */
const WUQIAO_HOME = '.config/wuqiao'

/** 技能目录：一个技能一个子目录，目录名就是技能 id */
export const REL_WUQIAO_SKILLS = `${WUQIAO_HOME}/skills`

/** 人设文件：全局唯一，所有书共享 */
export const REL_WUQIAO_AGENTS = `${WUQIAO_HOME}/AGENTS.md`

/** 提示词真源目录：sync 之后这才是 wuqiao 真正读取的那一份 */
export const REL_WUQIAO_PROMPTS = `${WUQIAO_HOME}/prompts`

/** 每个技能目录里的定义文件名 */
const SKILL_DEFINITION_FILE = 'SKILL.md'

/** 某个技能的定义文件路径（相对 home）。目录怎么拼由这里负责，调用方只给技能名 */
export const skillFileRel = (name: string): string => `${REL_WUQIAO_SKILLS}/${name}/${SKILL_DEFINITION_FILE}`

/** L0 写作规则（每章动笔前必达的那一份） */
export const l0CoreRel = (): string => `${REL_WUQIAO_PROMPTS}/l0-core.md`

/** 提示词版本戳。sync 时写入，L0 文本头会引用它，用来判断现场与仓库是否同一版 */
export const l0VersionRel = (): string => `${REL_WUQIAO_PROMPTS}/.version`
