$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Test-Path "node_modules\electron\dist\electron.exe")) {
    Write-Host "Electron 바이너리를 준비합니다..." -ForegroundColor Cyan
    node node_modules/electron/install.js
}

Write-Host "Velko 빌드 및 Windows 포터블 ZIP 패키징을 시작합니다..." -ForegroundColor Cyan
npm run pack:portable

Write-Host "`n완료! 결과물:" -ForegroundColor Green
Get-ChildItem -Path "release" -Filter "*.zip" | Format-Table Name, @{Name="Size(MB)";Expression={[math]::Round($_.Length/1MB, 1)}}, LastWriteTime
