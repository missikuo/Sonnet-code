[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$AppProcessId,
    [ValidateRange(1, 120)][int]$Samples = 5
)

$ErrorActionPreference = 'Stop'
$hostProcess = Get-Process -Id $AppProcessId
$started = $hostProcess.StartTime
$limit = 250000000
$measurements = foreach ($sample in 1..$Samples) {
    $processes = Get-CimInstance -ClassName Win32_Process -Filter "Name = 'msedgewebview2.exe'" -Property ProcessId, ParentProcessId, CreationDate
    $tree = @{ ([uint32]$AppProcessId) = $started }
    do {
        $before = $tree.Count
        foreach ($process in $processes) {
            $parent = $process.ParentProcessId
            if ($tree.ContainsKey($parent) -and $process.CreationDate -ge $tree[$parent]) {
                $tree[$process.ProcessId] = $process.CreationDate
            }
        }
    } while ($tree.Count -gt $before)
    $tree.Remove([uint32]$AppProcessId)
    if (!$tree.Count) { throw "进程 $AppProcessId 下没有 WebView2 子进程" }
    $filter = ($tree.Keys | ForEach-Object { "IDProcess = $_" }) -join ' OR '
    $counters = @(Get-CimInstance -ClassName Win32_PerfFormattedData_PerfProc_Process -Filter $filter -Property IDProcess, WorkingSetPrivate, WorkingSet, PrivateBytes)
    if ($hostProcess.HasExited) { throw '采样期间应用退出' }
    if ($counters.Count -ne $tree.Count) { throw 'WebView2 进程发生变化，需在工作负载稳定后重新采样' }
    $private = ($counters | Measure-Object WorkingSetPrivate -Sum).Sum
    if ($private -le 0) { throw '无法读取 WebView2 专用工作集' }
    [pscustomobject]@{
        time = [DateTimeOffset]::Now.ToString('o')
        processes = @($counters.IDProcess | Sort-Object)
        privateWorkingSetBytes = $private
        workingSetBytes = ($counters | Measure-Object WorkingSet -Sum).Sum
        privateBytes = ($counters | Measure-Object PrivateBytes -Sum).Sum
    }
    if ($sample -lt $Samples) { Start-Sleep -Seconds 1 }
}
$maximum = ($measurements | Measure-Object privateWorkingSetBytes -Maximum).Maximum
[pscustomobject]@{
    app = $hostProcess.ProcessName
    pid = $AppProcessId
    limitBytes = $limit
    maxPrivateWorkingSetBytes = $maximum
    samples = @($measurements)
} | ConvertTo-Json -Depth 5
if ($maximum -ge $limit) { throw 'WebView2 专用工作集合计达到或超过 250 MB' }
