# 用系统自带 Expand-Archive 解一遍上面生成的那个 zip，再对 sha256 —— 独立于生成方的另一条路径
$ErrorActionPreference = 'Stop'

$base = Join-Path (Split-Path $PSScriptRoot -Parent) 'Temp\zip-verify'
$zip  = Join-Path $base 'pack.zip'
$out  = Join-Path $base 'extracted'

# 交换目录由 scripts/verify-temp-dir.mjs 统一算（Node 侧写到这里）。
# 没有包就直说该跑什么，别让 Expand-Archive 抛一句看不懂的错。
if (-not (Test-Path -LiteralPath $zip)) {
    Write-Output "NO ZIP FOUND: $zip"
    Write-Output '先跑：node --experimental-strip-types scripts/verify-zip-writer.mts'
    exit 1
}

if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }

Write-Output "PSVersion = $($PSVersionTable.PSVersion)"
Expand-Archive -LiteralPath $zip -DestinationPath $out -Force
Write-Output "Expand-Archive 返回码: $LASTEXITCODE"

# 列一下解出来什么
Write-Output '--- 解出的文件 ---'
Get-ChildItem -LiteralPath $out -Recurse -File | ForEach-Object {
    Write-Output ("{0}  ({1} bytes)" -f $_.FullName.Substring($out.Length + 1), $_.Length)
}

# 对账：manifest.json 的 sha256 和解出来文件的 sha256
$manifest = Get-Content -LiteralPath (Join-Path $base 'manifest.json') -Raw | ConvertFrom-Json
$asciiMap = Get-Content -LiteralPath (Join-Path $base 'ascii-map.json') -Raw | ConvertFrom-Json

$pass = 0
$fail = 0
Write-Output '--- 逐条对账 ---'
foreach ($m in $manifest) {
    $pair = $asciiMap | Where-Object { $_.zipped -eq $m.name }
    $rel  = $pair.extracted
    $abs  = Join-Path $out $rel
    if (-not (Test-Path -LiteralPath $abs)) {
        Write-Output "MISSING  $($m.name) -> $rel"
        $fail++
        continue
    }
    $item = Get-Item -LiteralPath $abs
    $sha  = (Get-FileHash -LiteralPath $abs -Algorithm SHA256).Hash.ToLower()
    if ($sha -eq $m.sha256 -and $item.Length -eq $m.size) {
        Write-Output "OK  $($m.name) -> $rel  ($($item.Length) bytes, sha256 一致)"
        $pass++
    } else {
        Write-Output "FAIL  $($m.name) -> $rel  大小 $($item.Length)/$($m.size)  sha256 $sha / $($m.sha256)"
        $fail++
    }
}

# 再确认中文内容是原样出来的（不是乱码）
Write-Output '--- 文本内容抽查 ---'
$md = Get-Content -LiteralPath (Join-Path $out 'conversation.md') -Raw -Encoding UTF8
Write-Output "conversation.md = $($md -replace "`n", ' | ')"
$bigPath = Join-Path $out 'files\big.txt'
$bigLen  = (Get-Item -LiteralPath $bigPath).Length
Write-Output "big.txt 长度 = $bigLen（应为 184000）"

Write-Output "RESULT: pass=$pass fail=$fail"
if ($fail -gt 0) { exit 1 } else { exit 0 }
