<#
.SYNOPSIS
    Development startup script for RJ Auto Metadata.
.DESCRIPTION
    Starts the FastAPI backend via backend/run.py with a shared RJ_BRIDGE_TOKEN,
    verifies /health and authenticated /api/settings, and launches the Electron
    desktop shell against the Zero-Build Vanilla ESM UI.
    Guarantees graceful shutdown + taskkill /T /F teardown in its finally block.
.EXAMPLE
    .\scripts\dev.ps1
    .\scripts\dev.ps1 -SmokeTest
#>
[CmdletBinding()]
param(
    [int]$Port = 8765,
    [switch]$SmokeTest
)

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

try {
    $Host.UI.RawUI.WindowTitle = 'RJ Auto Metadata - Dev Runner'
} catch {}

$pythonExe = Join-Path $RepoRoot '.venv\Scripts\python.exe'
$backendEntry = Join-Path $RepoRoot 'backend\run.py'

if (-not (Test-Path $pythonExe)) {
    Write-Error "Python virtual environment not found at $pythonExe. Create .venv and install backend deps first."
    exit 1
}
if (-not (Test-Path $backendEntry)) {
    Write-Error "Backend entrypoint not found at $backendEntry."
    exit 1
}

Write-Host "=========================================" -ForegroundColor Green
Write-Host "   Starting RJ Auto Metadata Dev Runner  " -ForegroundColor Green
Write-Host "=========================================" -ForegroundColor Green
Write-Host "Repo Root: $RepoRoot" -ForegroundColor Gray

if (-not $env:RJ_BRIDGE_TOKEN) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    $env:RJ_BRIDGE_TOKEN = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

$env:RJ_BRIDGE_HOST = '127.0.0.1'
$env:RJ_BRIDGE_PORT = "$Port"
if (-not $env:RJ_META_BRIDGE_URL) {
    $env:RJ_META_BRIDGE_URL = "http://127.0.0.1:$Port"
}
$env:PYTHONUTF8 = '1'
$env:PYTHONUNBUFFERED = '1'

$clearedStale = $false
$repoPattern = [regex]::Escape($RepoRoot)
$listeningPids = @()
try {
    $listeningPids = @(
        Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique |
            Where-Object { $_ -gt 0 }
    )
} catch {}
foreach ($procId in $listeningPids) {
    $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
    $cmdLine = if ($procInfo) { [string]$procInfo.CommandLine } else { '' }
    $procName = if ($procInfo) { [string]$procInfo.Name } else { 'unknown' }
    $isRjBackend = $false
    if ($procInfo -and $cmdLine) {
        if (
            $cmdLine -match '(?i)rj-auto-metadata-backend' -or
            ($cmdLine -match '(?i)backend[\\/]run\.py' -and ($cmdLine -match $repoPattern -or $cmdLine -match '(?i)RJ_Auto_Metadata')) -or
            ($cmdLine -match '(?i)\buvicorn\b' -and $cmdLine -match '(?i)app\.main' -and $cmdLine -match $repoPattern)
        ) {
            $isRjBackend = $true
        }
    }
    if (-not $isRjBackend) {
        Write-Error "Port $Port is already in use by non-RJ process PID $procId ($procName): $cmdLine. Free port $Port or pass -Port <port>."
        exit 1
    }
    & taskkill /PID $procId /T /F 2>$null | Out-Null
    $clearedStale = $true
}
if ($clearedStale) {
    Start-Sleep -Milliseconds 250
}

Write-Host "[1/2] Starting FastAPI Backend (backend/run.py on 127.0.0.1:$Port)..." -ForegroundColor Cyan
$backendProc = Start-Process -FilePath $pythonExe `
    -ArgumentList $backendEntry `
    -WorkingDirectory $RepoRoot `
    -PassThru `
    -NoNewWindow

$exitCode = 0

try {
    $healthUrl = "http://127.0.0.1:$Port/health"
    $settingsUrl = "http://127.0.0.1:$Port/api/settings"
    $backendReady = $false

    for ($i = 0; $i -lt 40; $i++) {
        if ($backendProc.HasExited) {
            throw "Backend process exited prematurely with code $($backendProc.ExitCode)."
        }
        try {
            $res = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($res.StatusCode -eq 200) {
                $backendReady = $true
                break
            }
        } catch {
            Start-Sleep -Milliseconds 300
        }
    }

    if (-not $backendReady) {
        throw "Backend health check timed out at $healthUrl."
    }

    $authRes = Invoke-WebRequest -Uri $settingsUrl `
        -Headers @{ 'X-Bridge-Token' = $env:RJ_BRIDGE_TOKEN } `
        -UseBasicParsing `
        -TimeoutSec 3 `
        -ErrorAction Stop

    if ($authRes.StatusCode -ne 200) {
        throw "Authenticated /api/settings probe returned HTTP $($authRes.StatusCode)."
    }

    Write-Host "      Backend online at http://127.0.0.1:$Port (/health 200, /api/settings 200)." -ForegroundColor Gray

    if ($SmokeTest) {
        Write-Host "[SMOKE_OK] Shared RJ_BRIDGE_TOKEN verified; skipping Electron GUI launch." -ForegroundColor Green
    } else {
        Write-Host "[2/2] Launching Electron Shell (Zero-Build Vanilla ESM)..." -ForegroundColor Cyan
        & pnpm --filter @rj-auto-metadata/electron dev
        if ($LASTEXITCODE -ne 0) {
            $exitCode = $LASTEXITCODE
        }
    }
} catch {
    Write-Error $_
    $exitCode = 1
} finally {
    Write-Host "`nStopping RJ Auto Metadata FastAPI process tree..." -ForegroundColor Cyan
    $shutdownUrl = "http://127.0.0.1:$Port/api/system/shutdown"
    try {
        Invoke-WebRequest -Uri $shutdownUrl `
            -Method Post `
            -Headers @{ 'X-Bridge-Token' = $env:RJ_BRIDGE_TOKEN } `
            -UseBasicParsing `
            -TimeoutSec 3 `
            -ErrorAction SilentlyContinue | Out-Null
    } catch {}

    Start-Sleep -Milliseconds 400

    if ($backendProc -and -not $backendProc.HasExited) {
        & taskkill /PID $backendProc.Id /T /F 2>$null | Out-Null
    }
}

exit $exitCode
