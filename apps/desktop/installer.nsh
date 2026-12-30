; Artex before the desktop app was installed from a zip by a PowerShell script, into the same folder. Clear what that
; left (its own Node, launcher and setup files) and its Apps & features entry; projects are never touched.
!macro customInstall
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\setup"
  Delete "$INSTDIR\Artex.vbs"
  Delete "$INSTDIR\Install.cmd"
  Delete "$INSTDIR\README.txt"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Artex"
!macroend
