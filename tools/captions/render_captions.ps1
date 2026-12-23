param(
    [Parameter(Mandatory = $true)][string]$CaptionsJson,   # array of {id, text, start, end}
    [Parameter(Mandatory = $true)][string]$OutDir,         # where cap_<id>.png files are written
    [int]$FontSize = 64,
    [int]$TabHeight = 14,                                   # orange strip on top of the box
    [int]$CornerRadius = 26,
    [int]$PadX = 34, [int]$PadY = 24,
    [string]$TextColor = "255,255,255",                     # ARGB-ish "R,G,B"
    [string]$BoxColor = "10,10,12",
    [string]$AccentColor = "255,138,0"                      # orange tab (was "138,0" = 2 parts -> rendered dark red)
)
# Renders each caption as a transparent PNG: rounded dark box + accent tab on top + centered text.
# Style: short-form "social media caption" look. Overlay these with ffmpeg overlay + enable.
# Usage: powershell -ExecutionPolicy Bypass -File render_captions.ps1 -CaptionsJson caps.json -OutDir caps\

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $CaptionsJson)) { throw "captions json not found: $CaptionsJson" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function Parse-Color([string]$s) {
    $parts = $s.Split(',')
    return [System.Drawing.Color]::FromArgb([int]$parts[0], [int]$parts[1], [int]$parts[2])
}

$caps = Get-Content $CaptionsJson -Raw | ConvertFrom-Json

$font = New-Object System.Drawing.Font("Arial", $FontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$fmt.Trimming = [System.Drawing.StringTrimming]::None

$r = $CornerRadius
$blackBrush = New-Object System.Drawing.SolidBrush (Parse-Color $BoxColor)
$accentBrush = New-Object System.Drawing.SolidBrush (Parse-Color $AccentColor)
$textBrush = New-Object System.Drawing.SolidBrush (Parse-Color $TextColor)

# one shared surface for measuring text
$measureBmp = New-Object System.Drawing.Bitmap(2000, 600)
$gM = [System.Drawing.Graphics]::FromImage($measureBmp)
$gM.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

function New-RoundRect($x, $y, $w, $h, $rad) {
    $p = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = 2 * $rad
    $p.AddArc($x, $y, $d, $d, 180, 90)
    $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $p.CloseFigure()
    return $p
}

$ok = 0
foreach ($c in $caps) {
    try {
        $size = $gM.MeasureString($c.text, $font)
        $W = [int][Math]::Ceiling($size.Width) + 2 * $PadX
        $H = [int][Math]::Ceiling($size.Height) + 2 * $PadY + $TabHeight

        $bmp = New-Object System.Drawing.Bitmap($W, $H)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

        # rounded dark box
        $boxPath = New-RoundRect 0 0 $W $H $r
        $g.FillPath($blackBrush, $boxPath)

        # accent tab: top strip clipped to the box's rounded top corners
        $g.SetClip($boxPath)
        $g.FillRectangle($accentBrush, 0, 0, $W, $TabHeight)
        $g.ResetClip()

        # text, centered in the box below the tab
        $textRect = New-Object System.Drawing.RectangleF(0, $TabHeight, $W, ($H - $TabHeight))
        $g.DrawString($c.text, $font, $textBrush, $textRect, $fmt)

        $outPath = Join-Path $OutDir ("cap_{0}.png" -f $c.id)
        $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
        $g.Dispose(); $bmp.Dispose()
        $ok++
    } catch {
        Write-Output ("FAIL cap_{0}: {1}" -f $c.id, $_.Exception.Message)
    }
}
$gM.Dispose(); $measureBmp.Dispose()
Write-Output "DONE ok=$ok / $($caps.Count) -> $OutDir"