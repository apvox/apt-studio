/**
 * 技能开关的 IPC 端点。
 *
 * 只做三件事：列（含停用的）、开/关、全开。真正的读写与校验在
 * `electron/engine/skills.ts` / `skills-state.ts` 里 —— 控制器不重复实现规则，
 * 否则"界面能开关"和"引擎真的过滤"会各写一份、迟早漂移。
 */
import { enableAllSkills, listSkillEntries, setSkillEnabled } from '../engine/skills'
import type { HandlerTable } from '../ipc/route'

export const skillsRoutes: HandlerTable = {
  'skills:list': () => {
    try {
      return listSkillEntries()
    } catch (err) {
      console.error('[skills] 列表读取失败', err)
      return []
    }
  },

  'skills:set-enabled': ([id, enabled]) => {
    try {
      setSkillEnabled(id, !!enabled)
      return { success: true }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  },

  'skills:reset': () => {
    try {
      enableAllSkills()
      return { success: true }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  },
}
