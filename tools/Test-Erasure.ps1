# PowerShell 5.1+ on a local Docker Desktop Linux engine. No project URL or key arguments.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Push-Location -LiteralPath $PSScriptRoot
try {
    foreach ($name in @('docker','node','npm.cmd','curl.exe')) {
        if (-not (Get-Command $name -CommandType Application -ErrorAction SilentlyContinue)) {
            throw "Missing $name"
        }
    }
    if ($env:DOCKER_HOST -or $env:CV_ADMIN_KEY -or $env:CV_CONFIG_FILE -or $env:CV_LEDGER_KEY -or
        $env:CV_ISOLATED_REF -or $env:PGPASSWORD -or $env:DATABASE_URL) {
        throw 'Use a clean PowerShell session without DB or operator credentials.'
    }
    $endpoint = docker context inspect --format '{{.Endpoints.docker.Host}}'
    if ($LASTEXITCODE -ne 0 -or $endpoint -notlike 'npipe://*') { throw 'Use a local Docker Desktop context.' }
    $kind = docker info --format '{{.OSType}}'
    if ($LASTEXITCODE -ne 0 -or $kind -ne 'linux') { throw 'Switch Docker Desktop to Linux containers.' }
    node -e "if (+process.versions.node.split('.')[0] < 22) process.exit(1)"
    if ($LASTEXITCODE -ne 0) { throw 'Use Node 22 or later.' }
    npm.cmd ci --ignore-scripts --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'Dependency check failed.' }
    node .\lab.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Lab incomplete. Check the last stage and local containers.' }
    Write-Output 'PASS isolated PR20 lab'
} finally {
    Pop-Location
}
