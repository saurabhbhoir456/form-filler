; Inno Setup script for Form Filler (windowed tray build).
; Compile:  "& "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe" FormFiller.iss
; (or run build_windows.ps1, which builds the tray app then compiles this)
; Output:   dist\FormFiller-Setup.exe

#define AppName "Form Filler"
#define AppVersion "1.0.0"
#define AppExeName "FormFiller.exe"

[Setup]
AppId={{7E4C9A31-5B2D-4F8E-9C1A-3D6B8E2F4A51}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Form Filler
DefaultDirName={localappdata}\Programs\FormFiller
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
RestartApplications=no
SetupIconFile=assets\icon.ico
UninstallDisplayIcon={app}\{#AppExeName}
UninstallDisplayName=Form Filler
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
OutputDir=dist
OutputBaseFilename=FormFiller-Setup
InfoBeforeFile=WINDOWS_README.txt

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "dist\FormFiller-Tray\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "WINDOWS_README.txt"; DestDir: "{app}"; DestName: "README.txt"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Form Filler"; Filename: "{app}\{#AppExeName}"; Comment: "Fill Perfect_Editable_Form1_fixed.pdf"
Name: "{autodesktop}\Form Filler"; Filename: "{app}\{#AppExeName}"; Comment: "Fill Perfect_Editable_Form1_fixed.pdf"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,Form Filler}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{localappdata}\FormFiller\current_url.txt"

[Code]
function InitializeSetup(): Boolean;
var
  ResultCode: Integer;
begin
  { Stop a running instance (tray apps have no window for Restart Manager
    to close) so an upgrade install can replace its files. }
  Exec('taskkill.exe', '/IM FormFiller.exe /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    { Stop a running tray instance so its files are not locked. }
    Exec('taskkill.exe', '/IM FormFiller.exe /F', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;
