# 把 exportSessionZip 真写出来的那个包解开，逐项对账
$ErrorActionPreference = 'Stop'

$repo = Split-Path $PSScriptRoot -Parent
$base = Join-Path $repo 'Temp\session-export'
$out  = Join-Path $base 'extracted'

# 版本号从 package.json 读 —— 以前这里写死 1.1.10，package.json 早就不是这个数
# （现在 1.0.0），于是"json 带 wuqiaoVersion / README 带版本"两项永远 FAIL，
# 而这两项其实什么都没错，错的是验证脚本自己。
$pkgVersion = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version

$zip = Get-ChildItem -LiteralPath (Join-Path $base 'out') -Filter '*.zip' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $zip) {
    Write-Output "NO ZIP FOUND in $(Join-Path $base 'out')"
    Write-Output '先跑：node --experimental-transform-types scripts/verify-session-export.mts'
    exit 1
}
Write-Output "包: $($zip.Name)  ($($zip.Length) bytes)"

if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
Expand-Archive -LiteralPath $zip.FullName -DestinationPath $out -Force
Write-Output '--- 解出的结构 ---'
Get-ChildItem -LiteralPath $out -Recurse | ForEach-Object {
    $rel = $_.FullName.Substring($out.Length + 1)
    if ($_.PSIsContainer) { Write-Output "  [dir] $rel" } else { Write-Output "  $rel  ($($_.Length) bytes)" }
}

$fail = 0
function Step-Check($label, $cond, $detail) {
    if ($cond) { Write-Output "OK    $label  $detail" }
    else { Write-Output "FAIL  $label  $detail"; $script:fail++ }
}

# 1. 四个必备件
foreach ($f in @('README.txt', 'conversation.md', 'conversation.json')) {
    $p = Join-Path $out $f
    Step-Check "存在 $f" (Test-Path -LiteralPath $p) ''
}
Step-Check '存在 attachments/ (data URL 的那张 png)' (@(Get-ChildItem -LiteralPath (Join-Path $out 'attachments') -File -Filter '*.png').Count -eq 1) ''
Step-Check '存在 files/ (artifacts 里的产物)' (Test-Path -LiteralPath (Join-Path $out 'files\chapter-01.md')) ''
Step-Check '存在 文件名对照.txt (中文名被改过)' (Test-Path -LiteralPath (Join-Path $out '文件名对照.txt')) ''

# 2. 附件的字节要和源文件一模一样
$art = Join-Path $base 'artifacts\chapter-01.md'
$got = Join-Path $out 'files\chapter-01.md'
if ((Test-Path -LiteralPath $art) -and (Test-Path -LiteralPath $got)) {
    $h1 = (Get-FileHash -LiteralPath $art -Algorithm SHA256).Hash
    $h2 = (Get-FileHash -LiteralPath $got -Algorithm SHA256).Hash
    Step-Check 'files/ 内容与磁盘原件一致' ($h1 -eq $h2) "sha256 $($h2.Substring(0,12))…"
} else { Step-Check 'files/ 内容对账' $false '缺少文件，没法对' }

# 3. conversation.md 里该有的东西
$md = Get-Content -LiteralPath (Join-Path $out 'conversation.md') -Raw -Encoding UTF8
Step-Check 'md 含标题' ($md -match '验证：会话导出') ''
Step-Check 'md 含用户正文' ($md -match '帮我看下第三章的对话') ''
Step-Check 'md 含工具名' ($md -match 'read') ''
Step-Check 'md 含参数摘要' ($md -match 'filePath') ''
Step-Check 'md 含思考段' ($md -match '应该先看现有的三章') ''
Step-Check 'md 含 goal' ($md -match '把第三章的对话重写一遍') ''
Step-Check 'md 标注了附件跳过原因(blob)' ($md -match 'blob: 临时地址') ''

# 4. conversation.json 要能解析 + 字段齐
$json = Get-Content -LiteralPath (Join-Path $out 'conversation.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Step-Check 'json 可解析' ($null -ne $json) ''
Step-Check 'json.format' ($json.format -eq 'wuqiao-agent-session') $json.format
Step-Check 'json 带 wuqiaoVersion' ($json.wuqiaoVersion -eq $pkgVersion) "$($json.wuqiaoVersion) / package.json $pkgVersion"
Step-Check 'json 带完整消息(3 条)' ($json.conversation.messages.Count -eq 3) "$($json.conversation.messages.Count) 条"
Step-Check 'json 带工具调用全文' ($json.conversation.messages[1].toolCalls[0].result -match '完整返回值') ''
Step-Check 'json 带 goal' ($json.conversation.goal.text -match '第三章') ''
Step-Check 'json 带 stats' ($json.conversation.stats.steps -eq 7) "steps=$($json.conversation.stats.steps)"

# 5. README.txt 该说的说了
$readme = Get-Content -LiteralPath (Join-Path $out 'README.txt') -Raw -Encoding UTF8
Step-Check 'README 说清包是什么' ($readme -match 'WuQiao agent 会话导出包') ''
Step-Check 'README 带导出时间' ($readme -match '导出时间') ''
Step-Check 'README 带版本' ($readme -match [regex]::Escape($pkgVersion)) ''
Step-Check 'README 说明 store 不压缩' ($readme -match 'store 模式') ''
Step-Check 'README 列了附件处理结果' ($readme -match 'blob') ''

# 6. 中文原名留在对照表里（改名不能把信息丢掉）
Write-Output '--- 文件名对照.txt ---'
$mapPath = Join-Path $out '文件名对照.txt'
if (Test-Path -LiteralPath $mapPath) {
    $mapText = Get-Content -LiteralPath $mapPath -Raw -Encoding UTF8
    Write-Output $mapText
    Step-Check '对照表里保留了中文原名' ($mapText -match '截图 一张.png') ''
}
Write-Output '--- attachments/ 实际落盘名 ---'
Get-ChildItem -LiteralPath (Join-Path $out 'attachments') -File | ForEach-Object {
    Write-Output "  名字: $($_.Name)    ($($_.Length) bytes)"
}

# 7. 那张 png 的字节要和源 data URL 解出来的完全一致
$png = Get-ChildItem -LiteralPath (Join-Path $out 'attachments') -File -Filter '*.png' | Select-Object -First 1
$expectPng = Join-Path $base 'expected-png.bin'
if ($png -and (Test-Path -LiteralPath $expectPng)) {
    $h1 = (Get-FileHash -LiteralPath $expectPng -Algorithm SHA256).Hash
    $h2 = (Get-FileHash -LiteralPath $png.FullName -Algorithm SHA256).Hash
    Step-Check 'png 附件字节与源一致' ($h1 -eq $h2) "包内 $($png.Length)B / 源 $((Get-Item -LiteralPath $expectPng).Length)B"
} else { Step-Check 'png 附件字节对账' $false '缺文件' }

Write-Output "RESULT: fail=$fail"
if ($fail -gt 0) { exit 1 } else { exit 0 }
