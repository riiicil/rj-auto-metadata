<#
.SYNOPSIS
    Single-Window Desktop Launcher for RJ Auto Metadata.
.DESCRIPTION
    Launches the Electron desktop shell in the foreground. Electron loads the
    Zero-Build Vanilla ESM UI via app://rjam/index.html and automatically spawns
    and tears down the local FastAPI backend bridge cleanly on exit.
.EXAMPLE
    .\scripts\app.ps1
#>

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

try {
    $Host.UI.RawUI.WindowTitle = 'RJ Auto Metadata - App Launcher'
} catch {}

$pythonExe = Join-Path $RepoRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $pythonExe)) {
    Write-Error "Python virtual environment not found at $pythonExe. Create .venv before launching."
    exit 1
}
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    Write-Error 'pnpm executable was not found in PATH.'
    exit 1
}

Write-Host "=========================================" -ForegroundColor Green
Write-Host "    RJ Auto Metadata Desktop Launcher    " -ForegroundColor Green
Write-Host "=========================================" -ForegroundColor Green
Write-Host "Repo Root: $RepoRoot" -ForegroundColor Gray
Write-Host ""
Write-Host "Launching RJ Auto Metadata Electron Shell..." -ForegroundColor Cyan
Write-Host "(Zero-build Vanilla ESM + Electron-managed FastAPI bridge)" -ForegroundColor Gray
Write-Host "-----------------------------------------" -ForegroundColor Green

$exitCode = 0
try {
    & pnpm --filter @rj-auto-metadata/electron dev
    if ($LASTEXITCODE -ne 0) {
        $exitCode = $LASTEXITCODE
    }
} finally {
    Write-Host "`nRJ Auto Metadata launcher exited cleanly." -ForegroundColor Green
}

exit $exitCode
