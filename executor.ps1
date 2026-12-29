param([ValidateSet("up","connect","init","token","smoke","bench","build","doctor")][string]$Mode = "up", [string]$SshAlias,
      [string]$SourceHome, [string]$Pc, [string]$PairedHome = "$env:LOCALAPPDATA\dev-tool\paired",
      [ValidateSet("auto","cargo","docker","pc")][string]$Builder = "auto",
      [switch]$UsePcSemantic, [switch]$UseLaptopModels, [string]$ModelEnv,
      [switch]$UseEnabledTools, [switch]$UseStarterTools, [string]$WebUIEnvs,
      [switch]$ExecutorNetwork, [string]$VpnInterface, [string]$VpnRanges, [string]$VpnEnv)
$ErrorActionPreference = 'Stop'
$PairedHome = [System.IO.Path]::GetFullPath($PairedHome)
if (($UsePcSemantic -or $UseLaptopModels -or $ModelEnv -or $UseEnabledTools -or $UseStarterTools -or $WebUIEnvs -or $ExecutorNetwork -or $VpnInterface -or $VpnRanges -or $VpnEnv) -and $Mode -ne "connect") {
    throw "Use connect for WebUI model and tool options."
}
if ($UseEnabledTools -and $UseStarterTools) { throw "Choose one WebUI tool policy." }
if ($ExecutorNetwork -and ($VpnInterface -or $VpnRanges)) { throw "Choose executor routing or an interface and ranges." }
if (!$ExecutorNetwork -and ($VpnInterface -or $VpnRanges -or $VpnEnv) -and !($VpnInterface -and $VpnRanges)) {
    throw "Provide both -VpnInterface and -VpnRanges."
}
if ($Mode -eq "connect") {
    if ($SourceHome) { $SourceHome = (Resolve-Path -LiteralPath $SourceHome).Path }
    if ($SourceHome -and -not $Pc -and -not (Test-Path -LiteralPath (Join-Path $PairedHome "ssh.config") -PathType Leaf)) { throw "Use -SourceHome and -Pc user@host together for first setup." }
    if ($Pc -and -not $SourceHome -and $Builder -ne "pc") { throw "Use connect without import arguments after first setup." }
}
$sshConfig = Join-Path $PairedHome "ssh.config"
if ($Mode -eq "doctor") {
    if (-not (Test-Path -LiteralPath $sshConfig -PathType Leaf)) { throw "Missing paired ssh.config." }
    Write-Output "Testing SSH from this laptop without creating forwards..."
    & ssh -F $sshConfig -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o ForwardAgent=no -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 dt-lab 'echo SSH-connected; systemctl --user is-active dt-worker.service; curl -sS --max-time 4 --fail http://127.0.0.1:3000/health; echo; curl -sS --max-time 5 -o /dev/null -w "MCP-HTTP-%{http_code}" http://127.0.0.1:14000/mcp'
    if ($LASTEXITCODE -eq 255) { throw "SSH failed before a working session. Check laptop to PC LAN access with the VPN connected, host key and login." }
    if ($LASTEXITCODE -ne 0) { throw "PC reachable. Check whether the executor is running and the reverse tunnel responds." }
    Write-Output " A 401 or 403 is expected for this unauthenticated MCP check."
    exit 0
}
$oldProfile = $env:DT_BUILD_PROFILE
Push-Location $PSScriptRoot
try {
    $bin = ".\dt.exe"
    if (-not (Test-Path $bin -PathType Leaf)) {
        if ($Builder -eq "auto") {
            if (Get-Command cargo -CommandType Application -ErrorAction SilentlyContinue) { $Builder = "cargo" }
            else { $Builder = "docker" }
        }
        if ($Builder -eq "cargo") {
            & cargo build --locked --manifest-path native/Cargo.toml --bins
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
            $env:DT_BUILD_PROFILE = "debug"
        } else {
            $address = if ($Pc) { $Pc } else { "-" }
            $profileName = & node native/windows-build.cjs $Builder.ToLowerInvariant() $address $sshConfig
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
            if ($profileName -cnotmatch '^docker-win-[a-f0-9]{24}$') { throw "Invalid build result." }
            $env:DT_BUILD_PROFILE = $profileName
        }
        $bin = ".\native\target\$env:DT_BUILD_PROFILE\dt.exe"
    }
    if ($Mode -eq "build") {
        Write-Output (Resolve-Path -LiteralPath $bin).Path
        exit 0
    } elseif ($Mode -eq "connect") {
        if ($SourceHome -and -not $Pc) {
            & node native/connect.cjs --gradle-home $PairedHome $SourceHome
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        } elseif ($SourceHome) {
            & node native/connect.cjs $PairedHome $SourceHome $Pc
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        if (-not (Test-Path -LiteralPath $sshConfig -PathType Leaf)) { throw "First use requires -SourceHome and -Pc user@host." }
        if ($WebUIEnvs) {
            & node native/connect.cjs --webui-envs $PairedHome $WebUIEnvs
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        if ($UseLaptopModels -or $ModelEnv) {
            & node native/model-setup.cjs $PairedHome $ModelEnv
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        if ($UseEnabledTools -or $UseStarterTools) {
            $policy = if ($UseEnabledTools) { "enabled" } else { "starter" }
            & node native/connect.cjs --webui-tools $PairedHome $policy
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        if ($UsePcSemantic) {
            & node native/connect.cjs --pc-semantic $PairedHome
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        if ($ExecutorNetwork) {
            & node native/connect.cjs --executor-network $PairedHome $VpnEnv
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        } elseif ($VpnInterface) {
            & node native/connect.cjs --laptop-network $PairedHome $VpnInterface $VpnRanges $VpnEnv
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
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
    $env:DT_BUILD_PROFILE = $oldProfile
    Pop-Location
}
