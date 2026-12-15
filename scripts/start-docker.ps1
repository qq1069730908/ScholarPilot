param([switch]$Rebuild)

$ErrorActionPreference = 'Stop'
$scholarPilotRoot = Split-Path $PSScriptRoot -Parent
Push-Location $scholarPilotRoot
try {
    $scholarPilotImage = docker image ls --quiet --filter reference=scholarpilot:local
    if ($LASTEXITCODE -ne 0) {
        throw 'Start Docker Desktop and try again.'
    }
    $scholarPilotBuildMode = if ($Rebuild -or -not $scholarPilotImage) { '--build' } else { '--no-build' }
    docker compose up -d $scholarPilotBuildMode --wait --wait-timeout 120
    if ($LASTEXITCODE -ne 0) {
        throw 'ScholarPilot failed to start. Check Docker Desktop and docker compose logs.'
    }

    $scholarPilotBinding = docker compose port scholarpilot 8765
    if ($LASTEXITCODE -ne 0 -or $scholarPilotBinding -notmatch '^127\.0\.0\.1:(\d+)$') {
        throw 'Could not resolve the ScholarPilot local port.'
    }
    $scholarPilotPort = $Matches[1]
    $scholarPilotUrl = docker compose exec -T scholarpilot python /opt/scholarpilot/scholarpilot.py url $scholarPilotPort
    if ($LASTEXITCODE -ne 0 -or -not $scholarPilotUrl) {
        throw 'Could not open the ScholarPilot Docker WebUI.'
    }
    Start-Process -FilePath ([string]$scholarPilotUrl)
}
finally {
    Pop-Location
}
