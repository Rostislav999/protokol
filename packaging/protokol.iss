#ifndef AppVersion
  #define AppVersion "1.9.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\Protokol"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist\installer"
#endif

[Setup]
AppId={{A71497EF-82C6-4400-AB15-5CBFE75D8D86}
AppName=ОЗтаУСЯ
AppVersion={#AppVersion}
AppPublisher=ОЗтаУСЯ
DefaultDirName={localappdata}\Programs\Protokol
DefaultGroupName=ОЗтаУСЯ
UsePreviousGroup=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#OutputDir}
OutputBaseFilename=Protokol-Setup-{#AppVersion}-win64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\Protokol.exe
CloseApplications=yes
RestartApplications=no
SetupLogging=yes
UninstallLogging=yes
SetupIconFile=..\app\static\app.ico
InfoBeforeFile=THIRD_PARTY_NOTICES.md

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "ukrainian"; MessagesFile: "compiler:Languages\Ukrainian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на рабочем столе"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\ОЗтаУСЯ"; Filename: "{app}\Protokol.exe"; WorkingDir: "{app}"; AppUserModelID: "Protokol.Desktop"
Name: "{autodesktop}\ОЗтаУСЯ"; Filename: "{app}\Protokol.exe"; WorkingDir: "{app}"; AppUserModelID: "Protokol.Desktop"; Tasks: desktopicon

[InstallDelete]
Type: files; Name: "{autoprograms}\Протокол\Протокол.lnk"
Type: dirifempty; Name: "{autoprograms}\Протокол"
Type: files; Name: "{autodesktop}\Протокол.lnk"

[Run]
Filename: "{app}\Protokol.exe"; Description: "Запустить ОЗтаУСЯ"; Flags: nowait postinstall skipifsilent

; User libraries and numbering live outside {app}. Uninstallation deliberately
; leaves %LOCALAPPDATA%\Protokol untouched.

[Code]
var
  InstallComplete, RemovalComplete: Boolean;

procedure Audit(const Stage: String);
begin
  Log('Protokol version={#AppVersion} time=' +
    GetDateTimeString('yyyy-mm-dd hh:nn:ss', '-', ':') + ' stage=' + Stage);
end;

function InitializeSetup(): Boolean;
begin
  Audit('setup.initialize');
  Result := True;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  case CurStep of
    ssInstall: Audit('setup.install');
    ssPostInstall: Audit('setup.postinstall');
    ssDone:
      begin
        InstallComplete := True;
        Audit('setup.done status=success');
      end;
  end;
end;

procedure DeinitializeSetup();
begin
  if not InstallComplete then
    Audit('setup.incomplete see-native-error-or-cancel');
end;

function InitializeUninstall(): Boolean;
begin
  Audit('uninstall.initialize');
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  case CurUninstallStep of
    usUninstall: Audit('uninstall.remove');
    usPostUninstall: Audit('uninstall.postuninstall');
    usDone:
      begin
        RemovalComplete := True;
        Audit('uninstall.done status=success');
      end;
  end;
end;

procedure DeinitializeUninstall();
begin
  if not RemovalComplete then
    Audit('uninstall.incomplete see-native-error-or-cancel');
end;
