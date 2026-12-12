<#
.SYNOPSIS
    End-to-end Windows release build orchestrator for RJ Auto Metadata.
.DESCRIPTION
    1. Builds and typechecks the Electron TypeScript shell.
    2. Regenerates THIRD_PARTY_LICENSES.md and optionally runs full verification checks.
    3. Bundles the Python FastAPI backend with PyInstaller (--onedir, console=True) into
       backend/dist/rj-auto-metadata-backend/ (zero ExifTool/Ghostscript/FFmpeg/GTK3 bundled).
    4. Builds the Windows NSIS installer (dist/setup.exe) and Portable executable via electron-builder.
    5. Audits dist/win-unpacked/ for forbidden external tools or secrets and builds releases/v<version>.zip.
.EXAMPLE
    .\scripts\build.ps1
    .\scripts\build.ps1 -Clean
    .\scripts\build.ps1 -SkipTests
#>
[CmdletBinding()]
param(
    [switch]$SkipTests,
    [switch]$SkipBackendBundle,
    [switch]$SkipElectronPackage,
    [switch]$Clean
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BackendDir = Join-Path $RepoRoot 'backend'
$ElectronDir = Join-Path $RepoRoot 'electron'
$VenvPython = Join-Path $RepoRoot '.venv\Scripts\python.exe'
$BackendDistRoot = Join-Path $BackendDir 'dist'
$BackendDistDir = Join-Path $BackendDistRoot 'rj-auto-metadata-backend'
$BackendWorkDir = Join-Path $BackendDir 'build\pyinstaller'
$BackendExePath = Join-Path $BackendDistDir 'rj-auto-metadata-backend.exe'
$DistOut = Join-Path $RepoRoot 'dist'
$ReleasesOut = Join-Path $RepoRoot 'releases'

$RootPkg = Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json
$AppVersion = ([string]$RootPkg.version).Trim()
if (-not $AppVersion) {
    Write-Error "Root package.json is missing a valid 'version' field."
    exit 1
}

Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

try {
    $Host.UI.RawUI.WindowTitle = "RJ Auto Metadata v$AppVersion - Build Pipeline"
} catch {}

Write-Host "=========================================" -ForegroundColor Green
Write-Host "  RJ Auto Metadata v$AppVersion Build" -ForegroundColor Green
Write-Host "=========================================" -ForegroundColor Green
Write-Host "Repo Root: $RepoRoot" -ForegroundColor Gray

if ($Clean) {
    Write-Host "`n[CLEAN] Removing previous build outputs..." -ForegroundColor Yellow
    foreach ($dir in @(
        (Join-Path $BackendDir 'build'),
        (Join-Path $BackendDir 'dist'),
        (Join-Path $ElectronDir 'dist'),
        $DistOut,
        (Join-Path $RepoRoot 'dist-electron')
    )) {
        if (Test-Path $dir) {
            Remove-Item -Path $dir -Recurse -Force
        }
    }
}

Write-Host "`n[1/5] Verifying version manifests, generating THIRD_PARTY_LICENSES.md, and building Electron shell..." -ForegroundColor Cyan
if (Test-Path $VenvPython) {
    & $VenvPython (Join-Path $RepoRoot 'scripts\sync_version.py') --check
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $VenvPython (Join-Path $RepoRoot 'scripts\generate_licenses.py')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& pnpm --filter @rj-auto-metadata/electron run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

& pnpm --filter @rj-auto-metadata/electron run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $SkipTests) {
    Write-Host "`n[2/5] Running verification suite (scripts/check.ps1)..." -ForegroundColor Cyan
    & (Join-Path $RepoRoot 'scripts\check.ps1')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host "`n[2/5] Skipping automated checks (-SkipTests)." -ForegroundColor Yellow
}

if (-not $SkipBackendBundle) {
    Write-Host "`n[3/5] Bundling Python backend (--onedir, console) with PyInstaller..." -ForegroundColor Cyan
    if (-not (Test-Path $VenvPython)) {
        Write-Error "Python virtual environment not found at $VenvPython."
        exit 1
    }

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $VenvPython -m PyInstaller --version 2>$null | Out-Null
    $pyInstallerCheck = $LASTEXITCODE
    $ErrorActionPreference = $prevPref

    if ($pyInstallerCheck -ne 0) {
        Write-Error "PyInstaller is not installed in .venv. Install via: uv pip install --python .venv\Scripts\python.exe pyinstaller"
        exit 1
    }

    if (Test-Path $BackendDistDir) {
        Remove-Item -Recurse -Force $BackendDistDir
    }
    New-Item -ItemType Directory -Force -Path $BackendDistRoot, $BackendWorkDir | Out-Null

    $manifestDataArg = "$(Join-Path $RepoRoot 'backend\app\data');app\data"

    & $VenvPython -m PyInstaller `
        --noconfirm `
        --clean `
        --onedir `
        --console `
        --name rj-auto-metadata-backend `
        --paths backend `
        --distpath $BackendDistRoot `
        --workpath $BackendWorkDir `
        --specpath $BackendWorkDir `
        --add-data $manifestDataArg `
        --collect-submodules app `
        --collect-all resvg_py `
        --collect-data certifi `
        --copy-metadata rj-auto-metadata-backend `
        --hidden-import app.main `
        --hidden-import uvicorn.logging `
        --hidden-import uvicorn.loops.auto `
        --hidden-import uvicorn.loops.asyncio `
        --hidden-import uvicorn.protocols.http.auto `
        --hidden-import uvicorn.protocols.http.h11_impl `
        --hidden-import uvicorn.protocols.websockets.auto `
        --hidden-import uvicorn.protocols.websockets.websockets_impl `
        --hidden-import uvicorn.lifespan.on `
        --exclude-module pytest `
        --exclude-module ruff `
        --exclude-module tkinter `
        backend/run.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if (-not (Test-Path $BackendExePath)) {
        Write-Error "Expected PyInstaller --onedir executable missing at $BackendExePath."
        exit 1
    }
    Write-Host "      Backend bundle built at $BackendExePath" -ForegroundColor Gray
} else {
    Write-Host "`n[3/5] Skipping PyInstaller backend bundle (-SkipBackendBundle)." -ForegroundColor Yellow
}

if (-not $SkipElectronPackage) {
    Write-Host "`n[4/5] Packaging Electron desktop application (NSIS + Portable)..." -ForegroundColor Cyan
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & pnpm --filter @rj-auto-metadata/electron exec electron-builder --version 2>$null | Out-Null
    $ebCheck = $LASTEXITCODE
    $ErrorActionPreference = $prevPref

    if ($ebCheck -ne 0) {
        Write-Error "electron-builder is not installed in @rj-auto-metadata/electron."
        exit 1
    }

    if (-not (Test-Path $BackendExePath)) {
        Write-Error "Packaged backend executable missing at $BackendExePath. Run without -SkipBackendBundle first."
        exit 1
    }

    Push-Location $ElectronDir
    try {
        & pnpm run pack
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }

    Write-Host "`n[5/5] Auditing dist/win-unpacked/ and creating releases/v$AppVersion.zip..." -ForegroundColor Cyan
    $WinUnpacked = Join-Path $DistOut 'win-unpacked'
    if (-not (Test-Path $WinUnpacked)) {
        Write-Error "Expected unpacked Electron build directory missing at $WinUnpacked."
        exit 1
    }
    $forbiddenRegex = '(?i)(exiftool\.exe|gswin\d+c?\.exe|ffmpeg\.exe|ffprobe\.exe|libgtk|firebase_config\.py|rjmetadata_config\.json|\.sqlite3$)'
    $violations = Get-ChildItem -Path $WinUnpacked -Recurse -File | Where-Object {
        $_.Name -match $forbiddenRegex -or $_.Name -eq '.env'
    }
    if ($violations) {
        $names = ($violations | ForEach-Object { $_.FullName }) -join "`n"
        Write-Error "Packaging safety audit failed; forbidden binary or secret found in win-unpacked:`n$names"
        exit 1
    }
    $PackagedExe = Join-Path $WinUnpacked 'RJ Auto Metadata.exe'
    & node (Join-Path $RepoRoot 'scripts\verify_electron_fuses.mjs') $PackagedExe
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $BuiltInstaller = Join-Path $DistOut 'rj-auto-metadata-installer.exe'
    $SetupExe = Join-Path $DistOut 'setup.exe'
    if (Test-Path $BuiltInstaller) {
        if (Test-Path $SetupExe) { Remove-Item -Path $SetupExe -Force }
        Move-Item -Path $BuiltInstaller -Destination $SetupExe -Force
    }
    $BuiltBlockmap = Join-Path $DistOut 'rj-auto-metadata-installer.exe.blockmap'
    if (Test-Path $BuiltBlockmap) {
        Remove-Item -Path $BuiltBlockmap -Force
    }
    if (-not (Test-Path $SetupExe)) {
        Write-Error "Expected NSIS installer missing at $SetupExe."
        exit 1
    }

    if (-not (Test-Path $ReleasesOut)) {
        New-Item -ItemType Directory -Path $ReleasesOut -Force | Out-Null
    }
    $ZipStage = Join-Path $DistOut '_zip_stage'
    $ZipPath = Join-Path $ReleasesOut "v$AppVersion.zip"
    if (Test-Path $ZipStage) { Remove-Item -Path $ZipStage -Recurse -Force }
    if (Test-Path $ZipPath) { Remove-Item -Path $ZipPath -Force }
    New-Item -ItemType Directory -Path $ZipStage -Force | Out-Null

    try {
        Copy-Item -Path $SetupExe -Destination (Join-Path $ZipStage 'setup.exe') -Force
        foreach ($extraFile in @('README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_LICENSES.md', 'SC.url', 'SUPPORT ME.url')) {
            $srcPath = Join-Path $RepoRoot $extraFile
            if (-not (Test-Path $srcPath)) {
                Write-Error "Required release archive file missing: $srcPath"
                exit 1
            }
            Copy-Item -Path $srcPath -Destination (Join-Path $ZipStage $extraFile) -Force
        }

        Compress-Archive -Path (Join-Path $ZipStage '*') -DestinationPath $ZipPath -CompressionLevel Optimal -Force
        Write-Host "      Release ZIP archive created at: $ZipPath" -ForegroundColor Gray
    } finally {
        if (Test-Path $ZipStage) { Remove-Item -Path $ZipStage -Recurse -Force }
    }

    Write-Host "`n[BUILD] Outputs in dist/:" -ForegroundColor Green
    if (Test-Path $DistOut) {
        Get-ChildItem -Path $DistOut -File | Format-Table Name, @{Name='SizeMB';Expression={[math]::Round($_.Length / 1MB, 2)}} -AutoSize
    }
    Write-Host "[BUILD] Archives in releases/:" -ForegroundColor Green
    if (Test-Path $ReleasesOut) {
        Get-ChildItem -Path $ReleasesOut -File | Format-Table Name, @{Name='SizeMB';Expression={[math]::Round($_.Length / 1MB, 2)}} -AutoSize
    }
} else {
    Write-Host "`n[4/5] & [5/5] Skipping electron-builder packaging and ZIP archive (-SkipElectronPackage)." -ForegroundColor Yellow
}

Write-Host "`nRJ Auto Metadata v$AppVersion build pipeline completed cleanly." -ForegroundColor Green
exit 0
