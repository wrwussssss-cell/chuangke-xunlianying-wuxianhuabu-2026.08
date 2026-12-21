param([switch]$WaitAndOpen)

$ErrorActionPreference = 'Stop'
$appDir = [IO.Path]::GetFullPath($env:APP_DIR).TrimEnd('\') + '\'
$launcher = $env:CANVAS_LAUNCHER

function Get-CanvasPortState {
    $owners = @(Get-NetTCPConnection -LocalPort ([int]$env:PORT) -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -eq 0) {
        # A TCP socket can reserve the service port before it listens.
        if (!$WaitAndOpen) {
            $boundOwners = @(Get-NetTCPConnection -LocalPort ([int]$env:PORT) -State Bound -ErrorAction SilentlyContinue |
                Where-Object OwningProcess -gt 0 | Select-Object -ExpandProperty OwningProcess -Unique)
            if ($boundOwners.Count -gt 0) {
                foreach ($ownerId in $boundOwners) {
                    $process = Get-Process -Id $ownerId -ErrorAction SilentlyContinue
                    $name = if ($process) { $process.ProcessName } else { 'unknown' }
                    Write-Host ("TCP {0} is bound by {1} (PID {2}) without a listener." -f $env:PORT, $name, $ownerId)
                }
                return 'Busy'
            }
        }
        return 'Free'
    }
    if ($owners.Count -ne 1) { return 'Busy' }

    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($owners[0])"
    if (!$owner -or $owner.CommandLine -notmatch '\bmain\.py\b') { return 'Busy' }
    $sameApp = $owner.ExecutablePath -and $owner.ExecutablePath.StartsWith($appDir, [StringComparison]::OrdinalIgnoreCase)
    if (!$sameApp) {
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)"
        $sameApp = $parent -and $parent.CommandLine -and
            $parent.CommandLine.IndexOf($launcher, [StringComparison]::OrdinalIgnoreCase) -ge 0
    }
    if (!$sameApp) { return 'Busy' }

    try {
        $status = Invoke-RestMethod -Uri $env:CANVAS_HEALTH_URL -TimeoutSec 2
        if ($null -ne $status.authenticated) { return 'Ready' }
    } catch {}
    return 'Starting'
}

if ($WaitAndOpen) {
    $deadline = (Get-Date).AddSeconds(30)
    do {
        $state = Get-CanvasPortState
        if ($state -eq 'Ready') { Start-Process $env:APP_URL; exit 0 }
        if ($state -eq 'Busy') { exit 12 }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    exit 11
}

switch (Get-CanvasPortState) {
    'Ready' { exit 10 }
    'Starting' { exit 11 }
    'Busy' { exit 12 }
    default { exit 0 }
}
