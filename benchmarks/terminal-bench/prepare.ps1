# Run from PowerShell in the checkout that owns the current build.
param([switch]$SkipBuild, [switch]$Baseline)
$ErrorActionPreference = 'Stop'
Push-Location (Resolve-Path (Join-Path $PSScriptRoot '../..'))
try {
    $packageManager = (Get-Content -Raw -Encoding utf8 package.json | ConvertFrom-Json).packageManager
    if ("pnpm@$(pnpm --version)" -ne $packageManager) { throw "Expected $packageManager" }
    if (-not $SkipBuild) {
        pnpm --filter @sortedyuan/maybecode run build
        if ($LASTEXITCODE) { throw 'MaybeCode build failed' }
    }
    $id = [guid]::NewGuid().ToString('N')
    $build = ".test-output/terminal-bench/builds/$id"
    $packs = (New-Item -ItemType Directory -Path "$build/packs" -Force).FullName
    pnpm --filter-prod '@sortedyuan/maybecode...' pack --pack-destination $packs --json > "$build/packed.json"
    if ($LASTEXITCODE) { throw 'Packing the local dependency graph failed' }
    $distro = if ($env:MAY_TB_DISTRO) { $env:MAY_TB_DISTRO } else { 'Ubuntu-22.04' }
    wsl.exe -d $distro --exec bash -lc 'exec bash benchmarks/terminal-bench/install.sh "$1"' may $id
    if ($LASTEXITCODE) { throw 'Linux runtime assembly failed' }
    node benchmarks/terminal-bench/record-build.mjs $id
    if ($LASTEXITCODE) { throw 'Build manifest failed' }
    if ($Baseline) {
        Set-Content -LiteralPath '.test-output/terminal-bench/baseline' -Value $id -Encoding ascii
    }
} finally {
    Pop-Location
}
