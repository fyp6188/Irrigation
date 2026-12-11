; Irrigation Setup — launch app + optional browser-extension flag (IDM-style opt-in).
; Skip launch when electron-updater runs the installer with --updated.
!include "FileFunc.nsh"
!include "MUI2.nsh"

!macro customInstall
  ; Ask once during Setup (Yes = write flag for first app launch)
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Add Irrigation browser extension to Chrome / Edge?$\r$\n$\r$\nLike IDM / Foxit — optional. You can also choose later when the app starts." \
    IDNO irr_skip_ext
    FileOpen $0 "$INSTDIR\install-browser-extension.flag" w
    FileWrite $0 "1"
    FileClose $0
  irr_skip_ext:

  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${If} ${Errors}
    ExecShell "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}
!macroend
