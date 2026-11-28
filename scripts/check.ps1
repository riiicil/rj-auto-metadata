<#
.SYNOPSIS
    Unified verification runner for RJ Auto Metadata (TypeScript, Frontend, Backend, Ruff, Git hygiene).
.EXAMPLE
    .\scripts\check.ps1
#>

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

$pytestExe = Join-Path $RepoRoot '.venv\Scripts\pytest.exe'
$ruffExe = Join-Path $RepoRoot '.venv\Scripts\ruff.exe'
if (-not (Test-Path $pytestExe)) {
    Write-Error "pytest not found at $pytestExe."
    exit 1
}
if (-not (Test-Path $ruffExe)) {
    Write-Error "ruff not found at $ruffExe."
    exit 1
}

Write-Host '[1/6] Electron TypeScript typecheck...' -ForegroundColor Cyan
& pnpm --filter @rj-auto-metadata/electron run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[2/6] Electron TypeScript build...' -ForegroundColor Cyan
& pnpm --filter @rj-auto-metadata/electron run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[3/6] Offline frontend node --test suites...' -ForegroundColor Cyan
& node --test tests/frontend/*.test.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[4/6] Backend pytest suite...' -ForegroundColor Cyan
& $pytestExe -c backend/pyproject.toml tests/backend/ -v
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[5/6] Ruff lint check...' -ForegroundColor Cyan
& $ruffExe check --config backend/pyproject.toml backend/ tests/backend/
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[6/6] Git tracked-ignored safety check...' -ForegroundColor Cyan
$ignored = & git ls-files -i -c --exclude-standard
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($ignored) {
    Write-Error "Tracked files match .gitignore patterns: $ignored"
    exit 1
}

Write-Host '[CHECK_OK] All verification checks passed cleanly.' -ForegroundColor Green
exit 0
