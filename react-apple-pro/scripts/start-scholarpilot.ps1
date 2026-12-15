param([switch]$Rebuild, [switch]$Check)
$ErrorActionPreference = 'Stop'
$spFrontendRoot = Split-Path $PSScriptRoot -Parent
$spProjectRoot = Split-Path $spFrontendRoot -Parent
$spPython = Join-Path $spProjectRoot '.venv\Scripts\python.exe'
$spGateway = Join-Path $spProjectRoot '.venv\Scripts\nanobot.exe'
$spConfig = Join-Path $spProjectRoot 'research-data\config.json'
$spVite = Join-Path $spFrontendRoot 'node_modules\vite\bin\vite.js'
$spIndex = Join-Path $spFrontendRoot 'dist\index.html'
$spBundledFrontend = Join-Path $spProjectRoot 'vendor\nanobot\nanobot\web\dist'
if (!(Test-Path -LiteralPath $spPython) -or !(Test-Path -LiteralPath $spGateway)) {
    throw 'Install the Python environment and dependencies as described in README.md.'
}
if (!(Test-Path -LiteralPath $spConfig)) {
    & $spPython (Join-Path $spProjectRoot 'scripts\init_local.py')
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the local workbench.' }
}

Push-Location $spFrontendRoot
try {
    if (!(Test-Path -LiteralPath $spVite)) {
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed.' }
    }
    $spSourceTime = (Get-ChildItem -LiteralPath (Join-Path $spFrontendRoot 'src') -Recurse -File |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
    if ($Rebuild -or !(Test-Path -LiteralPath $spIndex) -or $spSourceTime -gt (Get-Item -LiteralPath $spIndex).LastWriteTime) {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    }
    New-Item -ItemType Directory -Path $spBundledFrontend -Force | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $spFrontendRoot 'dist') |
        Where-Object Name -ne 'index.html' |
        Copy-Item -Destination $spBundledFrontend -Recurse -Force
    Copy-Item -LiteralPath $spIndex -Destination (Join-Path $spBundledFrontend 'index.html') -Force
    $spCompressedFile = [System.IO.File]::Create((Join-Path $spBundledFrontend 'index.html.gz'))
    $spCompressedStream = [System.IO.Compression.GZipStream]::new($spCompressedFile, [System.IO.Compression.CompressionMode]::Compress)
    try {
        $spIndexBytes = [System.IO.File]::ReadAllBytes($spIndex)
        $spCompressedStream.Write($spIndexBytes, 0, $spIndexBytes.Length)
    }
    finally {
        $spCompressedStream.Dispose()
        $spCompressedFile.Dispose()
    }
    if (!@(Get-NetTCPConnection -State Listen -LocalPort 8765 -ErrorAction SilentlyContinue).Count) {
        & $spGateway webui --detach --no-open -y -c $spConfig | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'The research gateway could not be started.' }
    }
    $spOpenOptions = @()
    if ($Check) { $spOpenOptions += '--check' }
    & $spPython (Join-Path $PSScriptRoot 'open_frontend.py') @spOpenOptions
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify or open the ScholarPilot frontend.' }
}
finally { Pop-Location }
