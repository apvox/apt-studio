import { describe, it, expect } from 'vitest'
import { firstVolumeGap, parseVolumeHeadings, renumberVolumeHeadings } from '../volume-ranges'

const vol = (text: string) => parseVolumeHeadings(text)

describe('parseVolumeHeadings', () => {
  it('读出中文/阿拉伯卷号、卷名与区间', () => {
    const text = ['## 第一卷《开端》（第1-10章）', '说明文字', '## 第2卷（第11-20章）'].join('\n')
    const v = vol(text)
    expect(v).toHaveLength(2)
    expect(v[0]).toMatchObject({ title: '第一卷', name: '开端', from: 1, to: 10 })
    expect(v[1]).toMatchObject({ title: '第2卷', name: '', from: 11, to: 20 })
  })

  it('没写区间时 from/to 是 null，不瞎猜', () => {
    expect(vol('## 第一卷《无题》')[0]).toMatchObject({ from: null, to: null })
  })
})

describe('firstVolumeGap', () => {
  it('删掉第一卷后，缺口在最前面（1-10），不是往后接 21', () => {
    expect(firstVolumeGap(vol('## 第二卷《长夜》（第11-20章）'))).toEqual({ from: 1, to: 10 })
  })

  it('中间缺一段时补中间', () => {
    expect(firstVolumeGap(vol('## 第一卷（第1-10章）\n## 第二卷（第21-30章）'))).toEqual({ from: 11, to: 20 })
  })

  it('接得上就往下排 30 章', () => {
    expect(firstVolumeGap(vol('## 第一卷（第1-30章）'))).toEqual({ from: 31, to: 60 })
  })

  it('一卷都没有从第 1 章开始', () => {
    expect(firstVolumeGap([])).toEqual({ from: 1, to: 30 })
  })
})

describe('renumberVolumeHeadings', () => {
  const text = [
    '## 第三卷《长夜》（第11-20章）',
    '这一卷的规划正文，原样保留。',
    '',
    '## 第二卷《旧名》（第21-30章）',
    '尾巴',
  ].join('\n')

  it('按行序重编卷号，只动「第X卷」这个词', () => {
    const out = renumberVolumeHeadings(text)
    expect(out).toContain('## 第一卷《长夜》（第11-20章）')
    expect(out).toContain('## 第二卷《旧名》（第21-30章）')
    expect(out).toContain('这一卷的规划正文，原样保留。')
    expect(out).toContain('尾巴')
    expect(out).not.toContain('第三卷')
  })
})
