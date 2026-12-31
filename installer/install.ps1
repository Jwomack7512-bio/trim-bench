<#
  Trim Bench installer — for one Windows user, no admin rights needed.

  Copies Trim Bench to %LOCALAPPDATA%\Programs\Trim Bench, adds Start menu and
  desktop shortcuts, and registers an uninstaller under Settings > Apps.

  The package from build.py carries its own copy of Python, so Trim Bench runs
  with its helper on any PC: YouTube links and saving straight into a folder
  work, and everything else works offline. (Installing from a source checkout
  without that copy uses the PC's Python 3.8+ if there is one, else offline mode.)
  Your yt-dlp copy and export-folder setting are kept when you reinstall or update.

  -Offline always uses offline mode, even when Python is installed.
  Test switches: -InstallDir, -ShortcutDir (put shortcuts there), -NoRegister, -Quiet
#>
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Trim Bench'),
  [string]$ShortcutDir = '',
  [switch]$NoDesktopShortcut,
  [switch]$Offline,
  [switch]$NoRegister,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$AppName = 'Trim Bench'
$Version = '4.0'
$RegKey  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\TrimBench'
Add-Type -AssemblyName System.Windows.Forms

function Show-Box([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Information') {
  if ($Quiet) { Write-Host $Text; return 'OK' }
  return [string][System.Windows.Forms.MessageBox]::Show($Text, "$AppName Setup", $Buttons, $Icon)
}

try {
  # ------------------------------------------------------------ find the files
  $here = $PSScriptRoot
  $source = $null
  $temp = $null
  if (Test-Path (Join-Path $here 'payload.zip')) {
    # running from Setup.exe: the program files come zipped next to this script
    $temp = Join-Path $env:TEMP ('TrimBench-setup-' + [guid]::NewGuid().ToString('N'))
    # Use the .NET API shared by Windows PowerShell and PowerShell 7. A parent
    # shell can pass down an incompatible version of the Archive module.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $here 'payload.zip'), $temp)
    $source = $temp
  } elseif (Test-Path (Join-Path $here 'app\index.html')) {
    $source = $here                                   # extracted zip
  } elseif (Test-Path (Join-Path $here '..\app\index.html')) {
    $source = (Resolve-Path (Join-Path $here '..')).Path   # source checkout (installer\install.ps1)
  }
  if (-not $source) {
    Show-Box "Setup can't find Trim Bench's files next to it.`n`nIf you opened the .zip, extract it first (right-click > Extract All), then run 'Install Trim Bench' from the extracted folder." 'OK' 'Error' | Out-Null
    exit 1
  }
  $extras = if (Test-Path (Join-Path $source 'uninstall.ps1')) { $source } else { $here }

  # ---------------------------------------------- close a running Trim Bench
  if (Test-Path $InstallDir) {
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" |
      Where-Object { $_.CommandLine -and $_.CommandLine -like "*$InstallDir*" } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 300
  }

  # ------------------------------------------------------------- copy program
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $appDir = Join-Path $InstallDir 'app'
  if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
  Copy-Item (Join-Path $source 'app') $appDir -Recurse
  $pyDir = Join-Path $InstallDir 'python'
  if (Test-Path (Join-Path $source 'python\pythonw.exe')) {
    if (Test-Path $pyDir) { Remove-Item $pyDir -Recurse -Force }
    Copy-Item (Join-Path $source 'python') $pyDir -Recurse
  }
  foreach ($f in 'trim_bench.py', 'Trim Bench.pyw', 'README.md') {
    Copy-Item (Join-Path $source $f) $InstallDir -Force
  }
  foreach ($f in 'uninstall.ps1', 'trim-bench.ico') {
    Copy-Item (Join-Path $extras $f) $InstallDir -Force
  }
  # files from a downloaded zip/exe carry a "came from the internet" mark; clear it
  Get-ChildItem $InstallDir -Recurse -File | Unblock-File

  # ------------------------------------------------------ what can launch it
  function Find-Pythonw {
    $found = @()
    $py = Get-Command 'py.exe' -ErrorAction SilentlyContinue
    if ($py) { $found += ,@($py.Source, '-3') }
    foreach ($n in 'python.exe', 'python3.exe') {
      foreach ($c in @(Get-Command $n -All -ErrorAction SilentlyContinue)) { $found += ,@($c.Source) }
    }
    foreach ($cmd in $found) {
      try {
        $exe = $cmd[0]
        $pre = @($cmd | Select-Object -Skip 1)
        $out = & $exe @pre -c 'import sys; print(sys.executable if sys.version_info >= (3, 8) else '''')' 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) {
          $w = Join-Path (Split-Path ([string]$out).Trim()) 'pythonw.exe'
          if (Test-Path $w) { return $w }
        }
      } catch { }
    }
    return $null
  }
  function Find-Browser {
    $paths = @(
      (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
      (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
      (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
    )
    foreach ($p in $paths) { if ($p -and (Test-Path $p)) { return $p } }
    return $null
  }

  $bundled = Join-Path $InstallDir 'python\pythonw.exe'
  $pythonw = if ($Offline) { $null } elseif (Test-Path $bundled) { $bundled } else { Find-Pythonw }
  $browser = Find-Browser
  $indexPath = Join-Path $appDir 'index.html'
  $indexUrl = ([System.Uri]$indexPath).AbsoluteUri
  if ($pythonw) {
    $mode = 'helper'
    $target = $pythonw
    $arguments = '"' + (Join-Path $InstallDir 'trim_bench.py') + '"'
  } elseif ($browser) {
    $mode = 'offline'
    $target = $browser
    $arguments = "--app=$indexUrl --window-size=1360,880"
  } else {
    $mode = 'browser'
    $target = $indexPath
    $arguments = ''
  }

  # ---------------------------------------------------------------- shortcuts
  $icon = Join-Path $InstallDir 'trim-bench.ico'
  $shell = New-Object -ComObject WScript.Shell
  function New-Link([string]$Path) {
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $target
    $lnk.Arguments = $arguments
    $lnk.WorkingDirectory = $InstallDir
    $lnk.IconLocation = "$icon,0"
    $lnk.Description = 'Cut songs out of long recordings'
    $lnk.Save()
    return $Path
  }
  $links = @()
  if ($ShortcutDir) {
    New-Item -ItemType Directory -Force -Path $ShortcutDir | Out-Null
    $links += New-Link (Join-Path $ShortcutDir "$AppName.lnk")
  } else {
    $links += New-Link (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk")
    if (-not $NoDesktopShortcut) {
      $links += New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk")
    }
  }

  # ------------------------------------------------------- remember + register
  @{ version = $Version; mode = $mode; shortcuts = $links; installedAt = (Get-Date).ToString('s'); registered = (-not $NoRegister) } |
    ConvertTo-Json | Set-Content -Path (Join-Path $InstallDir 'install.json') -Encoding UTF8

  if (-not $NoRegister) {
    $size = [int]((Get-ChildItem $InstallDir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
    $uninst = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $InstallDir 'uninstall.ps1') + '"'
    New-Item -Path $RegKey -Force | Out-Null
    $values = @{
      DisplayName = $AppName; DisplayVersion = $Version; Publisher = 'Trim Bench'
      InstallLocation = $InstallDir; DisplayIcon = $icon
      UninstallString = $uninst; QuietUninstallString = "$uninst -Quiet"
      InstallDate = (Get-Date).ToString('yyyyMMdd')
    }
    foreach ($k in $values.Keys) { Set-ItemProperty -Path $RegKey -Name $k -Value $values[$k] }
    New-ItemProperty -Path $RegKey -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $RegKey -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $RegKey -Name 'EstimatedSize' -Value $size -PropertyType DWord -Force | Out-Null
  }

  if ($temp) { Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue }

  # ------------------------------------------------------------------- done
  $how = switch ($mode) {
    'helper'  { "Paste a YouTube link to get its audio: the first time, Trim Bench asks once to download what it needs. Everything else works offline." }
    'offline' { "It runs in offline mode: everything works without internet except fetching YouTube links, which needs Python (python.org). Install Python and run this setup again to turn that on." }
    default   { "No Edge or Chrome was found, so it opens in your default browser." }
  }
  $answer = Show-Box "$AppName is installed.`n`n$how`n`nYou'll find it in the Start menu$(if (-not $NoDesktopShortcut -and -not $ShortcutDir) { ' and on your desktop' }). Open it now?" 'YesNo'
  if ($answer -eq 'Yes') { Start-Process -FilePath $links[0] }
  exit 0
} catch {
  Show-Box "$AppName couldn't be installed:`n`n$($_.Exception.Message)" 'OK' 'Error' | Out-Null
  exit 1
}
