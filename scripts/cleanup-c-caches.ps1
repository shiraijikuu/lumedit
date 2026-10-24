# ==========================================================================
# LumEdit + camera-watermark - C-drive cache cleanup (safe, local only)
# Deletes ONLY reproducible caches. Does NOT delete:
#   * source code, node_modules, release\ installers
#   * installed programs (uninstall via Windows "Apps & features")
#   * %USERPROFILE%\.cache\codex-runtimes  (the AI tooling runtime)
#   * pnpm store (other projects may use it)
#   * your presets / projects / documents
# Electron/npm caches are re-downloaded automatically on next build/install.
# Run:  powershell -ExecutionPolicy Bypass -File .\scripts\cleanup-c-caches.ps1
# ==========================================================================

$ErrorActionPreference = 'SilentlyContinue'
function Sz($p){ if(Test-Path $p){ (Get-ChildItem $p -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum } else { 0 } }

Write-Host '=== C-drive cache cleanup (LumEdit / camera-watermark) ===' -ForegroundColor Cyan
Get-Process LumEdit,'camera-watermark',electron -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1

$before = 0
function Remove-Tree($p, $label){
  if (Test-Path $p) {
    $s = Sz $p
    Write-Host ("removing {0,8:N1} MB  {1}" -f ($s/1MB), $label)
    Remove-Item $p -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $p) {
      # fallback for stubborn folders with many files
      $empty = Join-Path $env:TEMP ('empty-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $empty -Force | Out-Null
      robocopy $empty $p /mir /r:0 /w:0 /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
      cmd /c rmdir /s /q "`"$p`""
      Remove-Item $empty -Recurse -Force -ErrorAction SilentlyContinue
    }
    return $s
  }
  return 0
}

$L = $env:LOCALAPPDATA
$R = $env:APPDATA

# 1) Electron build caches (re-downloaded on next package build)
$before += Remove-Tree (Join-Path $L 'electron\Cache') 'electron\Cache'
$before += Remove-Tree (Join-Path $L 'electron-builder\cache') 'electron-builder\cache'

# 2) electron-updater downloaded installers
$before += Remove-Tree (Join-Path $L 'lumedit-updater') 'lumedit-updater'
$before += Remove-Tree (Join-Path $L 'camera-watermark-updater') 'camera-watermark-updater'

# 3) Chromium / dev profiles (these contain almost only cache here)
$before += Remove-Tree (Join-Path $R 'lumedit') 'Roaming\lumedit (chromium cache)'
$before += Remove-Tree (Join-Path $R 'lumedit-probe') 'Roaming\lumedit-probe (test leftover)'
$before += Remove-Tree (Join-Path $R 'lumedit-probe2') 'Roaming\lumedit-probe2 (test leftover)'
$before += Remove-Tree (Join-Path $R 'Electron') 'Roaming\Electron (dev profile)'

# 4) camera-watermark: only Chromium cache subfolders, keep Preferences/Local State
$cw = Join-Path $R 'camera-watermark'
foreach ($sub in 'Cache','Code Cache','GPUCache','DawnGraphiteCache','DawnWebGPUCache','blob_storage','Network','Service Worker') {
  $before += Remove-Tree (Join-Path $cw $sub) ("camera-watermark\" + $sub)
}

# 5) Empty leftover install shell if it holds no program
$prog = Join-Path $L 'Programs\lumedit'
if ((Test-Path $prog) -and -not (Get-ChildItem $prog -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.exe$' })) {
  $before += Remove-Tree $prog 'empty Programs\lumedit shell'
}

# 6) npm download cache (official command; both projects use npm)
Write-Host 'cleaning npm cache ...'
$npmBefore = Sz (Join-Path $L 'npm-cache')
cmd /c "npm cache clean --force 2>nul"
$npmAfter = Sz (Join-Path $L 'npm-cache')
$before += ($npmBefore - $npmAfter)
if ($npmAfter -gt 0) { Write-Host ("  npm cache still holds {0:N1} MB (locked/in-use entries are normal)" -f ($npmAfter/1MB)) -ForegroundColor Yellow }

Write-Host ''
Write-Host ("Freed about {0:N1} MB (~{1:N2} GB)" -f ($before/1MB), ($before/1GB)) -ForegroundColor Green
Write-Host 'NOT touched: codex-runtimes, pnpm store, source, node_modules, release installers, presets/projects.'
Write-Host ''
Read-Host 'Press Enter to close'
