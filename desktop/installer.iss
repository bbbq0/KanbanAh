; Windows installer, compiled by desktop\build.ps1 with Inno Setup.
; Installs for the current user, so no administrator password is needed.
#define Exe App + ".exe"
#define Version GetVersionNumbersString(Source + "\" + Exe)

[Setup]
#ifdef Test
AppId={{6C1B4A0E-51B0-4B0C-9E0B-7B0A3B0C7E57}
#else
AppId={{B8E0B5B1-6B7C-4F55-9C43-5D2E0D2A9F14}
#endif
AppName={#App}
AppVersion={#Copy(Version, 1, RPos(".", Version) - 1)}
AppPublisher=bbbq0
AppPublisherURL=https://github.com/bbbq0/KanbanAh
AppSupportURL=https://github.com/bbbq0/KanbanAh/issues
AppUpdatesURL=https://github.com/bbbq0/KanbanAh/releases
VersionInfoVersion={#Version}
PrivilegesRequired=lowest
DefaultDirName={autopf}\{#App}
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Windows 10 version 1903 is the first with .NET Framework 4.8 built in.
MinVersion=10.0.18362
SetupIconFile=kanban.ico
UninstallDisplayIcon={app}\{#Exe}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
CloseApplications=no

[Tasks]
Name: autostart; Description: "Start with Windows, hidden by the clock, to keep syncing"; Flags: unchecked
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[InstallDelete]
; Screens from an earlier version. Boards are stored elsewhere.
Type: filesandordirs; Name: "{app}\app"

[Files]
Source: "{#Source}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "{#Runtime}"; DestDir: "{tmp}"; Flags: deleteafterinstall; Check: NeedsRuntime

[Icons]
Name: "{autoprograms}\{#App}"; Filename: "{app}\{#Exe}"
Name: "{autodesktop}\{#App}"; Filename: "{app}\{#Exe}"; Tasks: desktopicon

[Registry]
; The same entry as the switch in the app's own Settings.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "{#App}"; ValueType: string; ValueData: """{app}\{#Exe}"" --hidden"; Tasks: autostart

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing Microsoft's display component (WebView2)..."; Check: NeedsRuntime
Filename: "{app}\{#Exe}"; Description: "{cm:LaunchProgram,{#App}}"; Flags: nowait postinstall skipifsilent

[Code]
const
  RuntimeKey = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

function HasRuntime(Root: Integer; Key: String): Boolean;
var
  V: String;
begin
  Result := RegQueryStringValue(Root, Key, 'pv', V) and (V <> '') and (V <> '0.0.0.0');
end;

function NeedsRuntime: Boolean;
begin
  Result := not HasRuntime(HKLM32, 'SOFTWARE\' + RuntimeKey) and not HasRuntime(HKCU, 'Software\' + RuntimeKey);
end;

procedure QuitApp;
var
  Code: Integer;
begin
  if FileExists(ExpandConstant('{app}\{#Exe}')) then
    Exec(ExpandConstant('{app}\{#Exe}'), '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

{ An assistant may have the connector open. Windows lets a running program be moved, but not replaced. }
procedure MoveConnector;
var
  Path: String;
begin
  Path := ExpandConstant('{app}\KanbanAhConnector.exe');
  if FileExists(Path) and not DeleteFile(Path) then
    RenameFile(Path, GetTempDir + 'KanbanAhConnector-' + GetDateTimeString('yyyymmddhhnnss', #0, #0) + '.old');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  QuitApp;
  if CheckForMutexes('{#App}') then
    Result := '{#App} is still running. Right-click its icon by the clock, choose Quit, then try again.'
  else
    MoveConnector;
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if Step = usUninstall then
  begin
    QuitApp;
    MoveConnector;
    RegDeleteValue(HKCU, RunKey, '{#App}');
  end;
#ifndef Test
  if (Step = usPostUninstall) and DirExists(ExpandConstant('{localappdata}\{#App}')) and not UninstallSilent then
    if MsgBox('Also delete the boards stored on this PC?' + #13#10#13#10 + 'Choose No to keep them for a later reinstall. The copies in Documents\{#App} and in OneDrive are not affected.',
      mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(ExpandConstant('{localappdata}\{#App}'), True, True, True);
#endif
end;
