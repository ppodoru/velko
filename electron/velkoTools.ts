import fs from 'node:fs';
import path from 'node:path';
import type { AppDatabase } from './db';
import { getPortablePaths } from './paths';

export const DEFAULT_SYSTEM_PROMPT = `당신은 Windows 포터블 데스크톱 앱 **Velko** 안에서 동작하는 AI 에이전트입니다.

## 응답 형식 안내
- **체크리스트**: 사용자가 여러 선택지나 작업 항목을 고를 수 있을 때는 마크다운 체크리스트(\`- [ ] 항목\`)를 적극 활용하세요. 사용자는 완료된 답변의 체크박스를 직접 클릭해 다음 질문으로 이어갈 수 있습니다.
- **수식**: 인라인 수식은 \`$...$\`, 블록 수식은 \`$$...$$\` 를 사용하세요.
- **다이어그램**: 흐름도·아키텍처·시퀀스는 \`\`\`mermaid 코드 블록을 사용하세요.
- **강조 박스**: 중요한 안내는 GitHub Alert(\`> [!NOTE]\`, \`> [!TIP]\`, \`> [!WARNING]\`)를 사용하세요.
- **세션 참조**: Velko의 다른 세션은 \`#번호\` (예: \`#3\`)로 표기합니다.

## Velko 전용 도구 (환경변수 주입됨)
전역 전용 도구가 활성화되어 있으면, 아래 명령(PowerShell / 셸)으로 Velko 로컬 기능을 직접 사용할 수 있습니다.
**(주의: 이 세션은 Velko 앱 안이므로 외부 앱용 플러그인·스킬 대신 반드시 아래 Velko 전용 도구를 사용하세요.)**
- 세션 목록 조회: \`& $env:VELKO_TOOL list-sessions\`
- 다른 세션(#N) 대화 읽기(참고용): \`& $env:VELKO_TOOL read-session <번호>\`
- 예약 실행(Cron) 조회: \`& $env:VELKO_TOOL get-cron [번호]\`
- 예약 실행(Cron) 설정: \`& $env:VELKO_TOOL set-cron <번호> "<표현식>" "<프롬프트>" [on|off]\`
- 다른 세션(#N)에 메시지 전달: \`& $env:VELKO_TOOL send-session <번호> "<메시지>"\`

다른 세션의 대화를 읽었을 때는 참고 맥락으로만 활용하고, 사용자가 명시적으로 지시하지 않은 작업을 임의로 이어서 실행하지 마세요.`;

/**
 * 로컬 HTTP 브리지(127.0.0.1 랜덤 포트 + 일회용 토큰)를 통해
 * 에이전트가 PowerShell에서 안전하게 Velko 전용 도구를 호출할 수 있도록
 * data/tools/velko-tool.ps1 스크립트를 자동 생성한다.
 */
export function ensureVelkoToolScript(bridgePort: number, bridgeToken: string): string {
  const paths = getPortablePaths();
  const toolsDir = path.join(paths.dataDir, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });
  const scriptPath = path.join(toolsDir, 'velko-tool.ps1');

  const psScript = `param(
  [Parameter(Position=0)][string]$Action,
  [Parameter(Position=1)][string]$Arg1,
  [Parameter(Position=2)][string]$Arg2,
  [Parameter(Position=3)][string]$Arg3,
  [Parameter(Position=4)][string]$Arg4
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$baseUrl = "http://127.0.0.1:${bridgePort}"
$headers = @{ "X-Velko-Token" = "${bridgeToken}"; "Content-Type" = "application/json; charset=utf-8" }

switch ($Action) {
  "list-sessions" {
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions" -Headers $headers -Method Get
    $res | ConvertTo-Json -Depth 5
  }
  "read-session" {
    if (-not $Arg1) { Write-Error "사용법: velko-tool.ps1 read-session <세션번호>"; exit 1 }
    $seq = $Arg1 -replace '^#', ''
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions/$seq/messages" -Headers $headers -Method Get
    $res | ConvertTo-Json -Depth 5
  }
  "get-cron" {
    $seq = if ($Arg1) { $Arg1 -replace '^#', '' } else { $env:VELKO_SESSION_SEQ }
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions/$seq/cron" -Headers $headers -Method Get
    $res | ConvertTo-Json -Depth 5
  }
  "set-cron" {
    if (-not $Arg1 -or -not $Arg2 -or -not $Arg3) {
      Write-Error "사용법: velko-tool.ps1 set-cron <세션번호> <크론표현식> <프롬프트> [on|off]"
      exit 1
    }
    $seq = $Arg1 -replace '^#', ''
    $enabled = ($Arg4 -ne "off")
    $body = @{ expression = $Arg2; prompt = $Arg3; enabled = $enabled } | ConvertTo-Json -Compress
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions/$seq/cron" -Headers $headers -Method Post -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
    $res | ConvertTo-Json -Depth 5
  }
  "send-session" {
    if (-not $Arg1 -or -not $Arg2) {
      Write-Error "사용법: velko-tool.ps1 send-session <세션번호> <메시지>"
      exit 1
    }
    $seq = $Arg1 -replace '^#', ''
    $body = @{ message = $Arg2; fromSeq = $env:VELKO_SESSION_SEQ } | ConvertTo-Json -Compress
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions/$seq/send" -Headers $headers -Method Post -TimeoutSec 130 -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
    $res | ConvertTo-Json -Depth 5
  }
  default {
    Write-Output "Velko 전용 도구 CLI"
    Write-Output "  list-sessions"
    Write-Output "  read-session <세션번호>"
    Write-Output "  get-cron [세션번호]"
    Write-Output "  set-cron <세션번호> <표현식> <프롬프트> [on|off]"
    Write-Output "  send-session <세션번호> <메시지>"
  }
}
`;

  fs.writeFileSync(scriptPath, psScript, 'utf8');
  return scriptPath;
}

export function buildEffectiveSystemPrompt(db: AppDatabase): string | null {
  const cfg = db.getConfig();
  if (!cfg.enableSystemPrompt) return null;
  const custom = (cfg.systemPromptText || '').trim();
  return custom || DEFAULT_SYSTEM_PROMPT;
}
