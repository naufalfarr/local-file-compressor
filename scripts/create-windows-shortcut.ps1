$ErrorActionPreference = 'Stop'

$appDir = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $appDir 'launch.vbs'
$iconPath = Join-Path $appDir 'assets\app.ico'

if (-not (Test-Path $launcher)) {
  throw "Launcher not found: $launcher"
}

if (-not (Test-Path $iconPath)) {
  throw "Icon not found: $iconPath"
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Warning 'Node.js was not found in PATH. Install Node.js 18+ before launching the shortcut.'
}

$desktopDir = [Environment]::GetFolderPath('Desktop')
if ([string]::IsNullOrWhiteSpace($desktopDir)) {
  throw 'Could not locate the Desktop folder.'
}

$lnkPath = Join-Path $desktopDir 'Local File Compressor.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnkPath)
$shortcut.TargetPath = 'wscript.exe'
$shortcut.Arguments = "`"$launcher`""
$shortcut.WorkingDirectory = $appDir
$shortcut.IconLocation = "$iconPath,0"
$shortcut.Description = 'Launch Local File Compressor in browser'
$shortcut.Save()

if (Get-Command ie4uinit.exe -ErrorAction SilentlyContinue) {
  & ie4uinit.exe -show | Out-Null
}

Write-Output "Created Desktop shortcut: $lnkPath"
