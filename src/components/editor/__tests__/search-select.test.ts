import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { SearchQuery, search, selectMatches, setSearchQuery } from '@codemirror/search'
import { EDITOR_SHELL_OPTIONS } from '../editor-shell-options'

/**
 * 「查找面板 → 全部选中」为什么曾经无效，以及现在由哪一项保证它有效。
 *
 * 现象（实测反馈）：面板开着时点「全部选中」，正文只选中第一处命中。
 * 根因：basicSetup 的 allowMultipleSelections 被关掉了，selectMatches 派发出来的多区间
 * 被 EditorState 折成单区间。
 *
 * 这个用例不碰 DOM、不碰 React：selectMatches 是 Command，只读 view.state、只调 view.dispatch，
 * 用一个假 view 就能把整条链跑通——正好符合"配置驱动、行为验证"。
 */

const DOC = ['他把铜钥匙搁在值班台。', '', '另一把铜钥匙在抽屉里。', '', '第三把铜钥匙还没找到。'].join('\n')
const HITS = 3

/** 用一份最小的 extensions：search 扩展（selectMatches 依赖它的 state）+ 多选区开关 */
function makeExtensions(enabled: boolean) {
  return [
    search({ top: true }),
    EditorState.allowMultipleSelections.of(enabled),
  ]
}

/** 假 view：只需 state 与 dispatch，够 Command 用了 */
function makeView(extensions: ReturnType<typeof makeExtensions>) {
  let state = EditorState.create({ doc: DOC, extensions })
  state = state.update({ effects: setSearchQuery.of(new SearchQuery({ search: '铜钥匙', literal: true })) }).state
  return {
    get state() {
      return state
    },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state
    },
  }
}

describe('查找「全部选中」——多选区开关决定它圈得住几处', () => {
  it('按项目开关表（allowMultipleSelections = true）时，所有命中都进选区', () => {
    const view = makeView(makeExtensions(EDITOR_SHELL_OPTIONS.allowMultipleSelections.enabled))
    expect(selectMatches(view as never)).toBe(true)
    expect(view.state.selection.ranges).toHaveLength(HITS)
    // 每一段都真的是「铜钥匙」
    for (const range of view.state.selection.ranges) {
      expect(view.state.sliceDoc(range.from, range.to)).toBe('铜钥匙')
    }
  })

  it('对照：关掉多选区时只剩第一处——这条同时说明那个 bug 的确是它引起的', () => {
    const view = makeView(makeExtensions(false))
    expect(selectMatches(view as never)).toBe(true)
    expect(view.state.selection.ranges).toHaveLength(1)
  })

  it('矩形选择/十字准星保持关闭：不会因为开多选区而顺带激活多光标那套', () => {
    expect(EDITOR_SHELL_OPTIONS.rectangularSelection.enabled).toBe(false)
    expect(EDITOR_SHELL_OPTIONS.crosshairCursor.enabled).toBe(false)
  })
})
