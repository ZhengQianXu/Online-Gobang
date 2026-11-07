# 生成 release 签名密钥（只需执行一次；已存在则跳过，避免覆盖导致后续版本无法升级）
# 用法： pwsh -File tools\make-keystore.ps1 [-Force]
param(
    [switch]$Force,
    [string]$Alias = "gobang",
    [string]$StorePassword = "GobangRelease2026",
    [string]$KeyPassword = "GobangRelease2026",
    [string]$DistinguishedName = "CN=dazhe, OU=App, O=dazhe, L=Zhenjiang, ST=Jiangsu, C=CN"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$signingDir = Join-Path $root 'signing'
$keystore = Join-Path $signingDir 'gobang-release.jks'
$infoFile = Join-Path $signingDir 'keystore-info.json'

New-Item -ItemType Directory -Force -Path $signingDir | Out-Null

if ((Test-Path -LiteralPath $keystore) -and (-not $Force)) {
    Write-Host "签名文件已存在，跳过生成：$keystore"
    exit 0
}

# 找 keytool
$keytool = $null
$candidates = @()
if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
$candidates += (Get-ChildItem -Path "$env:ProgramFiles\Java\jdk-*","$env:ProgramFiles\Eclipse Adoptium\jdk-*","$env:ProgramFiles\JetBrains\*\jbr" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -ExpandProperty FullName)
foreach ($c in $candidates) {
    $kt = Join-Path $c 'bin\keytool.exe'
    if (Test-Path -LiteralPath $kt) { $keytool = $kt; break }
}
if (-not $keytool) { throw "找不到 keytool.exe，请先安装 JDK 并设置 JAVA_HOME" }

if (Test-Path -LiteralPath $keystore) { Remove-Item -LiteralPath $keystore -Force }

& $keytool -genkeypair -v -keystore $keystore -alias $Alias `
    -keyalg RSA -keysize 2048 -validity 10000 `
    -storetype PKCS12 `
    -storepass $StorePassword -keypass $KeyPassword `
    -dname $DistinguishedName
if ($LASTEXITCODE -ne 0) { throw "keytool 生成密钥失败" }

$payload = [ordered]@{
    keystore   = "signing/gobang-release.jks"
    storeType  = "PKCS12"
    alias      = $Alias
    storePassword = $StorePassword
    keyPassword   = $KeyPassword
    validityDays  = 10000
    dname      = $DistinguishedName
    created    = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    note       = "这是发布用的签名密钥，丢失后无法覆盖升级，请务必备份（含密码）。"
}
$payload | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $infoFile -Encoding utf8

& $keytool -list -keystore $keystore -storepass $StorePassword | Out-String
Write-Host "✅ 已生成签名密钥：$keystore"
Write-Host "   签名信息：$infoFile"
