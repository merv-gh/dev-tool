param([ValidateSet("up","connect","init","token","smoke","bench")][string]$Mode = "up", [string]$SshAlias,
      [string]$SourceHome, [string]$Pc, [string]$PairedHome = "$env:LOCALAPPDATA\dev-tool\paired")
$ErrorActionPreference = 'Stop'
if ($Mode -eq "connect") {
    if ($SourceHome) { $SourceHome = (Resolve-Path -LiteralPath $SourceHome).Path }
    $PairedHome = [System.IO.Path]::GetFullPath($PairedHome)
}
Push-Location $PSScriptRoot
try {
    $bin = ".\dt.exe"
    if (-not (Test-Path $bin)) {
        & cargo build --locked --manifest-path native/Cargo.toml --bins
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        $bin = ".\native\target\debug\dt.exe"
    }
    if ($Mode -eq "connect") {
        if ($SourceHome -or $Pc) {
            if (-not ($SourceHome -and $Pc)) { throw "Use -SourceHome and -Pc user@host together for first setup." }
            & node native/connect.cjs $PairedHome $SourceHome $Pc
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        $sshConfig = Join-Path $PairedHome "ssh.config"
        if (-not (Test-Path -LiteralPath $sshConfig -PathType Leaf)) { throw "First use requires -SourceHome and -Pc user@host." }
        $oldHome, $oldConfig = $env:DT_HOME, $env:DT_SSH_CONFIG
        try {
            $env:DT_HOME = $PairedHome
            $env:DT_SSH_CONFIG = $sshConfig
            & $bin up
        } finally {
            $env:DT_HOME = $oldHome
            $env:DT_SSH_CONFIG = $oldConfig
        }
    }
    elseif ($Mode -eq "smoke") { & node native/smoke.cjs }
    elseif ($Mode -eq "bench") { & node native/smoke.cjs --bench }
    elseif ($Mode -eq "init") { & $bin init $SshAlias }
    else { & $bin $Mode }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
