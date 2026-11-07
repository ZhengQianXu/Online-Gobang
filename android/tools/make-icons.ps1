# 生成应用图标（棋盘 + 黑白棋子）——无需外部素材，可重复执行
# 用法: pwsh -File tools\make-icons.ps1
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$res  = Join-Path $root 'app\src\main\res'

function New-Icon([int]$size, [bool]$adaptive, [string]$outFile) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g   = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    # 自适应图标：内容只占中间 2/3，外围留给系统裁切
    $content = if ($adaptive) { $size * 0.66 } else { $size }
    $offset  = ($size - $content) / 2

    # 圆角底板
    $r   = $content * 0.16
    $rect = New-Object System.Drawing.RectangleF($offset, $offset, $content, $content)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($rect.X, $rect.Y, $r * 2, $r * 2, 180, 90)
    $path.AddArc($rect.X + $rect.Width - $r * 2, $rect.Y, $r * 2, $r * 2, 270, 90)
    $path.AddArc($rect.X + $rect.Width - $r * 2, $rect.Y + $rect.Height - $r * 2, $r * 2, $r * 2, 0, 90)
    $path.AddArc($rect.X, $rect.Y + $rect.Height - $r * 2, $r * 2, $r * 2, 90, 90)
    $path.CloseFigure()

    $bgBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 200, 150, 96),
        [System.Drawing.Color]::FromArgb(255, 160, 110, 68),
        [single]45.0)
    $g.FillPath($bgBrush, $path)

    # 棋盘网格
    $margin  = $offset + $content * 0.17
    $inner   = $content * 0.66
    $cells   = 4
    $step    = $inner / $cells
    $penW    = [Math]::Max(1.0, $size / 90.0)
    $pen     = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(180, 90, 60, 32), $penW)
    for ($i = 0; $i -le $cells; $i++) {
        $p = $margin + $step * $i
        $g.DrawLine($pen, $p, $margin, $p, $margin + $inner)
        $g.DrawLine($pen, $margin, $p, $margin + $inner, $p)
    }

    # 棋子
    $stoneR = $content * 0.085
    $d = $stoneR * 2
    $p1 = $margin + $step * 1
    $p2 = $margin + $step * 3
    $black = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 24, 26))
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 248, 246, 240))
    $g.FillEllipse($black, $p1 - $stoneR, $p1 - $stoneR, $d, $d)
    $g.FillEllipse($white, $p2 - $stoneR, $p2 - $stoneR, $d, $d)
    $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 0, 0, 0), [Math]::Max(1.0, $size / 110.0))
    $g.DrawEllipse($edge, $p2 - $stoneR, $p2 - $stoneR, $d, $d)

    $bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
}

$legacy = @{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($k in $legacy.Keys) {
    $dir = Join-Path $res "mipmap-$k"
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    New-Icon $legacy[$k] $false (Join-Path $dir 'ic_launcher.png')
}

$fg = @{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }
foreach ($k in $fg.Keys) {
    $dir = Join-Path $res "mipmap-$k"
    New-Icon $fg[$k] $true (Join-Path $dir 'ic_launcher_foreground.png')
}

# 应用商店上传用 512x512
$storeDir = Join-Path $root 'docs'
if (-not (Test-Path -LiteralPath $storeDir)) { New-Item -ItemType Directory -Path $storeDir | Out-Null }
New-Icon 512 $false (Join-Path $storeDir 'icon-512.png')

Write-Output "icons generated"
