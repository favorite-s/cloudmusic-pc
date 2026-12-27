; 云盘音乐 · 电脑版 · 原创作者：栖叶 · Copyright (c) 2026 栖叶 · MIT License
; 云音乐电脑版安装程序自定义脚本
; - 默认安装到 D:\CloudMusicPC（D 盘存在时；D:\CloudMusic 是本机网易云音乐目录，绝对不能覆盖）
; - 用户可以在自绘的“选择安装位置”页修改目录
; - 如果只选了盘符根目录（例如 D:\），自动生成 CloudMusicPC 文件夹
; - 如果 /D= 或注册表里已有安装位置，则沿用，不强行跳盘

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"

!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"

!ifndef BUILD_UNINSTALLER

  Var CmDirPage
  Var CmDirEdit
  Var CmDirBrowse
  Var CmDirInput
  Var CmDirLen

  ; 首次安装（没有注册表安装记录、也不是 /D 指定了自定义目录）时，
  ; 把内置默认目录（LocalAppData\Programs 或 Program Files 下的 CloudMusicPC）
  ; 改为 D:\CloudMusicPC。要在安装模式页之后再次调用，因为该页会重置 $INSTDIR。
  Function CmSetDefaultDirIfFresh
    ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $R9 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R8 != ""
      Return
    ${EndIf}
    ${If} $R9 != ""
      Return
    ${EndIf}
    StrCpy $0 "$LocalAppData\Programs\${APP_FILENAME}"
    StrCpy $1 "$PROGRAMFILES64\${APP_FILENAME}"
    StrCpy $2 "$PROGRAMFILES\${APP_FILENAME}"
    StrCpy $3 "0"
    ${If} $INSTDIR == $0
      StrCpy $3 "1"
    ${ElseIf} $INSTDIR == $1
      StrCpy $3 "1"
    ${ElseIf} $INSTDIR == $2
      StrCpy $3 "1"
    ${ElseIf} $INSTDIR == ""
      StrCpy $3 "1"
    ${EndIf}
    ${If} $3 == "1"
      System::Call 'kernel32::GetDriveTypeW(w "D:\") i.r0'
      ${If} $0 == 2
      ${OrIf} $0 == 3
      ${OrIf} $0 == 4
      ${OrIf} $0 == 6
        StrCpy $INSTDIR "D:\CloudMusicPC"
      ${EndIf}
    ${EndIf}
  FunctionEnd

  ; 输入在 $CmDirInput，输出也写回 $CmDirInput。
  ; 规则：去掉多余末尾反斜杠；如果结果只是盘符（D: 或 D:\），自动补 \CloudMusicPC。
  Function CmNormalizePath
    ; 去掉包裹引号
    StrCpy $0 $CmDirInput 1
    StrCmp $0 '"' 0 CmNoQuoteLead
      StrCpy $CmDirInput $CmDirInput -1 1
    CmNoQuoteLead:
    StrCpy $0 $CmDirInput 1 -1
    StrCmp $0 '"' 0 CmNoQuoteTrail
      StrCpy $CmDirInput $CmDirInput -1
    CmNoQuoteTrail:
    ; 去掉末尾多余反斜杠，但保留 D:\ 这种根路径
    CmTrimLoop:
      StrLen $CmDirLen $CmDirInput
      IntCmp $CmDirLen 3 CmTrimDone CmTrimDone
      StrCpy $0 $CmDirInput 1 -1
      StrCmp $0 "\" 0 CmTrimDone
      StrCpy $CmDirInput $CmDirInput -1
      Goto CmTrimLoop
    CmTrimDone:
    ; 判断是不是盘符根路径
    StrLen $CmDirLen $CmDirInput
    StrCpy $0 $CmDirInput 1 1
    StrCmp $0 ":" 0 CmNormalizeDone
    IntCmp $CmDirLen 2 CmIsRoot
    IntCmp $CmDirLen 3 CmIsRoot
    Goto CmNormalizeDone
    CmIsRoot:
      StrCpy $1 $CmDirInput 1 -1
      StrCmp $1 "\" 0 CmRootNoSlash
        StrCpy $CmDirInput $CmDirInput -1
      CmRootNoSlash:
        StrCpy $CmDirInput "$CmDirInput\CloudMusicPC"
    CmNormalizeDone:
  FunctionEnd

  Function CmDirOnBrowse
    Pop $0 ; 按钮句柄
    nsDialogs::SelectFolderDialog "选择安装位置" "$INSTDIR"
    Pop $0
    ${If} $0 != "error"
    ${AndIf} $0 != ""
      StrCpy $CmDirInput "$0"
      Call CmNormalizePath
      ${NSD_SetText} $CmDirEdit "$CmDirInput"
      StrCpy $INSTDIR "$CmDirInput"
    ${EndIf}
  FunctionEnd

  Function CmDirPageShow
    ; 安装模式页可能把 $INSTDIR 重置成内置默认目录，这里再应用一次 D 盘默认值。
    Call CmSetDefaultDirIfFresh
    StrCpy $CmDirInput "$INSTDIR"
    Call CmNormalizePath
    StrCpy $INSTDIR "$CmDirInput"
    !insertmacro MUI_HEADER_TEXT "选择安装位置" "选择 云音乐 要安装到的文件夹。"
    nsDialogs::Create 1018
    Pop $CmDirPage
    ${If} $CmDirPage == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0u 0u 300u 34u "可以直接输入路径，或点“浏览”选择。若只填盘符（如 D:\），会自动生成 CloudMusicPC 文件夹，不会装到盘符根目录。"
    Pop $0
    ${NSD_CreateText} 0u 44u 214u 14u "$INSTDIR"
    Pop $CmDirEdit
    ${NSD_CreateButton} 220u 44u 80u 14u "浏览..."
    Pop $CmDirBrowse
    ${NSD_OnClick} $CmDirBrowse CmDirOnBrowse
    ${NSD_CreateLabel} 0u 68u 300u 42u "默认：D:\CloudMusicPC。数据、登录态与缓存默认保存在 D:\CloudMusicData；下载文件夹和缓存文件夹可以在软件的“设置”里修改。"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function CmDirPageLeave
    ${NSD_GetText} $CmDirEdit $CmDirInput
    Call CmNormalizePath
    ${If} $CmDirInput == ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "请先选择或输入安装文件夹。"
      Abort
    ${EndIf}
    ; 只接受盘符绝对路径或 UNC 路径
    StrCpy $0 $CmDirInput 1 1
    StrCpy $1 $CmDirInput 2
    ${If} $0 != ":"
    ${AndIf} $1 != "\\"
      MessageBox MB_OK|MB_ICONEXCLAMATION "请输入完整的安装路径，例如 D:\CloudMusicPC。"
      Abort
    ${EndIf}
    StrCpy $INSTDIR "$CmDirInput"
  FunctionEnd

  !macro customPageAfterChangeDir
    Page custom CmDirPageShow CmDirPageLeave
  !macroend

  !macro customInit
    Call CmSetDefaultDirIfFresh
    ; /D=D:\ 这类盘符根目录也自动补文件夹
    StrCpy $CmDirInput "$INSTDIR"
    Call CmNormalizePath
    StrCpy $INSTDIR "$CmDirInput"
  !macroend

!endif
