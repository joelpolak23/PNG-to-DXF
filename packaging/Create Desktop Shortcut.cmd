@echo off
setlocal
set "PNGDXF_PACKAGE_HTML=%~dp0png-to-dxf.html"
powershell.exe -NoLogo -NoProfile -Command "$ErrorActionPreference = 'Stop'; try { $source = $env:PNGDXF_PACKAGE_HTML; if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw 'Extract the ZIP first and keep this file beside png-to-dxf.html.' }; $desktop = [Environment]::GetFolderPath('DesktopDirectory'); if (-not $desktop -or -not (Test-Path -LiteralPath $desktop -PathType Container)) { throw 'Windows did not return an available desktop folder.' }; $folder = Join-Path $env:LOCALAPPDATA 'PNG to DXF'; $app = Join-Path $folder 'png-to-dxf.html'; $link = Join-Path $desktop 'PNG to DXF.lnk'; $shell = New-Object -ComObject WScript.Shell; $shortcut = $shell.CreateShortcut($link); if ((Test-Path -LiteralPath $link) -and $shortcut.TargetPath -ne $app) { throw 'A different PNG to DXF shortcut already exists. Rename it before creating this shortcut.' }; New-Item -Path $folder -ItemType Directory -Force | Out-Null; if ($source -ne $app) { Copy-Item -LiteralPath $source -Destination $app -Force }; $shortcut.TargetPath = $app; $shortcut.WorkingDirectory = $folder; $shortcut.Description = 'Convert PNG images to DXF locally'; $shortcut.Save(); Write-Host 'Ready. Open PNG to DXF from your desktop.' } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 (
  echo The desktop shortcut could not be created.
  pause
  exit /b 1
)
pause

