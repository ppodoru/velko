import fs from 'node:fs';
import path from 'node:path';
import type { Session } from '../shared/types';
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
- 전체 예약 실행(Cron) 목록 조회: \`& $env:VELKO_TOOL list-crons\`
- 예약 실행(Cron) 조회: \`& $env:VELKO_TOOL get-cron [번호]\`
- 예약 실행(Cron) 설정·부분 수정:
  - 전체 지정: \`& $env:VELKO_TOOL set-cron <번호> "<표현식>" "<프롬프트>" [on|off]\`
  - 간편 켜기/끄기: \`& $env:VELKO_TOOL set-cron <번호> on|off\`
  - 부분 수정(원하는 옵션만 지정): \`& $env:VELKO_TOOL set-cron <번호> -Expression "<표현식>" -Prompt "<프롬프트>" -PromptFile "<UTF8파일>" -Enabled on|off -Notify on|off -SkipIfBusy on|off\`
- 다른 세션(#N)에 메시지 전달: \`& $env:VELKO_TOOL send-session <번호> "<메시지>"\`

사용자가 예약 실행(Cron)의 조회·설정·수정·해제를 요청하면 UI에서 수동으로 복사·변경하라고 안내하지 말고, 먼저 \`get-cron\`으로 현재 설정을 확인한 뒤 \`set-cron\`으로 직접 반영하고 변경 결과를 보고하세요.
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
  [Parameter(Position=4)][string]$Arg4,
  [string]$Expression,
  [string]$Prompt,
  [string]$PromptFile,
  [string]$Enabled,
  [string]$Notify,
  [string]$SkipIfBusy
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$baseUrl = "http://127.0.0.1:${bridgePort}"
$headers = @{ "X-Velko-Token" = "${bridgeToken}"; "Content-Type" = "application/json; charset=utf-8" }

function Parse-Toggle([string]$val) {
  if (-not $val) { return $null }
  $v = $val.Trim().ToLower()
  if ($v -in @("on", "true", "1", "yes", "enable", "enabled")) { return $true }
  if ($v -in @("off", "false", "0", "no", "disable", "disabled")) { return $false }
  throw "유효하지 않은 on/off 값입니다: $val"
}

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
  "list-crons" {
    $res = Invoke-RestMethod -Uri "$baseUrl/crons" -Headers $headers -Method Get
    $res | ConvertTo-Json -Depth 5
  }
  "get-cron" {
    $seq = if ($Arg1) { $Arg1 -replace '^#', '' } else { $env:VELKO_SESSION_SEQ }
    $res = Invoke-RestMethod -Uri "$baseUrl/sessions/$seq/cron" -Headers $headers -Method Get
    $res | ConvertTo-Json -Depth 5
  }
  "set-cron" {
    $payload = @{}
    $seq = $env:VELKO_SESSION_SEQ

    if ($Arg1 -match '^#?\\d+$') {
      $seq = $Arg1 -replace '^#', ''
      $posToggle = $null
      if ($Arg2 -and -not $Arg3 -and -not $Arg4 -and ($Arg2 -match '^(?i)(on|off|true|false)$')) {
        $posToggle = $Arg2
      } else {
        if ($Arg2 -and -not $Expression) { $Expression = $Arg2 }
        if ($Arg3 -and -not $Prompt) { $Prompt = $Arg3 }
        if ($Arg4 -and -not $Enabled) { $Enabled = $Arg4 }
      }
      if ($posToggle -and -not $Enabled) { $Enabled = $posToggle }
    } elseif ($Arg1 -and ($Arg1 -match '^(?i)(on|off|true|false)$') -and -not $Enabled) {
      $Enabled = $Arg1
    }

    if (-not $seq) {
      Write-Error "세션 번호를 지정하거나 VELKO_SESSION_SEQ 환경변수가 필요합니다."
      exit 1
    }

    if ($PromptFile) {
      if (-not (Test-Path -LiteralPath $PromptFile)) {
        Write-Error "PromptFile을 찾을 수 없습니다: $PromptFile"
        exit 1
      }
      $Prompt = [System.IO.File]::ReadAllText($PromptFile, [System.Text.Encoding]::UTF8)
    }

    if ($PSBoundParameters.ContainsKey('Expression') -or $Expression) { $payload["expression"] = $Expression }
    if ($PSBoundParameters.ContainsKey('Prompt') -or $PromptFile -or $Prompt) { $payload["prompt"] = $Prompt }
    if ($Enabled) { $payload["enabled"] = (Parse-Toggle $Enabled) }
    if ($Notify) { $payload["notify"] = (Parse-Toggle $Notify) }
    if ($SkipIfBusy) { $payload["skipIfBusy"] = (Parse-Toggle $SkipIfBusy) }

    if ($payload.Count -eq 0) {
      Write-Error "변경할 예약 항목이 없습니다. 예: set-cron <번호> on|off 또는 -Expression / -Prompt / -PromptFile / -Enabled / -Notify / -SkipIfBusy"
      exit 1
    }

    $body = $payload | ConvertTo-Json -Compress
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
    Write-Output "  list-crons"
    Write-Output "  get-cron [세션번호]"
    Write-Output "  set-cron <세션번호> on|off"
    Write-Output "  set-cron <세션번호> <표현식> <프롬프트> [on|off]"
    Write-Output "  set-cron [세션번호] [-Expression <expr>] [-Prompt <text> | -PromptFile <path>] [-Enabled on|off] [-Notify on|off] [-SkipIfBusy on|off]"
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

/**
 * `/cron [요청]` 슬래시 커맨드용 프롬프트 생성.
 * 대화가 길어져 컨텍스트가 압축된 세션에서도 외부 앱용 스킬(cweb 등) 대신
 * Velko 전용 도구($env:VELKO_TOOL)로 예약을 직접 조회·설정·수정하도록 안내한다.
 */
export function buildCronCommandPrompt(db: AppDatabase, session: Session, userRequest: string): string {
  const cfg = db.getConfig();
  const currentCron = db.getCron(session.id);
  const currentSummary = currentCron
    ? JSON.stringify(
        {
          seq: session.seq,
          enabled: currentCron.enabled,
          expression: currentCron.expression,
          notify: currentCron.notify,
          skipIfBusy: currentCron.skipIfBusy,
          nextRunAt: currentCron.nextRunAt ? new Date(currentCron.nextRunAt).toLocaleString('ko-KR') : null,
          lastError: currentCron.lastError,
          prompt: currentCron.prompt
        },
        null,
        2
      )
    : '설정된 예약 없음';

  const toolNotice = cfg.enableVelkoTools
    ? `## Velko 예약 실행(Cron) 도구 안내 (필독)
- 이 세션(#${session.seq})은 **Velko 데스크톱 앱** 안이며, 외부 플러그인/스킬(예: claude-web \`cron\`, \`CLAUDE_WEB_USER_ID\`, \`INTER_SESSION_URL\`)은 절대 사용하지 마세요.
- 반드시 환경변수 \`$env:VELKO_TOOL\` 을 PowerShell에서 호출해 예약 설정을 직접 조회·수정하세요.
  - 전체 예약 목록 조회: \`& $env:VELKO_TOOL list-crons\`
  - 특정 세션 예약 조회: \`& $env:VELKO_TOOL get-cron ${session.seq}\`
  - 간편 켜기/끄기: \`& $env:VELKO_TOOL set-cron ${session.seq} on\` 또는 \`off\`
  - 부분 수정(원하는 옵션만 전달): \`& $env:VELKO_TOOL set-cron ${session.seq} -Expression "<5필드 크론>" -Prompt "<프롬프트>" -Enabled on|off -Notify on|off -SkipIfBusy on|off\`
  - 긴 멀티라인 프롬프트 수정 시에는 임시 UTF-8 파일로 작성 후 \`-PromptFile "<파일경로>"\`로 전달하고 사용 후 임시 파일을 삭제하세요.
- 사용자가 변경을 요청했다면 UI에서 복사해 바꾸라고 안내하지 말고 **지금 바로 \`$env:VELKO_TOOL set-cron\`으로 직접 반영한 뒤** 변경된 내용(표현식·활성화 여부·다음 실행 시각·프롬프트 요약)을 보고하세요.`
    : `현재 Velko 설정에서 'Velko 전용 도구 활성화'가 꺼져 있습니다. 사용자에게 설정 → Velko 설정에서 'Velko 전용 도구 활성화'를 켜달라고 안내하거나, 현재 설정 내용을 참고해 답변하세요.`;

  const taskText = userRequest
    ? userRequest
    : `현재 세션(#${session.seq})의 예약 실행 설정 상태를 보기 좋게 요약해 주고, 변경할 항목이 있으면 알려달라고 안내해 주세요.`;

  return `[Velko /cron 예약 관리 요청]
현재 세션: #${session.seq} "${session.title}"

### 현재 DB에 저장된 이 세션(#${session.seq})의 예약 설정
\`\`\`json
${currentSummary}
\`\`\`

${toolNotice}

---
[사용자 요청]
${taskText}`;
}
