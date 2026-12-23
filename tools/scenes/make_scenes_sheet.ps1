param(
    [Parameter(Mandatory = $true)][string]$Video,
    [string]$Out = "",
    [int]$Tiles = 16,
    [string]$Mode = "auto",
    [double]$SceneThreshold = 0.25,
    [double]$Interval = 2.0,
    [string]$Font = "C:\Windows\Fonts\arialbd.ttf",
    [switch]$Small                     # 135px tiles instead of 270px: ~4x fewer pixels, cheap to read
)
# Makes a contact sheet ("scenes sheet") of a video:
#   mode=scene    -> one frame per shot change (scene detection)
#   mode=interval -> one frame every $Interval seconds
#   mode=auto     -> try scene first; if < 6 frames (single-shot clip), fall back to interval
# Every tile is stamped with its timestamp, then tiled into a 4-column grid.
# Usage: powershell -ExecutionPolicy Bypass -File make_scenes_sheet.ps1 -Video path\to.mp4 -Out sheet.png

$ErrorActionPreference = "Continue"   # ffmpeg writes a banner to stderr; never treat it as a fatal error
if (-not (Test-Path $Video)) { throw "video not found: $Video" }

$base = [System.IO.Path]::GetFileNameWithoutExtension($Video)
$work = Join-Path (Split-Path $Video -Parent) ($base + "_frames")
if ($Out -eq "") { $Out = Join-Path (Split-Path $Video -Parent) ($base + "_sheet.png") }
New-Item -ItemType Directory -Force -Path $work | Out-Null
Remove-Item "$work\*" -Force -ErrorAction SilentlyContinue

function Get-Times($logPath) {
    return (Get-Content $logPath | Select-String "pts_time:" | ForEach-Object { [double]($_ -replace '.*pts_time:([0-9.]+).*', '$1') })
}

function Run-Ffmpeg([string[]]$argsList, [string]$Log = "") {
    # merges stderr into stdout so the startup banner never trips ErrorActionPreference;
    # when $Log is given, everything (incl. showinfo) goes to the file instead
    if ($Log -ne "") {
        & ffmpeg @argsList 2>&1 | Out-File -FilePath $Log -Encoding utf8
    } else {
        & ffmpeg @argsList 2>&1 | Out-Null
    }
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed (exit $LASTEXITCODE): $($argsList -join ' ')" }
}

# --- pass 1: scene detection ---
$times = @()
if ($Mode -eq "scene" -or $Mode -eq "auto") {
    Run-Ffmpeg @("-y", "-i", $Video, "-vf", ("select='eq(n\,0)+gt(scene\," + $SceneThreshold + ")',showinfo"), "-fps_mode", "vfr", "-start_number", "0", "$work\f_%02d.png") -Log "$work\scene.log"
    $times = Get-Times "$work\scene.log"
    if ($times.Count -lt 6 -and $Mode -eq "auto") {
        Write-Output ("scene detection found only " + $times.Count + " cut(s) -> single-shot clip, falling back to interval sampling")
        Remove-Item "$work\f_*" -Force -ErrorAction SilentlyContinue
        $times = @()
    }
}

# --- pass 2: interval sampling (if needed) ---
if ($times.Count -lt 6) {
    $dur = [double](ffprobe -v error -show_entries format=duration -of csv=p=0 $Video)
    $autoInterval = [math]::Round($dur / $Tiles, 3)
    Write-Output ("auto interval = " + $autoInterval + "s (duration " + $dur + "s / " + $Tiles + " tiles)")
    Run-Ffmpeg @("-y", "-i", $Video, "-vf", ("fps=1/" + $autoInterval + ",showinfo"), "-fps_mode", "vfr", "-start_number", "0", "$work\f_%02d.png") -Log "$work\interval.log"
    $times = Get-Times "$work\interval.log"
}

$n = $times.Count
Write-Output ("frames extracted: " + $n)
if ($n -eq 0) { throw "no frames extracted - check the video path" }

# --- stamp timestamps ---
# NOTE: this ffmpeg build requires the fontfile path to use an escaped colon inside
# single quotes ('C\:/Windows/Fonts/arialbd.ttf') - a plain colon breaks the parser
# even when quoted. Convert ":" -> "\:" for the filter string.
$fontEscaped = "'" + ($Font -replace ':', '\:') + "'"
$fs = if ($Small) { 144 } else { 72 }      # bigger font for small tiles so labels stay legible
$bw = if ($Small) { 34 } else { 18 }
$xy = if ($Small) { 52 } else { 28 }
for ($i = 0; $i -lt $n; $i++) {
    $label = "{0:N1}s" -f $times[$i]
    Run-Ffmpeg @("-y", "-i", "$work\f_$('{0:D2}' -f $i).png", "-vf", ("drawtext=fontfile=" + $fontEscaped + ":text='" + $label + "':fontsize=${fs}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=${bw}:x=${xy}:y=${xy}"), "$work\s_$('{0:D2}' -f $i).png")
}

# --- tile into a 4-column grid (pad with cloned last frame if short) ---
$cols = 4
$rows = [math]::Ceiling($n / $cols)
$pad = $rows * $cols - $n
$tw = if ($Small) { 135 } else { 270 }
$vf = "scale=${tw}:-2"
if ($pad -gt 0) { $vf += ",tpad=stop_mode=clone:stop_duration=$pad" }
$vf += ",tile=$($cols)x$($rows)"
Run-Ffmpeg @("-y", "-framerate", "1", "-start_number", "0", "-i", "$work\s_%02d.png", "-vf", $vf, "-frames:v", "1", $Out)

Remove-Item "$work\*" -Force -ErrorAction SilentlyContinue

Write-Output ("SHEET: " + $Out)
Write-Output ("TIMES: " + (($times | ForEach-Object { "{0:N1}" -f $_ }) -join ", "))