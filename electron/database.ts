/**
 * SQLite 底座（主进程侧）：连接、生命周期、建表与 schema 迁移。
 * 业务读写都在 /repositories 里，本文件不做业务判断。
 *
 * 库内只留两张表：
 *   · project_core —— 项目主台账（小说工程配置 + 架构四大件）
 *   · llm_calls    —— 模型调用记录，统计面板的唯一数据源
 * 设定 / 章节 / 伏笔 / 时间线属于书目录的文件体系，不进库。
 *
 * 列定义只写一份：建表 SQL 与老库补列都从同一张列表生成。
 * 版本号记在 SQLite 的 PRAGMA user_version 上，跑过就不再跑。
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type BetterSqlite3 from 'better-sqlite3'
import { closeConnection } from './services/kb-store'

/** CJS 产物里没有 import.meta.url，createRequire 必须走 __filename */
const require = createRequire(__filename)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

type Column = readonly [name: string, ddl: string, comment: string]

const DB_FILE = path.join('.wuqiao', 'wuqiao.db')
const SCHEMA_VERSION = 1

// ─── 表结构定义 ──────────────────────────────────────────────────────────────

const PROJECT_CORE_COLUMNS: readonly Column[] = [
  ['id', "TEXT PRIMARY KEY DEFAULT 'main'", '固定单行 main'],
  ['project_name', "TEXT NOT NULL DEFAULT ''", '小说工程名'],
  ['genre', "TEXT DEFAULT ''", '核心流派'],
  ['sub_genre', "TEXT DEFAULT ''", '细分流派'],
  ['target_audience', "TEXT DEFAULT ''", '目标受众'],
  ['total_chapters', 'INTEGER DEFAULT 100', '预计总章数'],
  ['words_per_chapter', 'INTEGER DEFAULT 3000', '单章基准字数'],
  ['plot_structure', "TEXT DEFAULT 'three_act'", '故事模型'],
  ['narrative_pov', "TEXT DEFAULT 'third_limited'", '叙事视角'],
  ['writing_style', "TEXT DEFAULT ''", '文风描述'],
  ['reference_works', "TEXT DEFAULT ''", '参考作品'],
  ['global_guidance', "TEXT DEFAULT ''", '全局行文指导'],
  ['content_boundaries', "TEXT DEFAULT ''", '创作边界'],
  ['golden_finger', "TEXT DEFAULT ''", '金手指设定'],
  ['premise', "TEXT DEFAULT ''", '故事前提'],
  ['worldbuilding', "TEXT DEFAULT ''", '世界观'],
  ['characters_arch', "TEXT DEFAULT ''", '人物群像网络'],
  ['synopsis', "TEXT DEFAULT ''", '情节总大纲'],
  ['character_states', "TEXT DEFAULT ''", '全书角色动态快照'],
  ['protagonist_profile', "TEXT DEFAULT ''", '主角档案'],
  ['core_outline', "TEXT DEFAULT ''", '核心大纲'],
  ['world_setting', "TEXT DEFAULT ''", '世界观设定'],
  ['banned_elements', "TEXT DEFAULT ''", '禁用元素'],
  ['foreshadow_density', "TEXT DEFAULT ''", '伏笔密度'],
  ['priority_aspects', "TEXT DEFAULT ''", '优先面向'],
  ['collaboration_role', "TEXT DEFAULT ''", '协作角色定位'],
  ['collaboration_method', "TEXT DEFAULT ''", '协作方式'],
  ['generation_strategy', "TEXT DEFAULT ''", '生成策略'],
  ['consistency_level', "TEXT DEFAULT ''", '一致性等级'],
  ['character_management', "TEXT DEFAULT ''", '角色管理策略'],
  ['foreshadow_strategy', "TEXT DEFAULT ''", '伏笔管理策略'],
  ['story_theme_type', "TEXT DEFAULT ''", '故事主题类型'],
  ['reader_desire_entry', "TEXT DEFAULT ''", '读者欲望入口'],
  ['structure_model', "TEXT DEFAULT ''", '结构模型'],
  ['narrative_line_mode', "TEXT DEFAULT ''", '叙事线模式'],
  ['perfect_ending', "TEXT DEFAULT ''", '完美结局倾向'],
  ['preferred_hook_types', "TEXT DEFAULT ''", '偏好钩子类型'],
  ['write_mode', "TEXT DEFAULT 'batch'", '写作模式'],
  ['created_at', "TEXT DEFAULT (datetime('now'))", ''],
  ['updated_at', "TEXT DEFAULT (datetime('now'))", ''],
]

const LLM_CALL_COLUMNS: readonly Column[] = [
  ['id', 'INTEGER PRIMARY KEY AUTOINCREMENT', ''],
  ['model_id', 'TEXT NOT NULL', ''],
  ['model_name', "TEXT DEFAULT ''", ''],
  ['purpose', "TEXT DEFAULT ''", ''],
  ['prompt_tokens', 'INTEGER DEFAULT 0', ''],
  ['completion_tokens', 'INTEGER DEFAULT 0', ''],
  ['total_tokens', 'INTEGER DEFAULT 0', ''],
  ['duration_ms', 'INTEGER DEFAULT 0', ''],
  ['success', 'INTEGER DEFAULT 1', ''],
  ['error_message', "TEXT DEFAULT ''", ''],
  ['cost', 'REAL DEFAULT 0', ''],
  ['conversation_id', "TEXT DEFAULT ''", ''],
  ['created_at', "TEXT DEFAULT (datetime('now'))", ''],
]

const TABLE_COLUMNS: Record<string, readonly Column[]> = {
  project_core: PROJECT_CORE_COLUMNS,
  llm_calls: LLM_CALL_COLUMNS,
}

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_llm_calls_time ON llm_calls(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_llm_calls_success ON llm_calls(success)',
]

// ─── 迁移清单 ──────────────────────────────────────────────────────────────

/**
 * 一个版本一步：每条只声明该版本要补齐的列。
 * 补列的 DDL 从上面的表结构列表里取，新增列只改列表，建表与补列不会漏。
 */
interface MigrationStep {
  version: number
  addColumns: Record<string, readonly string[]>
}

const MIGRATIONS: readonly MigrationStep[] = [
  {
    version: 1,
    addColumns: {
      project_core: [
        'protagonist_profile',
        'core_outline',
        'world_setting',
        'banned_elements',
        'foreshadow_density',
        'priority_aspects',
        'collaboration_role',
        'collaboration_method',
        'generation_strategy',
        'consistency_level',
        'character_management',
        'foreshadow_strategy',
        'story_theme_type',
        'reader_desire_entry',
        'structure_model',
        'narrative_line_mode',
        'perfect_ending',
        'preferred_hook_types',
        'write_mode',
      ],
      llm_calls: ['cost', 'conversation_id'],
    },
  },
]

// ─── 连接单例 ──────────────────────────────────────────────────────────────

let projectDb: BetterSqlite3.Database | null = null
let currentProjectPath: string | null = null

function createTableSql(table: string, columns: readonly Column[]): string {
  const body = columns.map(([name, ddl]) => `  ${name} ${ddl}`).join(',\n')
  return `CREATE TABLE IF NOT EXISTS ${table} (\n${body}\n)`
}

function createSchema(db: BetterSqlite3.Database): void {
  for (const [table, columns] of Object.entries(TABLE_COLUMNS)) {
    db.exec(createTableSql(table, columns))
  }
  for (const sql of INDEXES) db.exec(sql)
}

function applyMigrations(db: BetterSqlite3.Database): void {
  const from = Number(db.pragma('user_version', { simple: true }) ?? 0)
  if (from >= SCHEMA_VERSION) return

  for (const step of MIGRATIONS) {
    if (from >= step.version) continue
    for (const [table, columns] of Object.entries(step.addColumns)) {
      const lookup = new Map((TABLE_COLUMNS[table] ?? []).map(([name, ddl]) => [name, ddl]))
      for (const column of columns) {
        const ddl = lookup.get(column)
        if (!ddl) continue
        try {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`)
        } catch {
          // 列已存在：部分迁移过的老库会走到这里，属于正常情况
        }
      }
    }
  }

  db.pragma(`user_version = ${SCHEMA_VERSION}`)
  console.log(`[WuQiao DB] schema v${from} → v${SCHEMA_VERSION}`)
}

/**
 * 打开项目库。
 *
 * 同一本书被重复打开很常见（切回书架再点回来）：路径相同且连接健康时直接复用，
 * 无条件 close 会把正在进行的知识库导入 / 重建所用连接一起断掉。
 */
export function initProjectDatabase(projectPath: string): void {
  const samePath =
    currentProjectPath !== null && path.resolve(currentProjectPath) === path.resolve(projectPath)
  if (samePath && projectDb) {
    try {
      projectDb.prepare('SELECT 1').get()
      return
    } catch {
      // 连接已坏，往下重建
    }
  }

  /* 上一个连接关不掉不该拦住新书：书被删掉 / 目录被外部移走后 close() 可能抛，
   * 这时丢掉句柄继续开新库，比让「新建作品」整体失败合理。 */
  try {
    closeProjectDatabase()
  } catch (error) {
    console.warn('[WuQiao DB] 关闭上一个项目库时出错（继续开新库）:', error)
    projectDb = null
    currentProjectPath = null
  }

  const dbPath = path.join(projectPath, DB_FILE)
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })

  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  // 同一本书被两个窗口 / 进程同时打开时，写锁默认立刻 SQLITE_BUSY 抛错；
  // 5 秒等待比「写到一半失败」更符合用户预期。
  db.pragma('busy_timeout = 5000')

  projectDb = db
  currentProjectPath = projectPath

  createSchema(db)
  applyMigrations(db)
  console.log(`[WuQiao DB] 项目数据库已打开: ${dbPath}`)
}

export function closeProjectDatabase(): void {
  if (projectDb) {
    const db = projectDb
    projectDb = null
    try {
      db.close()
    } catch (error) {
      // 连接本身已坏：记一笔就丢，不往上抛（删书、换书都会走这里）
      console.warn('[WuQiao DB] 关闭项目库失败（忽略）:', error)
    }
  }
  if (currentProjectPath) {
    closeConnection(currentProjectPath)
    currentProjectPath = null
  }
}

export function getProjectDb(): BetterSqlite3.Database | null {
  return projectDb
}

/** 删书流程用它判断「要删的是不是正开着的那本」——否则删 B 会把正在写的 A 一起废掉 */
export function getCurrentProjectPath(): string | null {
  return currentProjectPath
}
