import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listEngineTools } from '../../../../../scripts/engine-tool-list.mjs'

/**
 * 部署清单一致性：AGENTS.md 里点名的工具，必须真的会进 engine-tools。
 *
 * 之前 `novel_name` 在构建期被跳过（engine-tool-list.mjs 的 TOOL_SKIP），
 * 而 AGENTS.md 仍在教模型「起名用 novel_name」——模型照着调，工具不存在，
 * 只能自己编，等于把一个"必须查重"的纪律变成了空话。这类「文档点名、实际没部署」
 * 靠人眼很难发现，所以在门禁里钉一条。
 *
 * CI 红：这里原来读 engine-tools/*.cjs（构建产物，被 .gitignore）。
 *   本地因为跑过 build 所以有 24 个；GitHub 全新 checkout 里根本没有这个目录，
 *   deployedTools() 返回 0，断言 expected 0 to be greater than 20。
 *   真正的事实来源是「源工具 + TOOL_SKIP」，不是某台机器上残留的产物。
 *   改成 listEngineTools() 后，干净 checkout 不构建也能验，且仍然抓得住被跳过的工具。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')
const AGENTS = path.join(ROOT, 'AGENTS.md')
const TOOLS = path.join(ROOT, 'tools')
const ENGINE_TOOLS = path.join(ROOT, 'engine-tools')

/** 构建会把 tools/*.ts 去掉 TOOL_SKIP 后编成 engine-tools/*.cjs；名单以源为准。 */
function deployedTools(): string[] {
  return listEngineTools(TOOLS)
}

function builtTools(): string[] {
  try {
    return fs.readdirSync(ENGINE_TOOLS).filter(f => /^novel_.*\.cjs$/.test(f)).map(f => f.replace(/\.cjs$/, ''))
  } catch {
    return []
  }
}

function mentionedTools(): string[] {
  const body = fs.readFileSync(AGENTS, 'utf-8')
  return [...new Set([...body.matchAll(/\bnovel_[a-z_]+/g)].map(m => m[0]))]
}

describe('AGENTS.md ↔ engine-tools 部署清单', () => {
  it('点名的每个工具都已部署', () => {
    const deployed = new Set(deployedTools())
    expect(deployed.size).toBeGreaterThan(20)
    const missing = mentionedTools().filter(name => !deployed.has(name))
    expect(missing).toEqual([])
  })

  it('如果本机有构建产物，产物名单不能偏离源名单', () => {
    const built = builtTools()
    if (!built.length) return // 干净 checkout 没跑过 build：不把“没产物”当失败
    const expected = new Set(deployedTools())
    expect(built.filter(name => !expected.has(name))).toEqual([])
  })
})
