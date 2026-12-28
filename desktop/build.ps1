# Builds build\KanbanAh\ (the program) and build\KanbanAh-Setup.exe (the installer).
# Needs Visual Studio 2022 or its Build Tools for the C# compiler. The first run
# downloads the two pinned packages below and Microsoft's WebView2 installer
# into build\packages. Nothing is installed.
#   -Test -Out <folder>  builds a separate copy for desktop\test.py and desktop\test-installer.ps1
param([switch]$Test, [string]$Out)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$root = Split-Path $PSScriptRoot
if (-not $Out) { $Out = "$root\build" }
$Out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out) # the tools need a full path
$packages = "$root\build\packages"
New-Item -ItemType Directory -Force $packages | Out-Null

function Get-Package($id, $version, $sha256) {
    $dir = "$packages\$id.$version"
    if (Test-Path $dir) { return $dir }
    $zip = "$dir.zip"
    Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/$id/$version/$id.$version.nupkg" -OutFile $zip
    if ((Get-FileHash $zip).Hash -ne $sha256) { throw "$id $version is not the expected file." }
    Expand-Archive $zip "$dir.part" -Force
    Rename-Item "$dir.part" $dir
    Remove-Item $zip
    $dir
}
$webview = Get-Package 'microsoft.web.webview2' '1.0.4443.33' 'A570CB0767DB31C525040C4F889AA32CEDBD71FF92D5FC2E0E98B85F9530D44B'
$inno = Get-Package 'tools.innosetup' '6.7.3' 'F780898E402FF80612CC8D9FCB8C6E02932BD1CB4C900FFDAA31F9341CFB49F4'

# Installs the WebView2 Runtime on PCs that lack it. Microsoft updates this file
# in place, so its signature is checked instead of a fixed hash.
$runtime = "$packages\MicrosoftEdgeWebview2Setup.exe"
if (-not (Test-Path $runtime)) { Invoke-WebRequest -UseBasicParsing 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $runtime }
$signature = Get-AuthenticodeSignature $runtime
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') {
    Remove-Item $runtime
    throw 'The WebView2 installer is not signed by Microsoft.'
}

$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath
if (-not $vs) { throw 'Install Visual Studio 2022 or its Build Tools.' }
$ref = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8"
$core = "$webview\lib\net462\Microsoft.Web.WebView2.Core.dll"
$name = if ($Test) { 'KanbanAhTest' } else { 'KanbanAh' }
$app = "$Out\$name"
New-Item -ItemType Directory -Force "$app\app\icons" | Out-Null

$common = @('/nologo', '/noconfig', '/nostdlib', '/platform:x64', '/optimize', '/warnaserror', '/langversion:7.3', "/win32icon:$PSScriptRoot\kanban.ico", "/lib:$ref,$ref\Facades")
$common += 'mscorlib', 'System', 'System.Core', 'System.Drawing', 'System.Windows.Forms', 'System.Net.Http', 'System.Security',
    'System.Web', 'System.Web.Extensions', 'System.Runtime' | ForEach-Object { "/r:$_.dll" }
if ($Test) { $common += '/define:TEST' }
function Build-Program($options) {
    & "$vs\MSBuild\Current\Bin\Roslyn\csc.exe" $common $options "$PSScriptRoot\ApiPipe.cs"
    if ($LASTEXITCODE) { throw 'The build failed. If KanbanAh is running from the build folder, quit it from the tray icon first.' }
}
Build-Program '/target:winexe', "/out:$app\$name.exe", "/win32manifest:$PSScriptRoot\app.manifest", "/r:$core", "$PSScriptRoot\Program.cs", "$PSScriptRoot\OneDriveAuth.cs", "$PSScriptRoot\ApiServer.cs"
Build-Program '/target:exe', "/out:$app\KanbanAhConnector.exe", "$PSScriptRoot\Connector.cs"

Copy-Item $core, "$webview\build\native\x64\WebView2Loader.dll" $app -Force
Copy-Item "$webview\LICENSE.txt" "$app\WebView2-LICENSE.txt" -Force
Copy-Item "$webview\NOTICE.txt" "$app\WebView2-NOTICE.txt" -Force
Copy-Item "$root\index.html", "$root\manifest.webmanifest" "$app\app" -Force
Copy-Item "$root\js", "$root\css" "$app\app" -Recurse -Force
Copy-Item "$root\icons\*.png" "$app\app\icons" -Force

$defines = @("/DApp=$name", "/DSource=$app", "/DRuntime=$runtime")
if ($Test) { $defines += '/DTest' }
& "$inno\tools\ISCC.exe" /Qp $defines "/O$Out" "/F$name-Setup" "$PSScriptRoot\installer.iss"
if ($LASTEXITCODE) { throw 'The installer could not be built.' }
"Built $app\$name.exe and $Out\$name-Setup.exe"
