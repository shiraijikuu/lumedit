# ==========================================================================
# LumEdit - test artifact cleanup (safe, local only)
# Deletes ONLY throwaway test output produced during AI/real-machine testing:
#   * E:\lumedit-dist, -ai, -ai2, -ai3, -ai4   (reproducible test packages)
#   * %TEMP%\sam2probe                          (model probes + model copies)
#   * %TEMP%\ai-*.js, cdp-eval*.mjs, esam-web*  (test scripts)
#   * downloaded/copied TEST models in the data dir models\ folder
# Does NOT touch:
#   * E:\codex\lumedit source, node_modules, build\ai-models (bundled models)
#   * release\ official installers
#   * presets / projects / settings
# Final installers are produced again later with:  npm run dist
# Run: right-click this file -> Run with PowerShell, or:
#   powershell -ExecutionPolicy Bypass -File .\scripts\cleanup-test-artifacts.ps1
# ==========================================================================

$ErrorActionPreference = 'SilentlyContinue'

function SizeOf($p) {
  if (Test-Path $p) { (Get-ChildItem $p -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum } else { 0 }
}

Write-Host '=== LumEdit test-artifact cleanup ===' -ForegroundColor Cyan
Get-Process LumEdit -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1

$before = 0

# Fast delete for folders with many small files (Electron unpacked dirs):
# mirror an empty folder over the target, then remove the empty shell.
$empty = Join-Path $env:TEMP ('empty-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $empty -Force | Out-Null

$dirs = @(
  'E:\lumedit-dist',
  'E:\lumedit-dist-ai',
  'E:\lumedit-dist-ai2',
  'E:\lumedit-dist-ai3',
  'E:\lumedit-dist-ai4',
  (Join-Path $env:TEMP 'sam2probe')
)

foreach ($d in $dirs) {
  if (Test-Path $d) {
    $before += SizeOf $d
    Write-Host ("removing dir  {0} ({1:N0} MB)" -f $d, ((SizeOf $d)/1MB))
    robocopy $empty $d /mir /r:0 /w:0 /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
    cmd /c rmdir /s /q "`"$d`""
    if (Test-Path $d) { Write-Host "  WARNING: some files locked, skipped:" $d -ForegroundColor Yellow }
  }
}
Remove-Item $empty -Recurse -Force

# Test models copied/downloaded into the data directory (bundled ESAM is NOT here).
$md = Join-Path $env:LOCALAPPDATA 'LumEdit\LumEditData\models'
if (Test-Path $md) {
  Get-ChildItem $md -File -Force | Where-Object { $_.Name -match '\.onnx$|^index\.json$' } | ForEach-Object {
    $before += $_.Length
    Write-Host ("removing model {0} ({1:N0} MB)" -f $_.Name, ($_.Length/1MB))
    Remove-Item $_.FullName -Force
  }
}

# Scattered test scripts in TEMP.
Get-ChildItem $env:TEMP -File -Force | Where-Object { $_.Name -match '^(ai-|cdp-eval|esam-web)' } | ForEach-Object {
  Remove-Item $_.FullName -Force
}

Write-Host ''
Write-Host ("Freed about {0:N1} GB" -f ($before/1GB)) -ForegroundColor Green
Write-Host 'Kept: E:\codex\lumedit (source + bundled models) and release\ installers.'
Write-Host ''
Write-Host 'Optional, NOT deleted by default:'
Write-Host '  - release\ old installers (0.1.0-0.6.0, ~1.28 GB)'
Write-Host '  - %APPDATA%\LumEdit / lumedit / Electron Chromium cache (~86 MB)'
Write-Host 'Edit this script to enable those sections if you want them gone too.'
Write-Host ''
Read-Host 'Press Enter to close'
