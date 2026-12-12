/**
 * EPUB 导出。
 *
 * 写盘位置必须过白名单：epub 的 outputPath 是渲染层给的，而渲染层可能拿到任意字符串。
 * 白名单不在本文件复制——渲染侧可写目录的唯一来源是 fs-controller 的
 * `validateWritablePath`，这里只引用它。历史上本文件曾自带一份 `mayWrite`
 * （多放了用户文档目录、少了 wuqiao 主目录与当前书目录），两套口径分叉后
 * 程序自选路径会出现一边放行一边拒绝，已合并回唯一出口。
 *
 * 导出路径来自 `dialog:select-folder`：用户在系统框里点确定，目录已由
 * `rememberUserApprovedDir` 登记进白名单，所以合并到更严的通用白名单不会让
 * 正常导出失败。
 */
import path from 'node:path'
import { buildEpub } from '../epub-builder'
import { writeFileAtomic } from '../utils/atomic-write'
import { validateWritablePath } from './fs-controller'
import type { HandlerTable } from '../ipc/route'

export const exportRoutes: HandlerTable = {
  'export:epub-save': async ([options]) => {
    const { outputPath, coverBase64, ...buildOptions } = options
    const target = path.resolve(outputPath)
    const denied = validateWritablePath(target)
    if (denied) {
      return { success: false, error: `导出路径不在允许范围内: ${outputPath}` }
    }
    /* 只认真正的 JPEG（书的封面固定由 books:set-cover 写成 600×900 JPEG）。
       Buffer.from(...,'base64') 对坏输入不抛错、只会给出垃圾字节，
       所以这里必须自己验魔数，不能指望 try/catch。 */
    let coverJpeg: Buffer | undefined
    if (typeof coverBase64 === 'string' && coverBase64.trim()) {
      const buf = Buffer.from(coverBase64, 'base64')
      const isJpeg = buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
      if (isJpeg && buf.length <= 4 * 1024 * 1024) coverJpeg = buf
    }
    const bytes = buildEpub({ ...buildOptions, coverJpeg })
    // 原子写：同目录 tmp + rename，写中途被杀不会留下半截 EPUB（助手内部已建目录）
    await writeFileAtomic(target, bytes)
    return { success: true, path: target }
  },
}
