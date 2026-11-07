# 桌面冒烟测试：不需要设备/模拟器，验证本地资源服务器（端口、路由、注入、Range、404、穿越拦截）
# 用法： pwsh -File test\run-smoke-test.ps1
param(
    [string]$SdkRoot = "F:\Android\android-sdk"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$testDir = Join-Path $root 'test'
$outDir = Join-Path $root 'build\test-classes'
$assetsDir = Join-Path $root 'app\src\main\assets'

function Find-Jdk {
    $candidates = @()
    if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
    $candidates += (Get-ChildItem -Path "$env:ProgramFiles\Java\jdk-*","$env:ProgramFiles\Eclipse Adoptium\jdk-*" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -ExpandProperty FullName)
    foreach ($c in $candidates) {
        if ((Test-Path -LiteralPath (Join-Path $c 'bin\javac.exe'))) { return $c }
    }
    return $null
}

$javaHome = Find-Jdk
if (-not $javaHome) { throw "找不到 JDK（需要 javac）" }

if (Test-Path -LiteralPath $outDir) { Remove-Item -LiteralPath $outDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$sources = @()
$sources += (Join-Path $root 'app\src\main\java\com\dazhe\gobang\LocalServer.java')
$sources += (Get-ChildItem -LiteralPath (Join-Path $testDir 'stub') -Recurse -Filter '*.java' | Select-Object -ExpandProperty FullName)
$sources += (Join-Path $testDir 'LocalServerSmokeTest.java')

& (Join-Path $javaHome 'bin\javac.exe') -encoding UTF-8 -d $outDir $sources
if ($LASTEXITCODE -ne 0) { throw "测试代码编译失败" }

& (Join-Path $javaHome 'bin\java.exe') -cp $outDir LocalServerSmokeTest $assetsDir "wss://gobang.example.com/ws"
$code = $LASTEXITCODE
Write-Host ""
if ($code -eq 0) { Write-Host "✅ 冒烟测试全部通过" -ForegroundColor Green } else { Write-Host "❌ 冒烟测试存在失败项" -ForegroundColor Red }
exit $code
