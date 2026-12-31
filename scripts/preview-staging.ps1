# Run in Windows PowerShell (or invoked automatically from scripts/preview-staging.sh on WSL).
# Incrementally stages canonical WSL checkouts into a persistent cache so
# node_modules and Cargo incremental artifacts stay warm, then opens the REAL
# native Windows Tauri Desktop window (WebView2 + ConPTY terminal) backed
# by the staging nubols-frontend UI and staging nubols-agent runtime.
[CmdletBinding()]
param(
    [string]$Distro = 'Ubuntu',
    [string]$DesktopRepo = '/home/jorge/nubols-desktop',
    [string]$UiRepo = '/home/jorge/nubols-frontend',
    [string]$AgentRepo = '/home/jorge/nubols-agent',
    [string]$StageDirectory = "$env:LOCALAPPDATA\NebulaBuildCache\preview-stage",
    [string]$CargoCache = "$env:LOCALAPPDATA\NebulaBuildCache\preview-target",
    [int]$Jobs = [Environment]::ProcessorCount,
    [switch]$RebuildRuntime,
    [switch]$Build,
    [switch]$Clean
)
$ErrorActionPreference = 'Stop'

if ($Build) {
    $args = @('-Distro', $Distro, '-DesktopRepo', $DesktopRepo, '-AgentRepo', $AgentRepo, '-SkipWslImage')
    if ($Clean) { $args += '-Clean' }
    if (!$RebuildRuntime) {
        & wsl.exe -d $Distro -- test -x "$AgentRepo/nubols"
        if ($LASTEXITCODE -eq 0) { $args += '-SkipRuntimeBuild' }
    }
    & (Join-Path $PSScriptRoot 'bundle-windows.ps1') @args
    exit $LASTEXITCODE
}

$bun = (Get-Command bun.exe -ErrorAction Stop).Source
Get-Command cargo.exe -ErrorAction Stop | Out-Null

& wsl.exe -d $Distro -- test -x "$AgentRepo/nubols"
if ($RebuildRuntime -or $LASTEXITCODE -ne 0) {
    Write-Output "Building staging runtime in WSL ($AgentRepo)..."
    & wsl.exe -d $Distro -- make -C $AgentRepo -j2 nubols
    if ($LASTEXITCODE -ne 0) { throw 'Agent build failed.' }
}
# The runtime for running without WSL.
& wsl.exe -d $Distro -- test -x "$AgentRepo/nubols.exe"
if ($RebuildRuntime -or $LASTEXITCODE -ne 0) {
    Write-Output "Building the Windows runtime ($AgentRepo)..."
    & wsl.exe -d $Distro -- bash "$AgentRepo/scripts/build-windows.sh"
    if ($LASTEXITCODE -ne 0) { throw 'Windows Agent build failed.' }
}

function Sync-WslRepo {
    param([string]$WslPath, [string]$Dest)
    $files = & wsl.exe -d $Distro -- git -C $WslPath ls-files --cached --others --exclude-standard
    if ($LASTEXITCODE -ne 0) { throw "Cannot list files in $WslPath" }
    $unc = "\\wsl.localhost\$Distro" + $WslPath.Replace('/', '\')
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    $wanted = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $copied = 0
    foreach ($file in $files) {
        $target = [IO.Path]::GetFullPath((Join-Path $Dest $file))
        if (!$target.StartsWith($Dest + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid path: $file" }
        $src = Get-Item -LiteralPath (Join-Path $unc $file) -ErrorAction SilentlyContinue
        if (!$src -or $src.PSIsContainer) { continue }
        [void]$wanted.Add($target)
        $existing = Get-Item -LiteralPath $target -ErrorAction SilentlyContinue
        if ($existing -and $existing.Length -eq $src.Length -and $existing.LastWriteTimeUtc -eq $src.LastWriteTimeUtc) { continue }
        New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
        Copy-Item -LiteralPath $src.FullName -Destination $target -Force
        $copied++
    }
    $skip = @('node_modules', 'dist', 'gen', '.git', 'target')
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($Dest)
    while ($pending.Count -gt 0) {
        $dir = $pending.Pop()
        foreach ($child in [IO.Directory]::EnumerateDirectories($dir)) {
            if ($skip -notcontains [IO.Path]::GetFileName($child)) { $pending.Push($child) }
        }
        foreach ($file in @([IO.Directory]::GetFiles($dir))) {
            if (!$wanted.Contains($file)) { Remove-Item -LiteralPath $file -Force }
        }
    }
    Write-Output "Staged $copied changed file(s) from $WslPath -> $Dest"
}

$stage = [IO.Path]::GetFullPath($StageDirectory)
if ($Clean -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
$desktopStage = Join-Path $stage 'nubols-desktop'
$uiStage = Join-Path $stage 'nubols-frontend'
$agentStage = Join-Path $stage 'nubols-agent'

Sync-WslRepo -WslPath $DesktopRepo -Dest $desktopStage
Sync-WslRepo -WslPath $UiRepo -Dest $uiStage

New-Item -ItemType Directory -Path $agentStage -Force | Out-Null
$agentSrc = "\\wsl.localhost\$Distro" + $AgentRepo.Replace('/', '\') + '\nubols'
$agentDst = Join-Path $agentStage 'nubols'
Copy-Item -LiteralPath $agentSrc -Destination $agentDst -Force
Copy-Item -LiteralPath "$agentSrc.exe" -Destination "$agentDst.exe" -Force

$desktopBranch = (& wsl.exe -d $Distro -- git -C $DesktopRepo rev-parse --abbrev-ref HEAD).Trim()
$uiBranch = (& wsl.exe -d $Distro -- git -C $UiRepo rev-parse --abbrev-ref HEAD).Trim()
$agentBranch = (& wsl.exe -d $Distro -- git -C $AgentRepo rev-parse --abbrev-ref HEAD).Trim()
Write-Output "Staging preview (Windows native WebView2):"
Write-Output "  Desktop: $desktopStage ($desktopBranch)"
Write-Output "  UI:      $uiStage ($uiBranch)"
Write-Output "  Runtime: $agentDst ($agentBranch)"

$env:NUBOLS_UI_SOURCE = $uiStage
$env:NUBOLS_DESKTOP_RUNTIME = $agentDst
$env:NUBOLS_DESKTOP_WINDOWS_RUNTIME = "$agentDst.exe"
$env:CARGO_TARGET_DIR = [IO.Path]::GetFullPath($CargoCache)
$env:CARGO_BUILD_JOBS = [string][Math]::Max(1, $Jobs)

Push-Location $uiStage
try {
    if (!(Test-Path -LiteralPath (Join-Path $uiStage 'node_modules'))) {
        & $bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw 'bun install failed in staged frontend repo.' }
    }
} finally {
    Pop-Location
}

Push-Location $desktopStage
try {
    if (!(Test-Path -LiteralPath (Join-Path $desktopStage 'node_modules'))) {
        & $bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw 'bun install failed in staged desktop repo.' }
    }
    # Dev preview uses NUBOLS_DESKTOP_RUNTIME directly and does not need the
    # packaged WSL rootfs tarball or bundled notices just to launch tauri dev.
    $devConfig = Join-Path $stage 'tauri-preview.conf.json'
    '{"bundle":{"active":false,"resources":null}}' | Set-Content -LiteralPath $devConfig -Encoding ASCII
    $env:TAURI_CONFIG = $null
    & $bun run desktop:dev:ui -- --config $devConfig
} finally {
    Pop-Location
}
