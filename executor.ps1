param([ValidateSet("up","connect","init","token","smoke","bench","build","doctor","test","sync")][string]$Mode = "up", [string]$SshAlias,
      [string]$SourceHome, [string]$Pc, [string]$Project = ".", [string]$Env, [string[]]$BuildArgs, [string]$PairedHome = "$env:LOCALAPPDATA\dev-tool\paired",
      [ValidateSet("auto","cargo","docker","pc")][string]$Builder = "auto",
      [switch]$UsePcSemantic, [switch]$UseLaptopModels, [string]$ModelEnv,
      [switch]$UseEnabledTools, [switch]$UseStarterTools, [string]$WebUIEnvs,
      [switch]$ExecutorNetwork, [string]$VpnInterface, [string]$VpnRanges, [string]$VpnEnv)
$ErrorActionPreference = 'Stop'
$PairedHome = [System.IO.Path]::GetFullPath($PairedHome)
# Use the original application home. -PairedHome remains an explicit
# compatibility path for older, manually customized installations.
$direct = !$PSBoundParameters.ContainsKey("PairedHome")
$sessionArgs = @()
$sessionScript = Join-Path $PSScriptRoot "native/session.cjs"
if ($direct -and (!$PSBoundParameters.ContainsKey("Mode") -or $Mode -eq "connect")) {
    if ($SourceHome) { $sessionArgs += @("source", (Resolve-Path -LiteralPath $SourceHome).Path) }
    if ($Pc) { $sessionArgs += @("pc", $Pc) }
    if ($Builder -ne "auto") { $sessionArgs += @("builder", $Builder) }
    if ($UsePcSemantic) { $sessionArgs += "semantic" }
    if ($UseLaptopModels) { $sessionArgs += "models" }
    if ($ModelEnv) { $sessionArgs += @("modelEnv", $ModelEnv) }
    if ($UseEnabledTools) { $sessionArgs += @("tools", "enabled") }
    if ($UseStarterTools) { $sessionArgs += @("tools", "starter") }
    if ($WebUIEnvs) { $sessionArgs += @("envs", $WebUIEnvs) }
    if ($ExecutorNetwork) { $sessionArgs += "network" }
    if ($VpnEnv) { $sessionArgs += @("vpnEnv", $VpnEnv) }
    if ($VpnInterface) { $sessionArgs += @("vpnInterface", $VpnInterface) }
    if ($VpnRanges) { $sessionArgs += @("ranges", $VpnRanges) }
    $selection = & node $sessionScript --resolve @sessionArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $selection = $selection | ConvertFrom-Json
    if ($selection.pc) {
        $Mode = "connect"
        $Pc = $selection.pc
        if ($Builder -eq "auto" -and $selection.builder) { $Builder = $selection.builder }
    } elseif ($Mode -eq "connect") { throw "First connection needs -SourceHome and -Pc user@host." }
} elseif (!$PSBoundParameters.ContainsKey('Mode')) {
    if ($Pc) { $Mode = "connect" }
    elseif (Test-Path -LiteralPath (Join-Path $PairedHome "ssh.config") -PathType Leaf) {
        if ($SourceHome) {
            $link = Join-Path $PairedHome "source-home"
            $folder = (Resolve-Path -LiteralPath $SourceHome).Path
            if (!(Test-Path -LiteralPath $link -PathType Leaf) -or (Get-Content -LiteralPath $link -Raw -Encoding UTF8).Trim() -ne $folder) {
                throw "Another or older pairing exists. Use connect -SourceHome to link this folder explicitly, or up -SourceHome to run locally."
            }
            $SourceHome = $null
        }
        $Mode = "connect"
    }
}
if ($Mode -eq "up" -and $SourceHome) {
    $SourceHome = (Resolve-Path -LiteralPath $SourceHome).Path
    if (!(Test-Path -LiteralPath (Join-Path $SourceHome "config.json") -PathType Leaf)) { throw "Choose a folder containing config.json." }
}
if (($UsePcSemantic -or $UseLaptopModels -or $ModelEnv -or $UseEnabledTools -or $UseStarterTools -or $WebUIEnvs -or $ExecutorNetwork -or $VpnInterface -or $VpnRanges -or $VpnEnv) -and $Mode -ne "connect") {
    throw "Use connect for WebUI model and tool options."
}
if ($UseEnabledTools -and $UseStarterTools) { throw "Choose one WebUI tool policy." }
if ($ExecutorNetwork -and ($VpnInterface -or $VpnRanges)) { throw "Choose executor routing or an interface and ranges." }
if (!$ExecutorNetwork -and ($VpnInterface -or $VpnRanges -or $VpnEnv) -and !($VpnInterface -and $VpnRanges)) {
    throw "Provide both -VpnInterface and -VpnRanges."
}
if ($Mode -eq "test" -or $Mode -eq "sync") {
    $oldHome = $env:DT_HOME
    $oldCache = $env:DT_CACHE_DIR
    try {
        $configFile = Join-Path $PairedHome "config.json"
        if ($direct -and !$SourceHome -and !$env:DT_HOME) {
            $record = Join-Path (Split-Path -Parent $PairedHome) "connection.json"
            if (Test-Path -LiteralPath $record -PathType Leaf) {
                $saved = Get-Content -LiteralPath $record -Raw -Encoding UTF8 | ConvertFrom-Json
                $SourceHome = $saved.source
                if ($Mode -eq "sync" -and $saved.data -and !$oldCache) {
                    $env:DT_CACHE_DIR = Join-Path $saved.data "cache"
                }
            }
        }
        if ($SourceHome) { $env:DT_HOME = (Resolve-Path -LiteralPath $SourceHome).Path }
        elseif (!$env:DT_HOME -and (Test-Path -LiteralPath $configFile -PathType Leaf)) {
            $linked = (Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json).tests.gradleSourceHome
            if ($Mode -eq "test" -and $linked) { $env:DT_HOME = $linked }
            else { $env:DT_HOME = $PairedHome }
        }
        $commandArgs = @("sync")
        if ($Mode -eq "test") {
            if ($SshAlias) { $Project = $SshAlias }
            $commandArgs = @("test-local", (Resolve-Path -LiteralPath $Project).Path)
            if ($BuildArgs) { $commandArgs += @("--") + $BuildArgs }
        }
        if ($Env) { $commandArgs = @($commandArgs[0], "--env", $Env) + @($commandArgs | Select-Object -Skip 1) }
        & node (Join-Path $PSScriptRoot "dist/dt.js") @commandArgs
        exit $LASTEXITCODE
    } finally { $env:DT_HOME = $oldHome; $env:DT_CACHE_DIR = $oldCache }
}
$sshConfig = Join-Path $PairedHome "ssh.config"
$builderFile = Join-Path $PairedHome "pc-builder"
$requestedBuilder = $Builder
if ($Mode -eq "connect" -and !$direct) {
    if (Test-Path -LiteralPath $sshConfig -PathType Leaf) {
        if ($Pc) {
            $lines = Get-Content -LiteralPath $sshConfig -Encoding UTF8
            $address = $Pc.Split('@')
            if ($address.Length -ne 2 -or $lines -cnotcontains ("  User " + $address[0]) -or $lines -cnotcontains ("  HostName " + $address[1])) {
                throw "This home is already paired with another PC."
            }
            $Pc = $null
        }
        if ($Builder -eq "auto" -and (Test-Path -LiteralPath $builderFile -PathType Leaf)) {
            if ((Get-Content -LiteralPath $builderFile -Raw).Trim() -cne (Get-FileHash -LiteralPath $sshConfig -Algorithm SHA256).Hash) {
                throw "Paired SSH settings changed. Verify the host and specify -Builder pc to trust it again."
            }
            $Builder = "pc"
        }
    } elseif (!$Pc -or !$SourceHome) {
        throw "First use requires -SourceHome and -Pc user@host."
    }
    if ($SourceHome) { $SourceHome = (Resolve-Path -LiteralPath $SourceHome).Path }
    if ($SourceHome -and -not $Pc -and -not (Test-Path -LiteralPath (Join-Path $PairedHome "ssh.config") -PathType Leaf)) { throw "Use -SourceHome and -Pc user@host together for first setup." }
    if ($Pc -and -not $SourceHome -and $Builder -ne "pc") { throw "Use connect without import arguments after first setup." }
}
if ($Mode -eq "doctor") {
    $sshArgs = @()
    if ($direct) {
        if (!$Pc) {
            $saved = & node $sessionScript --resolve
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
            $Pc = ($saved | ConvertFrom-Json).pc
        }
        if ($Pc -notmatch '^[\w][\w.-]*@[a-zA-Z0-9][\w.-]*$') { throw "Provide -Pc user@host for the SSH check." }
    } else {
        $sshArgs = @("-F", $sshConfig)
        $Pc = "dt-lab"
    }
    Write-Output "Testing SSH from this laptop without creating forwards..."
    & ssh @sshArgs -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o ForwardAgent=no -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 $Pc 'echo SSH-connected; systemctl --user is-active dt-worker.service; curl -sS --max-time 4 --fail http://127.0.0.1:3000/health; echo; curl -sS --max-time 5 -o /dev/null -w "MCP-HTTP-%{http_code}" http://127.0.0.1:14000/mcp'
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
    } elseif ($Mode -eq "connect" -and $direct) {
        & node $sessionScript --start (Resolve-Path -LiteralPath $bin).Path @sessionArgs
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
        & node native/connect.cjs --summary $PairedHome
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        if ($requestedBuilder -eq "pc") {
            (Get-FileHash -LiteralPath $sshConfig -Algorithm SHA256).Hash | Set-Content -LiteralPath $builderFile -Encoding ASCII
        } elseif ($requestedBuilder -ne "auto" -and (Test-Path -LiteralPath $builderFile -PathType Leaf)) {
            Remove-Item -LiteralPath $builderFile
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
    elseif ($Mode -eq "up" -and $SourceHome) {
        $oldHome = $env:DT_HOME
        try {
            $env:DT_HOME = $SourceHome
            & $bin up
        } finally { $env:DT_HOME = $oldHome }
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
