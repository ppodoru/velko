!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION "Velko의 대화 기록, 첨부파일 및 설정($APPDATA\Velko)도 함께 삭제하시겠습니까?$\r$\n$\r$\n재설치 시 기존 대화를 유지하려면 '아니요'를 선택하세요." /SD IDNO IDNO skip_delete_data
      RMDir /r "$APPDATA\Velko"
    skip_delete_data:
  ${endIf}
!macroend