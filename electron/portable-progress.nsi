!include "common.nsh"
!include "extractAppPackage.nsh"

CRCCheck off
WindowIcon Off
AutoCloseWindow True
RequestExecutionLevel ${REQUEST_EXECUTION_LEVEL}

Function .onInit
  SetSilent silent
  !insertmacro check64BitAndSetRegView
FunctionEnd

Section
  InitPluginsDir
  Delete "$PLUGINSDIR\loader.done"
  Delete "$PLUGINSDIR\app.ready"
  Delete "$PLUGINSDIR\loader.closed"
  File /oname=$PLUGINSDIR\AutosubscriberLoader.exe "${PROJECT_DIR}\electron\loader\AutosubscriberLoader.exe"
  File /oname=$PLUGINSDIR\loader-logo.png "${PROJECT_DIR}\static\branding\autosubscriber-logo.png"

  System::Call 'kernel32::GetCurrentProcessId() i .r2'
  StrCpy $3 "0"
  ClearErrors
  Exec '"$PLUGINSDIR\AutosubscriberLoader.exe" "$PLUGINSDIR\loader.done" "$PLUGINSDIR\app.ready" "$PLUGINSDIR\loader.closed" "$PLUGINSDIR\loader-logo.png" "$2"'
  IfErrors loaderFailed loaderStarted
  loaderFailed:
    Goto loaderLaunchFinished
  loaderStarted:
    StrCpy $3 "1"
  loaderLaunchFinished:

  StrCpy $INSTDIR "$PLUGINSDIR\app"
  !ifdef UNPACK_DIR_NAME
    StrCpy $INSTDIR "$TEMP\${UNPACK_DIR_NAME}"
  !endif

  RMDir /r $INSTDIR
  SetOutPath $INSTDIR

  !ifdef APP_DIR_64
    !ifdef APP_DIR_ARM64
      !ifdef APP_DIR_32
        ${if} ${IsNativeARM64}
          File /r "${APP_DIR_ARM64}\*.*"
        ${elseif} ${RunningX64}
          File /r "${APP_DIR_64}\*.*"
        ${else}
          File /r "${APP_DIR_32}\*.*"
        ${endIf}
      !else
        ${if} ${IsNativeARM64}
          File /r "${APP_DIR_ARM64}\*.*"
        ${else}
          File /r "${APP_DIR_64}\*.*"
        ${endIf}
      !endif
    !else
      !ifdef APP_DIR_32
        ${if} ${RunningX64}
          File /r "${APP_DIR_64}\*.*"
        ${else}
          File /r "${APP_DIR_32}\*.*"
        ${endIf}
      !else
        File /r "${APP_DIR_64}\*.*"
      !endif
    !endif
  !else
    !ifdef APP_DIR_32
      File /r "${APP_DIR_32}\*.*"
    !else
      !insertmacro extractEmbeddedAppPackage
    !endif
  !endif

  FileOpen $0 "$PLUGINSDIR\loader.done" w
  FileWrite $0 "done"
  FileClose $0

  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_APP_FILENAME", "${APP_FILENAME}").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("AUTOSUBSCRIBER_LOADER_READY_FILE", "$PLUGINSDIR\app.ready").r0'
  ${StdUtils.GetAllParameters} $R0 0

  ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R0' $0
  SetErrorLevel $0

  StrCmp $3 "1" 0 loaderWaitFinished
  StrCpy $1 0
  loaderWait:
    IfFileExists "$PLUGINSDIR\loader.closed" loaderWaitFinished
    Sleep 25
    IntOp $1 $1 + 1
    IntCmp $1 400 loaderWaitFinished loaderWait loaderWaitFinished
  loaderWaitFinished:

  SetOutPath $EXEDIR
  RMDir /r $INSTDIR
SectionEnd
