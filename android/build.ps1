# ============================================================
# 五子棋 APK 离线构建脚本（不依赖 Gradle / 不需要访问 Google 仓库）
#   用法： pwsh -File build.ps1            # 构建 release APK
#           pwsh -File build.ps1 -CleanOnly
# 依赖： JDK(含 javac) + Android SDK 的 platform android-35 与 build-tools 34.0.0
# ============================================================
param(
    [string]$SdkRoot  = "F:\Android\android-sdk",
    [string]$BuildToolsVersion = "34.0.0",
    [string]$Platform = "android-35",
    [switch]$CleanOnly
)

$ErrorActionPreference = 'Stop'
$here      = $PSScriptRoot                       # ...\Online-Gobang-main\android
$webRoot   = Split-Path -Parent $here             # ...\Online-Gobang-main（网页项目本体）
$appDir    = Join-Path $here 'app\src\main'
$buildDir  = Join-Path $here 'build'
$signingDir = Join-Path $here 'signing'
$keystore  = Join-Path $signingDir 'gobang-release.jks'
$ksInfo    = Join-Path $signingDir 'keystore-info.json'

$buildTools = Join-Path (Join-Path $SdkRoot 'build-tools') $BuildToolsVersion
$aapt2      = Join-Path $buildTools 'aapt2.exe'
$zipalign   = Join-Path $buildTools 'zipalign.exe'
$d8Jar      = Join-Path $buildTools 'lib\d8.jar'
$apksignerJar = Join-Path $buildTools 'lib\apksigner.jar'
$androidJar = Join-Path (Join-Path $SdkRoot 'platforms') "$Platform\android.jar"

function Fail($msg) { Write-Host "❌ $msg" -ForegroundColor Red; exit 1 }

# ---------- 定位 JDK（需要 javac） ----------
function Find-Jdk {
    $candidates = @()
    if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
    foreach ($pattern in @("$env:ProgramFiles\Java\jdk-*", "$env:ProgramFiles\Eclipse Adoptium\jdk-*",
                           "$env:ProgramFiles\Android\Android Studio\jbr", "$env:ProgramFiles\JetBrains\*\jbr")) {
        $candidates += (Get-ChildItem -Path $pattern -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -ExpandProperty FullName)
    }
    foreach ($c in $candidates) {
        if ((Test-Path -LiteralPath (Join-Path $c 'bin\javac.exe')) -and
            (Test-Path -LiteralPath (Join-Path $c 'bin\java.exe'))) { return $c }
    }
    return $null
}

$javaHome = Find-Jdk
if (-not $javaHome) { Fail "找不到带 javac 的 JDK。请设置 JAVA_HOME，或把 JDK 装到 C:\Program Files\Java。" }

$java   = Join-Path $javaHome 'bin\java.exe'
$javac  = Join-Path $javaHome 'bin\javac.exe'
$jarTool = Join-Path $javaHome 'bin\jar.exe'

foreach ($p in @($aapt2, $zipalign, $d8Jar, $apksignerJar, $androidJar)) {
    if (-not (Test-Path -LiteralPath $p)) { Fail "缺少构建依赖：$p" }
}

Write-Host "== 环境 ==" -ForegroundColor Cyan
Write-Host "JDK       : $javaHome"
Write-Host "SDK       : $SdkRoot ($Platform / build-tools $BuildToolsVersion)"
Write-Host "网页源码  : $webRoot"
Write-Host "构建目录  : $buildDir"
Write-Host ""

# ---------- 清理 ----------
if (Test-Path -LiteralPath $buildDir) {
    # 只清自己生成的 build 目录，且已确认绝对路径在工程内
    $resolved = (Resolve-Path -LiteralPath $buildDir).Path
    if ($resolved -like (Join-Path $here 'build*')) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
New-Item -ItemType Directory -Force -Path $buildDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir 'gen') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir 'classes') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $buildDir 'dex') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'assets\www') | Out-Null

if ($CleanOnly) { Write-Host "已清理 build 目录"; exit 0 }

# ---------- 1. 拷贝网页资源到 assets ----------
Write-Host "[1/7] 同步网页资源到 assets ..." -ForegroundColor Cyan
$assets = Join-Path $appDir 'assets'
$wwwDir = Join-Path $assets 'www'
if (Test-Path -LiteralPath $wwwDir) { Remove-Item -LiteralPath $wwwDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $wwwDir | Out-Null

foreach ($f in @('index.html', 'game.js', 'style.css', 'app.css')) {
    $src = Join-Path $webRoot $f
    if (-not (Test-Path -LiteralPath $src)) { Fail "网页源码缺少 $f（应在 $webRoot）" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $wwwDir $f) -Force
}

# 版本号一致性：game.js 里「关于」显示的 APP_VERSION 必须与 Manifest 的 versionName 相同
$appVer = (Select-String -LiteralPath (Join-Path $wwwDir 'game.js') -Pattern "var APP_VERSION = '([^']+)'" |
           Select-Object -First 1).Matches.Groups[1].Value
$manifestVer = (Select-String -LiteralPath (Join-Path $appDir 'AndroidManifest.xml') -Pattern 'android:versionName="([^"]+)"' |
           Select-Object -First 1).Matches.Groups[1].Value
if (-not $appVer) { Fail "game.js 里找不到 APP_VERSION" }
if ($appVer -ne $manifestVer) { Fail "版本号不一致：game.js APP_VERSION=$appVer，AndroidManifest versionName=$manifestVer（两处要一起改）" }
Write-Host "      版本号一致性 OK：$appVer"

# 页面里引用的是 ../Resources/...  → 打包后等价于 http://127.0.0.1:PORT/Resources/...
$resSrc = Join-Path $webRoot 'Resources'
$resDst = Join-Path $assets 'Resources'
if (Test-Path -LiteralPath $resDst) { Remove-Item -LiteralPath $resDst -Recurse -Force }
if (-not (Test-Path -LiteralPath $resSrc)) { Fail "网页源码缺少 Resources 目录" }
Copy-Item -LiteralPath $resSrc -Destination $resDst -Recurse -Force
Write-Host ("      静态资源合计 {0:N1} MB" -f ((Get-ChildItem -LiteralPath $assets -Recurse -File | Measure-Object Length -Sum).Sum / 1MB))

# ---------- 2. aapt2 compile ----------
Write-Host "[2/7] aapt2 compile ..." -ForegroundColor Cyan
$resZip = Join-Path $buildDir 'res.zip'
& $aapt2 compile --dir (Join-Path $appDir 'res') -o $resZip
if ($LASTEXITCODE -ne 0) { Fail "aapt2 compile 失败" }

# ---------- 3. aapt2 link（生成 R.java + 未签名 APK）----------
# 注意：这里刻意不用 -A 让 aapt2 打包 assets —— Windows 下 aapt2 会写出带反斜杠的
# zip 条目名（assets/Resources\board.png），Android AssetManager 按正斜杠查找会全部 404。
# assets 改由第 6 步自己写进 zip，条目名统一为 assets/xxx/yyy。
Write-Host "[3/7] aapt2 link ..." -ForegroundColor Cyan
$unsigned = Join-Path $buildDir 'unsigned.apk'
& $aapt2 link -o $unsigned `
    -I $androidJar `
    --manifest (Join-Path $appDir 'AndroidManifest.xml') `
    --java (Join-Path $buildDir 'gen') `
    --auto-add-overlay `
    --min-sdk-version 21 `
    --target-sdk-version 34 `
    -R $resZip
if ($LASTEXITCODE -ne 0) { Fail "aapt2 link 失败" }

# ---------- 4. javac ----------
Write-Host "[4/7] javac ..." -ForegroundColor Cyan
$sources = @()
$sources += (Get-ChildItem -LiteralPath (Join-Path $appDir 'java') -Recurse -Filter '*.java' | Select-Object -ExpandProperty FullName)
$rJava = Get-ChildItem -LiteralPath (Join-Path $buildDir 'gen') -Recurse -Filter 'R.java' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
if ($rJava) { $sources += $rJava }
if ($sources.Count -eq 0) { Fail "没有找到 java 源码" }

& $javac -encoding UTF-8 -source 8 -target 8 -bootclasspath $androidJar `
    -d (Join-Path $buildDir 'classes') $sources 2>&1 | Where-Object { $_ -notmatch 'source value 8|target value 8|bootstrap class path|obsolete|future release|已过时' }
if ($LASTEXITCODE -ne 0) { Fail "javac 编译失败" }

# ---------- 5. dex ----------
Write-Host "[5/7] d8 生成 classes.dex ..." -ForegroundColor Cyan
$classesJar = Join-Path $buildDir 'classes.jar'
Push-Location -LiteralPath (Join-Path $buildDir 'classes')
& $jarTool cf $classesJar .
Pop-Location
if ($LASTEXITCODE -ne 0) { Fail "jar 打包失败" }

& $java -cp $d8Jar com.android.tools.r8.D8 --release --min-api 21 --lib $androidJar `
    --output (Join-Path $buildDir 'dex') $classesJar
if ($LASTEXITCODE -ne 0) { Fail "d8 失败" }
if (-not (Test-Path -LiteralPath (Join-Path $buildDir 'dex\classes.dex'))) { Fail "未生成 classes.dex" }

# ---------- 6. 自行写入 assets + classes.dex（条目名统一正斜杠）----------
Write-Host "[6/7] 写入 assets/classes.dex 并 zipalign ..." -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
$payload = Join-Path $buildDir 'payload.apk'
Copy-Item -LiteralPath $unsigned -Destination $payload -Force

$storedExt = @('.mp3', '.wav', '.png', '.jpg', '.jpeg')
$assetRoot = (Resolve-Path -LiteralPath $assets).Path
$zip = [System.IO.Compression.ZipFile]::Open($payload, 'Update')
try {
    foreach ($file in (Get-ChildItem -LiteralPath $assetRoot -Recurse -File)) {
        $rel = $file.FullName.Substring($assetRoot.Length + 1).Replace('\', '/')
        $entryName = 'assets/' + $rel
        $level = if ($storedExt -contains $file.Extension.ToLower()) {
            [System.IO.Compression.CompressionLevel]::NoCompression
        } else {
            [System.IO.Compression.CompressionLevel]::Optimal
        }
        $entry = $zip.CreateEntry($entryName, $level)
        $out = $entry.Open()
        $in = [System.IO.File]::OpenRead($file.FullName)
        try { $in.CopyTo($out) } finally { $out.Dispose(); $in.Dispose() }
    }

    $dexPath = Join-Path $buildDir 'dex\classes.dex'
    if (-not (Test-Path -LiteralPath $dexPath)) { Fail "未找到 classes.dex" }
    $entry = $zip.CreateEntry('classes.dex', [System.IO.Compression.CompressionLevel]::Optimal)
    $out = $entry.Open()
    $in = [System.IO.File]::OpenRead($dexPath)
    try { $in.CopyTo($out) } finally { $out.Dispose(); $in.Dispose() }
} finally {
    $zip.Dispose()
}

# 校验：所有条目名不允许出现反斜杠（否则 AssetManager 找不到资源）
$zipCheck = [System.IO.Compression.ZipFile]::OpenRead($payload)
try {
    $badNames = $zipCheck.Entries | Where-Object { $_.FullName.Contains('\') } | Select-Object -ExpandProperty FullName
    $assetCount = ($zipCheck.Entries | Where-Object { $_.FullName -like 'assets/*' }).Count
    $hasIndex   = ($zipCheck.Entries | Where-Object { $_.FullName -eq 'assets/www/index.html' }).Count -eq 1
    $hasCss     = ($zipCheck.Entries | Where-Object { $_.FullName -eq 'assets/www/style.css' }).Count -eq 1
    $hasJs      = ($zipCheck.Entries | Where-Object { $_.FullName -eq 'assets/www/game.js' }).Count -eq 1
    $hasAppCss  = ($zipCheck.Entries | Where-Object { $_.FullName -eq 'assets/www/app.css' }).Count -eq 1
} finally {
    $zipCheck.Dispose()
}
if ($badNames) { Fail ("zip 条目名含反斜杠：" + ($badNames -join ', ')) }
if (-not $hasIndex -or -not $hasCss -or -not $hasJs -or -not $hasAppCss) { Fail "assets/www 下的网页文件没有正确打包" }
if ($assetCount -lt 30) { Fail "assets 条目数量异常：$assetCount" }
Write-Host "      assets 条目：$assetCount（含 www/index.html、www/game.js、www/style.css、www/app.css、Resources）"

$aligned = Join-Path $buildDir 'aligned.apk'
& $zipalign -p -f 4 $payload $aligned
if ($LASTEXITCODE -ne 0) { Fail "zipalign 失败" }

# ---------- 7. 签名 ----------
Write-Host "[7/7] apksigner 签名 ..." -ForegroundColor Cyan
if (-not (Test-Path -LiteralPath $keystore)) { Fail "缺少签名文件：$keystore（先运行 tools\make-keystore.ps1）" }
if (-not (Test-Path -LiteralPath $ksInfo)) { Fail "缺少签名信息：$ksInfo" }
$info = Get-Content -LiteralPath $ksInfo -Raw | ConvertFrom-Json -Depth 5

$outApk = Join-Path $buildDir 'gobang-release.apk'
& $java -jar $apksignerJar sign `
    --ks $keystore --ks-key-alias $info.alias `
    --ks-pass "pass:$($info.storePassword)" --key-pass "pass:$($info.keyPassword)" `
    --min-sdk-version 21 --max-sdk-version 34 `
    --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true `
    --out $outApk $aligned
if ($LASTEXITCODE -ne 0) { Fail "签名失败" }

# ---------- 校验 ----------
Write-Host ""
Write-Host "== 校验 ==" -ForegroundColor Cyan
& $java -jar $apksignerJar verify -v --print-certs $outApk
if ($LASTEXITCODE -ne 0) { Fail "签名校验未通过" }

& $aapt2 dump badging $outApk | Select-Object -First 12

$sizeMb = (Get-Item -LiteralPath $outApk).Length / 1MB
Write-Host ""
Write-Host ("✅ 构建成功：{0}（{1:N1} MB）" -f $outApk, $sizeMb) -ForegroundColor Green
$sha = (Get-FileHash -LiteralPath $outApk -Algorithm SHA256).Hash
Write-Host "SHA256: $sha"

$report = @(
    "APK: $outApk",
    ("Releasing size: {0:N1} MB" -f $sizeMb),
    "SHA256: $sha",
    "Build time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
    "JDK: $javaHome",
    "Platform: $Platform / build-tools $BuildToolsVersion"
)
Set-Content -LiteralPath (Join-Path $buildDir 'build-info.txt') -Value $report -Encoding utf8
