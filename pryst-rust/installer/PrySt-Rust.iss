; PrySt Rust Edition Ultra-Light Windows Installer (Inno Setup 6)
#define MyAppName "PrySt"
#define MyAppVersion "2.0.0"
#define MyAppPublisher "PrySt Studio"
#define MyAppExeName "PrySt.exe"

[Setup]
AppId={{9F2A5C30-7D4E-4F29-8B61-22B34E9D1C77}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\{#MyAppName}-Rust
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\..\dist-rust
OutputBaseFilename=PrySt-Rust-Setup
SetupIconFile=..\..\desktop\PrySt.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\..\dist-rust\PrySt-Install\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\desktop\install-deps.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName} (Rust)"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\PrySt.ico"
Name: "{autodesktop}\{#MyAppName} (Rust)"; Filename: "{app}\{#MyAppExeName}"; IconFilename: "{app}\PrySt.ico"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\install-deps.ps1"" -InstallDir ""{app}"""; StatusMsg: "Checking required runtime dependencies (FFmpeg / WebView2)..."; Flags: runhidden waituntilterminated
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\ffmpeg"
