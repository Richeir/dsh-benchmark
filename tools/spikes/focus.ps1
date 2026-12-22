# Activate the installed DeepSeek Harness main window (Win32 foreground).
# Spike 5 uses this before exercising menus/tray; the E2E driver uses it to
# guarantee OS-level focus before menu interaction.
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
'@
$procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like 'DeepSeek*' }
if (-not $procs) { 'NO_WINDOW'; exit 1 }
$p = $procs | Select-Object -First 1
$shown = [Native.Win]::ShowWindowAsync($p.MainWindowHandle, 9)
$front = [Native.Win]::SetForegroundWindow($p.MainWindowHandle)
$fg = [Native.Win]::GetForegroundWindow()
$fgPid = 0
[void][Native.Win]::GetWindowThreadProcessId($fg, [ref]$fgPid)
[pscustomobject]@{ pid = $p.Id; handle = $p.MainWindowHandle; shown = $shown; setForeground = $front; foregroundHandle = $fg; foregroundPid = $fgPid } | Format-List
