/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';

// ESM 中不存在 __dirname，需要用 import.meta.url 来模拟
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* 去掉构建产物里的 `crossorigin` —— 修「打包后默认主题变白」。
 *
 * 症状（用户报）：**打包安装后**，默认主题（dark）整个界面是白的；dev 源码跑起来正常。
 *
 * 为什么：Vite 给 <link rel="stylesheet"> 和 <script type="module"> 都加了 `crossorigin`。
 *   那是为 **CDN / 跨域** 场景准备的（拿到更详细的错误信息）。
 *   而这个 app 打包后走 **file://**（`main.ts:116` 的 `win.loadFile`），
 *   file:// 的源是 opaque origin —— **带 crossorigin 的样式表请求会走 CORS 检查，而 file:// 响应
 *   不可能带 Access-Control-Allow-Origin 头 → 样式表被拒 → 整个应用的 CSS 不生效。**
 *   于是 `:root` 里那套暗色 token（`--color-bg:#1e1f22` 等）全都不存在。
 *
 * 为什么表现是"只有默认主题白"：
 *   · **dark 是默认主题，`applyTheme()` 对它不挂任何 class，完全依赖 CSS 的 `:root`**
 *     （见 theme-store.ts:303-306）→ CSS 一没了，它就是白的。
 *   · **其它主题走 `root.classList.add(theme)` + 运行时的内联色**，所以还有颜色。
 *   · light 本来就是亮的，看着"对"。
 *   · 而窗口本身是 `backgroundColor: '#00000000'`（透明）+ 构建出的 CSS 里
 *     **没有任何 html/body 设背景的规则** → 底色一缺，透出来就是白。
 *   dev 走 `http://localhost`，同源，CORS 能过 → 所以源码里看不出这个问题。
 *
 * 为什么去掉是安全的：这是**本地 app**，资源就在 asar 里、不可能跨域。
 *   `crossorigin` 在这里唯一的作用是"跨域时给更详细的报错"，本地用不上。
 * 为什么用插件而不是改 vite 的某个配置项：Vite 没有"别加 crossorigin"的开关
 *   （它是 modulepreload / stylesheet 注入逻辑里硬写的），所以只能在产物上做一次替换。 */
function stripCrossorigin() {
  return {
    name: 'wuqiao-strip-crossorigin',
    enforce: 'post' as const,
    transformIndexHtml(html: string) {
      return html.replace(/\s+crossorigin(=["'][^"']*["'])?/g, '')
    },
  }
}

/**
 * 生产构建把 index.html 里的开发期 CSP 收紧：
 *   - 内联主题引导脚本用 SHA-256 白名单，避免 script-src 'unsafe-inline'；
 *   - 放行 file:// 资源（打包版由 Electron loadFile 加载）；
 *   - connect-src 只放本地引擎 127.0.0.1 与自身资源，不放开任意网络。
 * 开发期保留 index.html 里的宽松策略，HMR 的内联脚本与 eval 需要它们。
 */
function contentSecurityPolicy() {
  const metaRe = /<meta id="wuqiao-csp"[^>]*>/
  return {
    name: 'wuqiao-csp',
    apply: 'build' as const,
    transformIndexHtml(html: string) {
      const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
      const scriptHash = createHash('sha256').update(inlineScript).digest('base64')
      const policy = [
        "default-src 'self'",
        `script-src 'self' 'sha256-${scriptHash}' file:`,
        "style-src 'self' 'unsafe-inline' file:",
        "img-src 'self' data: blob: file:",
        "font-src 'self' data: file:",
        /* 只留自身与本地引擎：更新清单已改由主进程 net.fetch 拉取，
           渲染层不再需要任意 https 出口（那是给用户可配地址开的任意出网通道） */
        "connect-src 'self' http://127.0.0.1:*",
        "media-src 'self' blob: file:",
        "worker-src 'self' blob: file:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ')
      const meta = `<meta id="wuqiao-csp" http-equiv="Content-Security-Policy" content="${policy}">`
      return html.replace(metaRe, () => meta)
    },
  }
}

// 从 package.json 读取版本号，构建时注入到前端
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'));

// https://vitejs.dev/config/
export default defineConfig({
  // 打包版 file:// 兼容：base './'——构建资源全部相对路径（Electron loadFile 下才能加载）
  //   dev 不受影响（vite dev server 用 /）；import.meta.env.BASE_URL 同步变化（App.tsx 壁纸引用依赖它）
  base: './',
  plugins: [
    tailwindcss(),
    react(),
    contentSecurityPolicy(),
    stripCrossorigin(),
    /* main 与 preload 都改由 esbuild 构建（scripts/build-main.mjs、
     *   scripts/build-preload.mjs），dev 模式由 scripts/dev.mjs 自己拉起 electron。
     *   原因两条：
     *   ① vite 8 / rolldown 下 vite-plugin-electron 对 main 的输出 format 不可靠
     *      （.cjs 文件里出现 import 语句，Electron 直接崩）；
     *   ② 删掉 main 只留 preload 之后，插件在 server.listen 回调里读 undefined.vite 崩
     *      —— 它的 simple 封装假定 main 一定存在。
     *   所以这个插件整体不再使用；`npm run dev` 走 scripts/dev.mjs。
     *
     * 渲染层没有一处 `from 'electron'`，preload 走 window.wuqiaoHost，
     *   vite-plugin-electron-renderer 只剩一条 customResolver alias（Vite 9 要移除，
     *   现在每次启动都报 deprecated）。整块摘掉，Vite 的 alias / freeze 两条警告一起消失。 */
  ],
  define: {
    // 构建时将 package.json 版本注入为全局常量，避免 StatusBar 硬编码版本号
    __APP_VERSION__: JSON.stringify(pkg.version)
  },
  optimizeDeps: {
    entries: ['index.html', 'src/**/*.{ts,tsx}']
  },
  test: {
    // V61 稳定版: 排除备份目录 + tsx 脚本风格测试（chapter-audit 用 tsx 独立跑）
    // release/ 里是打包出来的 app（含随包的 tools/__tests__），不能被当成源码测试再跑一遍
    exclude: ['.backup/**', '.tmp/**', 'release/**', '**/__tests__/chapter-audit.test.ts', '**/node_modules/**'],
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      onwarn(warning, defaultHandler) {
        // 过滤掉已知的无害警告
        if (warning.code === 'INEFFECTIVE_DYNAMIC_IMPORT') return;
        if (warning.message?.includes('Invalid key')) return;
        defaultHandler(warning);
      }
    }
  }
});