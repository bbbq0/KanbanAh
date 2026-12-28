# Installs, updates and removes the test copy. It has its own name and ID, so an
# installed KanbanAh is left alone.
#   powershell -File desktop\build.ps1 -Test -Out <folder>
#   powershell -File desktop\test-installer.ps1 <folder>
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
$Out = (Resolve-Path $Out).Path
$dir = Join-Path $env:TEMP 'KanbanAhTest install'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'KanbanAhTest.lnk'
$env:KANBAN_TEST_DATA = Join-Path $env:TEMP "kanban-installer-$PID"
$script:failed = 0
function Test-That($what, $ok) { if ($ok) { "ok    $what" } else { $script:failed++; "FAIL  $what" } }
function Get-Entry { Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object DisplayName -like 'KanbanAhTest*' }
function Get-AutoStart { (Get-ItemProperty $run -ErrorAction SilentlyContinue).KanbanAhTest }
function Install { (Start-Process "$Out\KanbanAhTest-Setup.exe" "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /TASKS=autostart /DIR=`"$dir`"" -Wait -PassThru).ExitCode }

Test-That 'installs without administrator rights' ((Install) -eq 0)
Test-That 'program, display component and screens are in place' (-not ('KanbanAhTest.exe', 'KanbanAhConnector.exe', 'app\js\tools.json', 'Microsoft.Web.WebView2.Core.dll', 'WebView2Loader.dll', 'WebView2-LICENSE.txt', 'app\js\app.js', 'app\css\style.css' | Where-Object { -not (Test-Path "$dir\$_") }))
Test-That 'listed under installed apps with its version' ((Get-Entry).DisplayVersion -eq '1.2.0')
Test-That 'Start menu entry' (Test-Path $link)
Test-That 'starts with Windows when chosen' ((Get-AutoStart) -eq "`"$dir\KanbanAhTest.exe`" --hidden")

$app = Start-Process "$dir\KanbanAhTest.exe" '--hidden' -PassThru
Start-Sleep 4
Test-That 'installed app runs' (-not $app.HasExited)
Set-Content "$dir\app\left-over.js" ''
# As an assistant does: it keeps the connector open for as long as its chat lasts.
function Open-Connector {
    $i = New-Object Diagnostics.ProcessStartInfo "$dir\KanbanAhConnector.exe"
    $i.UseShellExecute = $false; $i.RedirectStandardInput = $true; $i.RedirectStandardOutput = $true; $i.CreateNoWindow = $true; $i.WorkingDirectory = $env:TEMP
    [Diagnostics.Process]::Start($i)
}
function Close-Connector($c) { $c.StandardInput.Close(); if (-not $c.WaitForExit(5000)) { $c.Kill() } }
$connector = Open-Connector
Start-Sleep 1
Test-That 'updates while the app is running' ((Install) -eq 0 -and $app.WaitForExit(1000))
Test-That 'updates the connector while an assistant uses it' ((Test-Path "$dir\KanbanAhConnector.exe") -and (Test-Path "$env:TEMP\KanbanAhConnector-*.old") -and -not $connector.HasExited)
Close-Connector $connector
Test-That 'update removes old screens' (-not (Test-Path "$dir\app\left-over.js"))

$app = Start-Process "$dir\KanbanAhTest.exe" '--hidden' -PassThru
Start-Sleep 4
$connector = Open-Connector
Start-Sleep 1
Start-Process "$dir\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait
for ($i = 0; $i -lt 20 -and (Test-Path $dir); $i++) { Start-Sleep -Milliseconds 500 }
Test-That 'uninstall closes the app and removes it' ($app.HasExited -and -not (Test-Path $dir) -and -not (Test-Path $link) -and -not (Get-Entry) -and -not (Get-AutoStart))
Close-Connector $connector
Remove-Item "$env:TEMP\KanbanAhConnector-*.old" -ErrorAction SilentlyContinue
Test-That 'silent uninstall keeps the boards' (Test-Path "$env:KANBAN_TEST_DATA\WebView")
Start-Sleep 1
Remove-Item $env:KANBAN_TEST_DATA -Recurse -Force -Confirm:$false -ErrorAction SilentlyContinue
if ($script:failed) { "`n$($script:failed) FAILED"; exit 1 }
"`nALL PASSED"
