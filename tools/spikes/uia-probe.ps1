# UI Automation probe for the installed desktop app (Spike 5).
# Modes:
#   -Mode windows                 list top-level windows of the process
#   -Mode find -Pattern <regex>   descendant elements whose Name matches
#   -Mode invoke -Pattern <regex> Invoke() the first matching element
#   -Mode value -Pattern <regex> -Value <text>   ValuePattern.SetValue on first match
param(
    [Parameter(Mandatory = $true)][int]$Pid_,
    [ValidateSet('windows', 'tree', 'find', 'invoke', 'value')][string]$Mode = 'windows',
    [string]$Pattern = '',
    [string]$Value = '',
    [int]$TimeoutSec = 20
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$auto = [System.Windows.Automation.AutomationElement]
$trueCond = [System.Windows.Automation.Condition]::TrueCondition

$procCond = New-Object System.Windows.Automation.PropertyCondition($auto::ProcessIdProperty, $Pid_)
$root = $auto::RootElement
$targets = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, $procCond))
if (-not $targets.Count) { "NO_WINDOW_FOR_PID $Pid_"; exit 1 }

function Info($e) {
    [pscustomobject]@{
        Name       = $e.Current.Name
        Control    = $e.Current.ControlType.ProgrammaticName -replace 'ControlType\.', ''
        Class      = $e.Current.ClassName
        AutomationId = $e.Current.AutomationId
        Rect       = "$($e.Current.BoundingRectangle)"
    }
}

if ($Mode -eq 'windows') {
    $targets | ForEach-Object { Info $_ } | Format-Table -AutoSize | Out-String -Width 200
    exit 0
}
if ($Mode -eq 'tree') {
    $sw0 = [System.Diagnostics.Stopwatch]::StartNew()
    $desc = $targets | ForEach-Object { $_.FindAll([System.Windows.Automation.TreeScope]::Descendants, $trueCond) } | ForEach-Object { $_ }
    "scanned=$($desc.Count) elements in $([math]::Round($sw0.Elapsed.TotalSeconds, 1))s"
    $desc | Where-Object { $_.Current.ControlType.ProgrammaticName -match 'MenuBar|MenuItem|Menu|Window|Edit|ComboBox|Button|TabList|TabItem|Tree|TreeItem|Document|CheckBox' } |
        Select-Object -First 40 | ForEach-Object { Info $_ } | Format-Table -AutoSize | Out-String -Width 240
    exit 0
}

$scope = [System.Windows.Automation.TreeScope]::Subtree
$found = $targets | ForEach-Object { $_.FindAll($scope, $trueCond) } | ForEach-Object { $_ }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$match = $found | Where-Object {
    if ($sw.Elapsed.TotalSeconds -gt $TimeoutSec) { $false } else { $_.Current.Name -match $Pattern }
} | Select-Object -First 12
if (-not $match) { "NO_MATCH pid=$Pid_ pattern=$Pattern scanned=$($found.Count) in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s"; exit 1 }

if ($Mode -eq 'find') {
    $match | ForEach-Object { Info $_ } | Format-Table -AutoSize | Out-String -Width 220
    exit 0
}

$el = $match | Select-Object -First 1
if ($Mode -eq 'invoke') {
    $pat = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $pat.Invoke()
    "INVOKED $($el.Current.Name) control=$($el.Current.ControlType.ProgrammaticName)"
    exit 0
}

$vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$vp.SetValue($Value)
"SET_VALUE name=$($el.Current.Name) value=$Value"
