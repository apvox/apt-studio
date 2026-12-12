/**
 * project_core 表的数据访问：一行（id='main'）存完整项目配置。
 * 本文件只做 SQL 执行与行 / 对象映射，不含业务判断。
 *
 * 前端驼峰字段与数据库蛇形列的对应关系只写一份，
 * 同时驱动「读出来转对象」和「写入拼 SET 子句」两条路径。
 */
import { getProjectDb } from '../database'
import {
  NUMBER_FIELDS as NUMBER_COLUMNS,
  TEXT_FIELDS as TEXT_COLUMNS,
  type NumberColumn,
  type ProjectCoreData,
  type TextColumn,
} from '../../src/shared/project-core'

export type { ProjectCoreData }

type TextField = (typeof TEXT_COLUMNS)[number][0]

export type ProjectCoreRow = Partial<Record<TextColumn | NumberColumn, string | number | null>> & { id?: string }

/** 未设置过的文本列给空串；写作模式缺省走批量 */
const TEXT_DEFAULTS: Partial<Record<TextField, string>> = { writeMode: 'batch' }

function rowToData(row: ProjectCoreRow): ProjectCoreData {
  const data = {} as Record<string, string | number>
  for (const [field, column] of TEXT_COLUMNS) {
    const value = row[column]
    data[field] = value == null ? (TEXT_DEFAULTS[field] ?? '') : String(value)
  }
  for (const [field, column] of NUMBER_COLUMNS) {
    data[field] = Number(row[column] ?? 0)
  }
  return data as ProjectCoreData
}

const SQL = {
  selectOne: 'SELECT * FROM project_core WHERE id = ?',
  insertPlaceholder: "INSERT OR IGNORE INTO project_core (id, project_name) VALUES ('main', ?)",
} as const

export class ProjectCoreRepository {
  /** 取当前项目库；未打开时返回 null，由调用方按无库路径处理 */
  private static openDb() {
    return getProjectDb()
  }

  static get(): ProjectCoreData | null {
    const db = ProjectCoreRepository.openDb()
    if (!db) return null
    const row = db.prepare(SQL.selectOne).get('main') as ProjectCoreRow | undefined
    return row ? rowToData(row) : null
  }

  static init(projectName: string): void {
    ProjectCoreRepository.openDb()?.prepare(SQL.insertPlaceholder).run(projectName)
  }

  /**
   * 只更新传入的字段；调用方什么都没传时直接算成功（没有要写的）。
   *
   * 返回是否真的写进去了：库没开 → false；行不存在（changes=0）→ false。
   * 调用方必须按这个返回值如实回错，不能把「没写进去」报成保存成功。
   */
  static update(data: Partial<ProjectCoreData>): boolean {
    const db = ProjectCoreRepository.openDb()
    if (!db) return false

    const assignments: string[] = []
    const values: unknown[] = []

    const push = (column: string, camel: string) => {
      if (!(camel in data)) return
      assignments.push(`${column} = ?`)
      values.push((data as Record<string, unknown>)[camel])
    }

    for (const [field, column] of TEXT_COLUMNS) push(column, field)
    for (const [field, column] of NUMBER_COLUMNS) push(column, field)

    if (assignments.length === 0) return true

    assignments.push("updated_at = datetime('now')")
    values.push('main')
    const info = db.prepare(`UPDATE project_core SET ${assignments.join(', ')} WHERE id = ?`).run(...values)
    return info.changes > 0
  }
}
