# Creates the "Artex" shortcut on the Desktop and in the Start menu, and opens .artex files with Artex, running the
# desktop app straight from this repo (apps/desktop with the built server and interface), so pnpm build updates it.
# For other computers use pnpm package. Run via: pnpm shortcut   (builds first)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root 'apps\desktop\node_modules\electron\dist\electron.exe'
$app = Join-Path $root 'apps\desktop'
if (-not (Test-Path (Join-Path $root 'apps\server\dist\server.mjs'))) { throw "Build first: apps\server\dist\server.mjs is missing (run pnpm build)" }
# pnpm install does not always download Electron's binary: fetch it here.
if (-not (Test-Path $electron)) {
  node (Join-Path $root 'apps\desktop\node_modules\electron\install.js')
  if (-not (Test-Path $electron)) { throw "Electron's binary is missing: run pnpm install, then node apps\desktop\node_modules\electron\install.js" }
}
$icon = Join-Path $root 'scripts\AssetStudio.ico'

# The earlier browser-window launcher is gone.
$old = Join-Path $env:LOCALAPPDATA 'AssetStudio'
foreach ($f in 'AssetStudio.vbs', 'AssetStudio-open.vbs') { Remove-Item (Join-Path $old $f) -ErrorAction SilentlyContinue }

$shell = New-Object -ComObject WScript.Shell
$targets = @(
  [Environment]::GetFolderPath('Desktop'),
  (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs')
)
foreach ($folder in $targets) {
  # The app was called Asset Studio before: replace its old shortcut.
  $oldLnk = Join-Path $folder 'Asset Studio.lnk'
  if (Test-Path $oldLnk) { Remove-Item $oldLnk }
  $lnk = $shell.CreateShortcut((Join-Path $folder 'Artex.lnk'))
  $lnk.TargetPath = $electron
  $lnk.Arguments = '"' + $app + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = $icon + ',0'
  $lnk.Description = 'Artex: concept and 3D asset images'
  $lnk.Save()
  Write-Host "Shortcut: $(Join-Path $folder 'Artex.lnk')"
}

# .artex files (a packed project, or the project.artex in a project folder) open in Artex: double-click or Open with.
# Registered for this user only (HKCU), so no admin rights are needed.
$classes = 'HKCU:\Software\Classes'
$progId = 'Artex.Project'
New-Item -Force (Join-Path $classes '.artex') | Out-Null
Set-ItemProperty (Join-Path $classes '.artex') -Name '(default)' -Value $progId
New-Item -Force (Join-Path $classes "$progId\DefaultIcon") | Out-Null
Set-ItemProperty (Join-Path $classes $progId) -Name '(default)' -Value 'Artex project'
Set-ItemProperty (Join-Path $classes "$progId\DefaultIcon") -Name '(default)' -Value ($icon + ',0')
New-Item -Force (Join-Path $classes "$progId\shell\open\command") | Out-Null
Set-ItemProperty (Join-Path $classes "$progId\shell\open\command") -Name '(default)' -Value ('"' + $electron + '" "' + $app + '" "%1"')
Write-Host ".artex files open with Artex"

# The `artex` command (scripts\artex.mjs) for agents and terminals, in npm's global folder, which Node puts on PATH:
# a .cmd for cmd and PowerShell, a shell script for Git Bash.
$bin = Join-Path $env:APPDATA 'npm'
New-Item -ItemType Directory -Force $bin | Out-Null
$cli = Join-Path $root 'scripts\artex.mjs'
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $bin 'artex.cmd'), "@node `"$cli`" %*`r`n", $utf8)
[IO.File]::WriteAllText((Join-Path $bin 'artex'), "#!/bin/sh`nexec node '$($cli -replace '\\','/')' `"`$@`"`n", $utf8)
Write-Host "Command: artex ($bin)"

# The skill that tells agents about it: ~\.agents\skills (Codex and others), linked for Claude Code.
$skill = Join-Path $env:USERPROFILE '.agents\skills\artex'
New-Item -ItemType Directory -Force $skill | Out-Null
Copy-Item (Join-Path $root 'skills\artex\SKILL.md') $skill -Force
$claude = Join-Path $env:USERPROFILE '.claude\skills'
if ((Test-Path $claude) -and -not (Test-Path (Join-Path $claude 'artex'))) {
  New-Item -ItemType Junction -Path (Join-Path $claude 'artex') -Target $skill | Out-Null
}
Write-Host "Skill: $skill"
