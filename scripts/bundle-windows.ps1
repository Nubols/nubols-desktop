# Run in Windows PowerShell; canonical sources stay in WSL.
[CmdletBinding()]
param(
    [string]$Distro = 'Ubuntu',
    [string]$DesktopRepo = '/home/jorge/nubols-desktop',
    [string]$AgentRepo = '/home/jorge/nubols-agent',
    [string]$OutputDirectory = "$env:USERPROFILE\Downloads\Nubols",
    [string]$CargoCache = "$env:LOCALAPPDATA\NebulaBuildCache\target",
    # Kept between builds so node_modules and Cargo's incremental state survive.
    [string]$StageDirectory = "$env:LOCALAPPDATA\NebulaBuildCache\stage",
    [int]$Jobs = [Environment]::ProcessorCount,
    [switch]$Clean,
    [switch]$SkipRuntimeBuild,
    [switch]$SkipWslImage
)
$ErrorActionPreference = 'Stop'
$bun = (Get-Command bun.exe -ErrorAction Stop).Source
Get-Command cargo.exe -ErrorAction Stop | Out-Null
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$visualStudio = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$visualStudio) { throw 'Visual Studio x64 C++ tools are required.' }
if (!$SkipRuntimeBuild) {
    & wsl.exe -d $Distro -- make -C $AgentRepo -j2 nubols
    if ($LASTEXITCODE -ne 0) { throw 'Agent build failed.' }
    & wsl.exe -d $Distro -- bash "$AgentRepo/scripts/build-windows.sh"
    if ($LASTEXITCODE -ne 0) { throw 'Windows Agent build failed.' }
}
# Nubols' own WSL image (imported by the app on first launch and after updates).
if (!$SkipWslImage) {
    & wsl.exe -d $Distro -- sh "$DesktopRepo/scripts/build-wsl-image.sh"
    if ($LASTEXITCODE -ne 0) { throw 'WSL image build failed (Docker is required in the build distro).' }
}
$files = & wsl.exe -d $Distro -- git -C $DesktopRepo ls-files --cached --others --exclude-standard
if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate frontend source files.' }
# A fixed staging path: a new path each run would reinstall node_modules and
# make Cargo rebuild Tauri. -Clean starts from scratch.
$stage = [IO.Path]::GetFullPath($StageDirectory)
if ([IO.Path]::GetFileName($stage) -ne 'stage') { throw 'StageDirectory must be a folder named stage.' }
if ($Clean -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
$source = Join-Path $stage 'nubols-desktop'
$unc = "\\wsl.localhost\$Distro" + $DesktopRepo.Replace('/', '\')
$keys = @('NUBOLS_BUILD_SOURCE', 'NUBOLS_BUN', 'NUBOLS_VCVARS', 'CARGO_TARGET_DIR', 'CARGO_BUILD_JOBS')
$saved = @{}
foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
try {
    New-Item -ItemType Directory -Path $source -Force | Out-Null
    # Copy only new or changed files, and drop staged files Git no longer lists
    # (node_modules and dist are build output and stay).
    $wanted = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $copied = 0
    foreach ($file in $files) {
        $destination = [IO.Path]::GetFullPath((Join-Path $source $file))
        if (!$destination.StartsWith($source + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid source path: $file" }
        $original = Get-Item -LiteralPath (Join-Path $unc $file) -ErrorAction SilentlyContinue
        if (!$original -or $original.PSIsContainer) { continue }
        [void]$wanted.Add($destination)
        $existing = Get-Item -LiteralPath $destination -ErrorAction SilentlyContinue
        if ($existing -and $existing.Length -eq $original.Length -and $existing.LastWriteTimeUtc -eq $original.LastWriteTimeUtc) { continue }
        New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($destination)) -Force | Out-Null
        Copy-Item -LiteralPath $original.FullName -Destination $destination -Force
        $copied++
    }
    # Walk the stage without descending into build output.
    $skip = @('node_modules', 'dist', 'gen', '.git')
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($source)
    while ($pending.Count -gt 0) {
        $directory = $pending.Pop()
        foreach ($child in [IO.Directory]::EnumerateDirectories($directory)) {
            if ($skip -notcontains [IO.Path]::GetFileName($child)) { $pending.Push($child) }
        }
        foreach ($file in @([IO.Directory]::GetFiles($directory))) {
            if (!$wanted.Contains($file) -and $file -notmatch '\\release\\wsl\\nubols-rootfs\.') { Remove-Item -LiteralPath $file -Force }
        }
    }
    Write-Output "Staged $copied changed file(s) in $source"
    # The built image is git-ignored, so copy it into the staged source explicitly.
    $wslStage = Join-Path $source 'release\wsl'
    New-Item -ItemType Directory -Path $wslStage -Force | Out-Null
    foreach ($name in @('nubols-rootfs.tar.gz', 'nubols-rootfs.version')) {
        $built = Join-Path $unc ('release\wsl\' + $name)
        if (!(Test-Path -LiteralPath $built -PathType Leaf)) { throw "Missing WSL image file: $name (run without -SkipWslImage)" }
        $target = Join-Path $wslStage $name
        $existing = Get-Item -LiteralPath $target -ErrorAction SilentlyContinue
        $item = Get-Item -LiteralPath $built
        if (!$existing -or $existing.Length -ne $item.Length -or $existing.LastWriteTimeUtc -ne $item.LastWriteTimeUtc) {
            Copy-Item -LiteralPath $built -Destination $target -Force
        }
    }
    $agentStage = Join-Path $stage 'nubols-agent'
    New-Item -ItemType Directory -Path $agentStage -Force | Out-Null
    $agentBinary = "\\wsl.localhost\$Distro" + $AgentRepo.Replace('/', '\') + '\nubols'
    Copy-Item -LiteralPath $agentBinary -Destination (Join-Path $agentStage 'nubols')
    # For running without WSL.
    Copy-Item -LiteralPath "$agentBinary.exe" -Destination (Join-Path $agentStage 'nubols.exe')
    $runtimeMetadata = & wsl.exe -d $Distro -- "$AgentRepo/nubols" --version
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect bundled runtime metadata.' }
    [IO.File]::WriteAllText((Join-Path $agentStage 'runtime-version.json'), ($runtimeMetadata -join "`n"), [Text.UTF8Encoding]::new($false))
    # Preserve the pinned Agent's license and dependency notices on Windows too.
    $notices = Join-Path $agentStage 'notices'
    New-Item -ItemType Directory -Path $notices -Force | Out-Null
    $agentUnc = "\\wsl.localhost\$Distro" + $AgentRepo.Replace('/', '\')
    $noticeFiles = @('LICENSE', 'THIRD_PARTY_NOTICES.md')
    $licensesRoot = Join-Path $agentUnc 'licenses'
    foreach ($item in Get-ChildItem -LiteralPath $licensesRoot -File -Recurse) {
        $noticeFiles += 'licenses\' + $item.FullName.Substring($licensesRoot.Length + 1)
    }
    foreach ($name in $noticeFiles) {
        $target = Join-Path $notices $name
        New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $agentUnc $name) -Destination $target -Force
    }
    foreach ($item in Get-ChildItem -LiteralPath $notices -File -Recurse) {
        if ($noticeFiles -notcontains $item.FullName.Substring($notices.Length + 1)) {
            throw 'Stale Agent notices in stage; choose a fresh StageDirectory.'
        }
    }
    $config = Get-Content -LiteralPath (Join-Path $source 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
    $version = $config.version
    $output = Join-Path ([IO.Path]::GetFullPath($OutputDirectory)) ($version + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $output | Out-Null
    $env:NUBOLS_BUILD_SOURCE = $source
    $env:NUBOLS_BUN = $bun
    $env:NUBOLS_VCVARS = Join-Path $visualStudio 'VC\Auxiliary\Build\vcvars64.bat'
    $env:CARGO_TARGET_DIR = [IO.Path]::GetFullPath($CargoCache)
    $env:CARGO_BUILD_JOBS = [string][Math]::Max(1, $Jobs)
    $buildScript = Join-Path $stage 'build.cmd'
    @'
@echo off
call "%NUBOLS_VCVARS%" >nul
if errorlevel 1 exit /b 1
pushd "%NUBOLS_BUILD_SOURCE%"
call "%NUBOLS_BUN%" install --frozen-lockfile
if errorlevel 1 exit /b 2
call "%NUBOLS_BUN%" scripts/verify-release.ts ../nubols-agent/runtime-version.json ../nubols-agent/nubols ../nubols-agent/nubols.exe
if errorlevel 1 exit /b 4
call "%NUBOLS_BUN%" run desktop:build
if errorlevel 1 exit /b 3
popd
'@ | Set-Content -LiteralPath $buildScript -Encoding ASCII
    $started = Get-Date
    & $env:COMSPEC /d /c "`"$buildScript`""
    if ($LASTEXITCODE -ne 0) { throw "Desktop build failed ($LASTEXITCODE)" }
    $release = Join-Path $env:CARGO_TARGET_DIR 'release'
    $installer = Get-ChildItem -LiteralPath (Join-Path $release 'bundle\nsis') -Filter '*setup.exe' |
        Where-Object { $_.LastWriteTime -ge $started.AddSeconds(-2) } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (!$installer) { throw 'No fresh NSIS installer was produced.' }
    Copy-Item -LiteralPath $installer.FullName -Destination $output
    $portable = Join-Path $output 'Nubols-portable'
    New-Item -ItemType Directory -Path (Join-Path $portable 'runtime') -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $release 'nubols-desktop.exe') -Destination (Join-Path $portable 'Nubols.exe')
    Copy-Item -LiteralPath (Join-Path $agentStage 'nubols') -Destination (Join-Path $portable 'runtime\nubols')
    Copy-Item -LiteralPath (Join-Path $agentStage 'nubols.exe') -Destination (Join-Path $portable 'runtime\nubols.exe')
    New-Item -ItemType Directory -Path (Join-Path $portable 'runtime\notices') -Force | Out-Null
    Copy-Item -LiteralPath $notices -Destination (Join-Path $portable 'runtime\notices\nubols-agent') -Recurse
    $agentVersion = & wsl.exe -d $Distro -- "$AgentRepo/nubols" --version
    if ($LASTEXITCODE -ne 0) { throw 'Cannot record bundled runtime version.' }
    $agentVersion | Set-Content -LiteralPath (Join-Path $portable 'runtime-version.json') -Encoding UTF8
    'Requires Windows x64 and WebView2. WSL is optional. Run Nubols.exe; all releases share %USERPROFILE%\NubolsWorkspace.' |
        Set-Content -LiteralPath (Join-Path $portable 'README.txt') -Encoding UTF8
    Compress-Archive -LiteralPath $portable -DestinationPath (Join-Path $output "Nubols-$version-windows-x64-portable.zip")
    Get-ChildItem -LiteralPath $output -File | ForEach-Object {
        $hash = Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256
        "$($hash.Hash.ToLowerInvariant())  $($_.Name)"
    } | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS') -Encoding ASCII
    Write-Output "Desktop bundles: $output"
} finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
}
