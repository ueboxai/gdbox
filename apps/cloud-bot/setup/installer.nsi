Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
Name "GDBox Bot 工作台"
OutFile "${OUTPUT}"
VIProductVersion "0.4.2.0"
VIAddVersionKey /LANG=2052 "ProductName" "GDBox Bot 工作台"
VIAddVersionKey /LANG=2052 "FileDescription" "GDBox 自托管工作台安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "0.4.2"
VIAddVersionKey /LANG=2052 "ProductVersion" "0.4.2"
VIAddVersionKey /LANG=2052 "LegalCopyright" "GDBox contributors"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\GDBoxBot"
ShowInstDetails show
SetCompressor zlib
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION OpenDashboard
!define MUI_FINISHPAGE_RUN_TEXT "打开 Bot 工作台"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

Function OpenDashboard
  Exec '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\launch.py"'
FunctionEnd

Section
  SetShellVarContext current
  InitPluginsDir
  IfFileExists "$PROGRAMFILES64\Docker\Docker\resources\bin\docker.exe" docker_ok
  nsExec::ExecToStack 'where.exe docker'
  Pop $0
  Pop $1
  StrCmp $0 0 docker_ok
  IfSilent docker_unavailable
  MessageBox MB_YESNO|MB_ICONQUESTION "工作台需要 Docker Desktop 运行 Linux 桌面。现在通过 Windows 软件包管理器安装 Docker Desktop 吗？完成首次设置后可继续。 " IDNO docker_unavailable
  ExecWait '"$LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" install --id Docker.DockerDesktop --exact --source winget --interactive' $0
  StrCmp $0 0 docker_ok
  docker_unavailable:
    SetErrorLevel 2
    IfSilent +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "请先安装 Docker Desktop，启用 Linux 容器。如 Windows 要求重启，重启后双击此安装包即可继续。"
    Abort
  docker_ok:
  SetOutPath "$INSTDIR"
  SetOverwrite ifdiff
  File /r "${KIT}\*"
  SetOutPath "$PLUGINSDIR"
  ExecWait '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\launch.py" --check-images' $0
  StrCmp $0 0 images_ready
  SetCompress off
  File /oname=desktop-images.tar.gz "${IMAGES}"
  images_ready:
  DetailPrint "正在准备 GNOME 工作台并连接 GDBox；第一次导入桌面镜像可能需要几分钟。"
  ExecWait '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\launch.py" --images "$PLUGINSDIR\desktop-images.tar.gz" --quiet' $0
  StrCmp $0 0 ready
    SetErrorLevel 3
    IfSilent +3
    MessageBox MB_YESNO|MB_ICONSTOP "工作台启动失败。现在打开本次错误详情？解决后可重新运行本安装包。" IDNO +2
    Exec 'notepad.exe "$LOCALAPPDATA\GDBoxBot\data\last-start-error.txt"' 
    Abort
  ready:
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\737289f6-4a8d-59ff-b07e-32dc723ee55e" "DisplayName"
  StrCmp $0 "GODOT BOX" desktop_present
  IfFileExists "$LOCALAPPDATA\Programs\gdbox\gdbox.exe" desktop_present
  IfFileExists "$PROGRAMFILES64\gdbox\gdbox.exe" desktop_present desktop_install
  desktop_present:
  IfSilent desktop_done
  ReadRegStr $0 HKCU "Software\GDBoxBot" "PairedDesktopBuild"
  StrCmp $0 "${DESKTOP_BUILD}" desktop_done
  MessageBox MB_YESNO|MB_ICONQUESTION "检测到现有 GDBox。是否安装本包配套版，让 ReBox 会话列表直接显示你的工作台？请先保存正在编辑的内容。选择否将保留现有 GDBox，可通过支持 MCP 的版本使用工作台工具。" IDNO desktop_done
  desktop_install:
  DetailPrint "安装配套 GDBox 桌面应用"
  File /oname=gdbox-setup.exe "${GDBOX_SETUP}"
  ExecWait '"$PLUGINSDIR\gdbox-setup.exe" /S' $0
  StrCmp $0 0 desktop_installed
    IfSilent desktop_done
    MessageBox MB_OK|MB_ICONEXCLAMATION "工作台已安装。GDBox 安装未完成，可从 GDBox 官网安装后继续连接。"
    Goto desktop_done
  desktop_installed:
  WriteRegStr HKCU "Software\GDBoxBot" "PairedDesktopBuild" "${DESKTOP_BUILD}"
  desktop_done:
  CreateDirectory "$SMPROGRAMS\GDBox Bot"
  CreateShortcut "$SMPROGRAMS\GDBox Bot\打开工作台.lnk" "$INSTDIR\python\pythonw.exe" '"$INSTDIR\launch.py"'
  CreateShortcut "$DESKTOP\GDBox Bot 工作台.lnk" "$INSTDIR\python\pythonw.exe" '"$INSTDIR\launch.py"'
  CreateShortcut "$SMSTARTUP\GDBox Bot.lnk" "$INSTDIR\python\pythonw.exe" '"$INSTDIR\launch.py" --quiet'
  WriteRegStr HKCU "Software\Classes\gdbox-workbench" "" "URL:GDBox Workbench"
  WriteRegStr HKCU "Software\Classes\gdbox-workbench" "URL Protocol" ""
  ; Only the installed launcher runs. URI arguments never reach the process.
  WriteRegStr HKCU "Software\Classes\gdbox-workbench\shell\open\command" "" '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\launch.py"'
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GDBoxBotWorkstation" "DisplayVersion" "0.4.2"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GDBoxBotWorkstation" "DisplayName" "GDBox Bot 工作台"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GDBoxBotWorkstation" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  IfSilent +3
  MessageBox MB_OKCANCEL "请先结束 Bot 任务并关闭 GDBox。卸载将移除本机入口和连接配置；Docker 镜像、桌面和工程数据将保留。" IDOK +2
  Abort
  ExecWait '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\unlink.py"' $0
  StrCmp $0 0 unlink_ok
  IfSilent +2
  MessageBox MB_OK|MB_ICONSTOP "请关闭使用工作台的 GDBox，待任务结束后重试。"
  SetErrorLevel 4
  Abort
  unlink_ok:
  Delete "$SMPROGRAMS\GDBox Bot\打开工作台.lnk"
  RMDir "$SMPROGRAMS\GDBox Bot"
  Delete "$SMSTARTUP\GDBox Bot.lnk"
  Delete "$DESKTOP\GDBox Bot 工作台.lnk"
  !include "${REMOVE}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GDBoxBotWorkstation"
  ReadRegStr $0 HKCU "Software\Classes\gdbox-workbench\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\python\pythonw.exe" -B "$INSTDIR\launch.py"' 0 +2
  DeleteRegKey HKCU "Software\Classes\gdbox-workbench"
  DeleteRegKey HKCU "Software\GDBoxBot"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
