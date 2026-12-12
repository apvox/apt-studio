import { describe, expect, it, vi } from 'vitest'
import { appEvents } from '../event-bus'

/*
 * 集线器是全局单例，用例之间会互相污染，所以每个用例自己退订。
 * 验的是四条派发语义，不是"事件名对不对"：
 * 按名字分发、退订幂等、派发中途退订不影响本轮、单个监听者抛错不连累别人。
 */
describe('appEvents', () => {
  it('只把事件发给订阅了同一个名字的人', () => {
    const onQuote = vi.fn()
    const offQuote = appEvents.subscribe('AGENT_QUOTE', onQuote)

    appEvents.publish('AGENT_QUOTE', { text: '选中的一段' })

    expect(onQuote).toHaveBeenCalledTimes(1)
    expect(onQuote).toHaveBeenCalledWith({ text: '选中的一段' })
    expect(appEvents.subscriberCount('AGENT_QUOTE')).toBe(1)

    offQuote()
    expect(appEvents.subscriberCount('AGENT_QUOTE')).toBe(0)
  })

  it('退订后收不到，重复退订不报错', () => {
    const receive = vi.fn()
    const off = appEvents.subscribe('PROJECT_CHANGED', receive)
    off()
    off()

    appEvents.publish('PROJECT_CHANGED', { projectPath: '/x' })
    expect(receive).not.toHaveBeenCalled()
  })

  it('派发中退订，不影响这一轮已经取出来的订阅者', () => {
    const order: string[] = []
    const offB = appEvents.subscribe('AGENT_EDIT_MESSAGE', () => order.push('b'))
    const offA = appEvents.subscribe('AGENT_EDIT_MESSAGE', () => {
      order.push('a')
      offB()
    })

    appEvents.publish('AGENT_EDIT_MESSAGE', { id: 'm1', text: '第一版' })
    expect(order).toEqual(['b', 'a'])

    // 第二轮 B 已经退订，只剩 A
    appEvents.publish('AGENT_EDIT_MESSAGE', { id: 'm1', text: '第二版' })
    expect(order).toEqual(['b', 'a', 'a'])

    offA()
  })

  it('某个订阅者抛错，其余订阅者照常收到', () => {
    const receive = vi.fn()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const offBad = appEvents.subscribe('AGENT_QUOTE', () => {
      throw new Error('boom')
    })
    const offGood = appEvents.subscribe('AGENT_QUOTE', receive)

    expect(() => appEvents.publish('AGENT_QUOTE', { text: 'x' })).not.toThrow()
    expect(receive).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalled()

    offBad()
    offGood()
    spy.mockRestore()
  })

  it('没人订阅时派发是空操作', () => {
    expect(() => appEvents.publish('PROJECT_CHANGED', { projectPath: '/nobody' })).not.toThrow()
  })
})
