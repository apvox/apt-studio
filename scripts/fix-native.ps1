# fix-native.ps1 —— 把 better-sqlite3 换成**为 Electron 编译**的那一份
#
# ★2026-10-11 新增。修的是对方实测报出来的错：
#     [Project] 打开失败: The module '...\better_sqlite3.node'
#       was compiled against a different Node.js version using NODE_MODULE_VERSION 137.
#       This version of Node.js requires NODE_MODULE_VERSION 145.
#
# ★ 为什么会这样（关键）：
#   `pnpm install` 构建原生模块时用的是**当时的 node**，编出来是 **Node 的 ABI（137）**；
#   而真正加载它的是 **Electron 41**，需要 **Electron 的 ABI（145）**。
#   两者不匹配 → Node 拒绝加载 → WuQiao 打开项目直接失败。
#
# ★ 为什么**不用** `npm run rebuild`（electron-rebuild）：
#   实测（本机，有 node 无 VS）：
#       npm run rebuild  →  ✖ Rebuild Failed
#       node-gyp failed to rebuild 'node-pty'
#       返回码 -1 · 耗时 2 秒
#   两个问题：
#     ① electron-rebuild 走 node-gyp **现场编译**，需要 C++ 工具链（VS Build Tools）。
#        绝大多数收件人机器上没有 → 必然失败。
#     ② 它竟然后去编 **node-pty**，而 node-pty 是 **N-API** 模块 ——
#        **ABI 跨 Node/Electron 稳定，根本不需要重建**。也就是说它
#        在为一个不需要重建的东西失败，把真正要处理的 better-sqlite3 连累了。
#
# ★ 本脚本的做法：**不编译，直接下官方预编译包**。
#   better-sqlite3 每个版本都为各 Electron ABI 发布预编译二进制，
#   而 npmmirror **完整镜像**了它们（实测 v12.8.0 目录下 143 个文件，
#   含 `better-sqlite3-v12.8.0-electron-v145-win32-x64.tar.gz`）。
#   → 不用 C++ 工具链、1MB、国内直连、几秒钟完事。
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\fix-native.ps1 -RootDir "<工程目录>"
# 退出码：0 = 现在这份是给 Electron 的（无论本来就是对、还是刚换的）；1 = 没搞定

param(
  [Parameter(Mandatory = $true)][string]$RootDir,
  [string]$Mirror = 'https://registry.npmmirror.com/-/binary/better-sqlite3',
  [switch]$Force                  # 即使看起来已经是对的也重下一遍
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Say($m) { Write-Host "  $m" }

# 传进来的 -RootDir 可能是相对路径（README 里写的是 `.`），
# 而下面的 require 用的是绝对地址——不归一化就会得到 `.\node_modules\...` 这种
# electron 解析不到的相对模块名。
$RootDir = (Resolve-Path -LiteralPath $RootDir).Path

$bsPkg   = Join-Path $RootDir 'node_modules\better-sqlite3\package.json'
$bsDir   = Join-Path $RootDir 'node_modules\better-sqlite3'
$bsNode  = Join-Path $bsDir 'build\Release\better_sqlite3.node'
$ejPkg   = Join-Path $RootDir 'node_modules\electron\package.json'

if (-not (Test-Path $bsPkg)) { Say "✗ 没有 node_modules\better-sqlite3 —— 先跑依赖安装"; exit 1 }
if (-not (Test-Path $ejPkg)) { Say "✗ 没有 node_modules\electron —— 先跑依赖安装"; exit 1 }

# ── 版本与 ABI ──────────────────────────────────────────────────────────────
$bsVer  = (Get-Content -Raw -LiteralPath $bsPkg | ConvertFrom-Json).version
$elVer  = (Get-Content -Raw -LiteralPath $ejPkg | ConvertFrom-Json).version
Say "better-sqlite3 $bsVer  ·  electron $elVer"

# ★ ABI 从 electron 版本算（node-abi 是 electron 的传递依赖，装完依赖就有）
$abi = $null
try {
  $abiMod = Get-ChildItem (Join-Path $RootDir 'node_modules\.pnpm') -Directory -Filter 'node-abi@*' -ErrorAction Stop |
            Select-Object -First 1
  if ($abiMod) {
    $abiJs = Join-Path $abiMod.FullName 'node_modules\node-abi'
    $probe = Join-Path $env:TEMP ("abi-probe-{0}.cjs" -f ([guid]::NewGuid().ToString('N')))
    Set-Content -LiteralPath $probe -Encoding UTF8 -Value "console.log(require('$($abiJs -replace '\\','/')').getAbi('$elVer','electron'))"
    $abi = (& node $probe 2>$null | Select-Object -First 1)
    Remove-Item $probe -Force -ErrorAction SilentlyContinue
  }
} catch { }
if (-not $abi -or $abi -notmatch '^\d+$') {
  Say "⚠ 算不出 Electron 的 ABI（node-abi 不可用）"
  Say "  可以手动：到这个地址找一个 electron-vXXX-win32-x64.tar.gz 换上"
  Say "  $Mirror/v$bsVer/"
  exit 1
}
Say "Electron ABI = $abi"

# ── 已经是对的吗？ ★★★★★ 判据：**用 Electron 真加载一次** ────────────────────
#
# ★2026-10-11 这里是第二次修正，写清楚两版判据的差别（都是踩出来的）：
#
#   第一版：**看文件在不在** —— `if (Test-Path better_sqlite3.node)`。
#     错在哪：`pnpm install` 之后它就在了（不过是 Node ABI 的那份），
#     于是被判"已就绪，跳过" → **对方就是这么坏的**（文件存在 ≠ 它是对的）。
#
#   第二版（我上一版写的）：**看标记文件** —— build 目录里留一个写明了 ABI 的标记。
#     比第一版强，但**标记是缓存，缓存会过期**：
#       标记写着 145，可之后若有人跑了 `pnpm install` / `pnpm rebuild`，
#       better-sqlite3 会被按 Node 重编回 137，而标记还在 →
#       检查看到标记就跳过 → **留下一个坏的文件**。
#     错在哪：**判据是代理指标，不是真相**。这和第一版是同一种病，只往前走了一步。
#
#   第三版（现在）：**直接读真相 —— 用 Electron 自己 require 它、并实例化一次。**
#     能起来 = ABI 正确；抛错（NODE_MODULE_VERSION mismatch）= 就是坏的。
#     这是 ground truth，不依赖任何缓存、任何推断、任何"应该没问题"。
#     ★ 代价是启动一次 Electron，约 1 秒 —— 换来的是"绝不可能判错"，值。
#
#   ★ 标记文件**保留**，但降级成"备注"：它只用于给人看，
#     **不再参与判断**（判断只看能不能加载）。
$marker = Join-Path $bsDir 'build\.wuqiao-electron-abi'
$electronExe = Join-Path $RootDir 'node_modules\electron\dist\electron.exe'

function Test-ElectronCanLoad {
  if (-not (Test-Path $electronExe)) {
    Say '⚠ 找不到 electron.exe，没法用「真加载」的方式判断'
    Say "  $electronExe"
    return $null        # 判不了 —— 交给调用方决定
  }
  $p = Join-Path $env:TEMP ("canload-{0}.cjs" -f ([guid]::NewGuid().ToString('N')))
  # ★ 只 require + 实例化一个内存库。ABI 不对时 require 直接抛。
  $js = @'
const p = process.argv[2];
const out = process.argv[3];
const fs = require('fs');
try {
  const D = require(p);
  const db = new D(':memory:');
  db.close();
  fs.writeFileSync(out, 'OK');
  process.exit(0);
} catch (e) {
  fs.writeFileSync(out, 'ERR ' + String(e.message || e));
  process.exit(9);
}
'@
  # ★ 必须写成**无 BOM** 的 UTF-8：Windows PowerShell 5.1 的 Set-Content -Encoding UTF8
  #   会带 BOM，而 electron 当 node 跑时会读到 BOM 并报 "Invalid or unexpected token"，
  #   于是这份检测永远判"加载失败"——每次都白下一遍包，还把本来就对的 .node 换掉。
  [IO.File]::WriteAllText($p, $js, (New-Object System.Text.UTF8Encoding($false)))
  $saved = $env:ELECTRON_RUN_AS_NODE
  $env:ELECTRON_RUN_AS_NODE = '1'      # 让 electron.exe 当 node 跑
  # ★ 判据用**子进程自己写的结论文件**，不用退出码：
  #   electron 启动时往 stderr 写一行 crashpad 日志，Windows PowerShell 5.1 会把它
  #   当成 NativeCommandError，而 Start-Process -PassThru 拿到的 ExitCode 也不可靠
  #   （null 时会被判成失败）→ 于是"其实加载成功"也白下一遍包。
  $resultFile = "$p.result.txt"
  $err = ''
  $ok = $false
  try {
    $null = Start-Process -FilePath $electronExe -ArgumentList @($p, $bsDir, $resultFile) -Wait `
      -NoNewWindow -RedirectStandardError "$p.err.txt" -RedirectStandardOutput "$p.out.txt"
    if (Test-Path $resultFile) {
      $verdict = (Get-Content -Raw -LiteralPath $resultFile).Trim()
      $ok = $verdict.StartsWith('OK')
      if (-not $ok) { $err = $verdict }
    }
  } catch {
    $err = $_.Exception.Message
  } finally {
    if ($null -eq $saved) { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
    else { $env:ELECTRON_RUN_AS_NODE = $saved }
    Remove-Item $p, $resultFile, "$p.err.txt", "$p.out.txt" -Force -ErrorAction SilentlyContinue
  }
  $script:lastLoadErr = $err
  return $ok
}

$script:lastLoadErr = ''
$canLoad = Test-ElectronCanLoad
if ($canLoad -eq $true -and -not $Force) {
  Say "✓ Electron 能加载当前这份 better_sqlite3（ABI 正确），跳过替换"
  # 标记只是给人看的备注；但启动 bat 会拿它做「有没有跑过环境自检」的提示，
  # 缺了就补上，别让用户因为一次 pnpm install 被误拦。
  if (-not (Test-Path $marker) -and $abi) {
    $markerDir = Split-Path $marker -Parent
    if (-not (Test-Path $markerDir)) { New-Item -ItemType Directory -Path $markerDir -Force | Out-Null }
    Set-Content -LiteralPath $marker -Encoding ASCII -Value "$abi"
    Say ("  （已补写 ABI 标记：$abi）")
  }
  if (Test-Path $marker) { Say ("  （备注标记：ABI " + (Get-Content -Raw -LiteralPath $marker).Trim() + "）") }
  exit 0
}
if ($canLoad -eq $false) {
  Say "· Electron 加载失败 -> 需要换成 Electron ABI $abi 的那份"
  if ($script:lastLoadErr) { Say ("  报错：" + ($script:lastLoadErr -split "`n")[0]) }
}

# ── 下载预编译包 ────────────────────────────────────────────────────────────
$name = "better-sqlite3-v$bsVer-electron-v$abi-win32-x64.tar.gz"
$url  = "$Mirror/v$bsVer/$name"
$tgz  = Join-Path $env:TEMP $name
Say "下载 $url"
try {
  Invoke-WebRequest -TimeoutSec 300 -Uri $url -OutFile $tgz -ErrorAction Stop
  Say ("下载完成 {0} KB" -f [Math]::Round((Get-Item $tgz).Length / 1KB, 1))
} catch {
  Say "✗ 下载失败：$($_.Exception.Message)"
  Say "  手动办法：到 $Mirror/v$bsVer/ 下 $name，"
  Say "  解压后把 build\Release\better_sqlite3.node 覆盖到"
  Say "  $bsNode"
  exit 1
}

# ── 解压（Windows 10+ 自带 tar） ────────────────────────────────────────────
$staging = Join-Path $env:TEMP ("bs-stage-{0}" -f ([guid]::NewGuid().ToString('N')))
New-Item -ItemType Directory -Path $staging -Force | Out-Null
try {
  & tar -xzf $tgz -C $staging
  if ($LASTEXITCODE -ne 0) { throw "tar 返回 $LASTEXITCODE" }
} catch {
  Say "✗ 解压失败：$($_.Exception.Message)"
  Remove-Item $tgz -Force -ErrorAction SilentlyContinue
  exit 1
}

$newNode = Join-Path $staging 'build\Release\better_sqlite3.node'
if (-not (Test-Path $newNode)) {
  Say "✗ 解压后没找到 build\Release\better_sqlite3.node"
  Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}

# ── 替换 ────────────────────────────────────────────────────────────────────
$relDir = Split-Path $bsNode -Parent
if (-not (Test-Path $relDir)) { New-Item -ItemType Directory -Path $relDir -Force | Out-Null }
if (Test-Path $bsNode) { Copy-Item $bsNode "$bsNode.node-bak" -Force }   # 留一手
Copy-Item $newNode $bsNode -Force
Set-Content -LiteralPath $marker -Encoding ASCII -Value "$abi"

$sz = [Math]::Round((Get-Item $bsNode).Length / 1KB, 1)
Say "✓ 已换上给 Electron ABI $abi 的 better_sqlite3.node（$sz KB）"

Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $tgz -Force -ErrorAction SilentlyContinue
exit 0
