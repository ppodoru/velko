# Velko

**로컬 AI 에이전트 Windows 데스크톱 워크스페이스 (Antigravity · Codex CLI 지원)**

[![Latest Release](https://img.shields.io/github/v/release/ppodoru/velko?style=for-the-badge&label=%EC%B5%9C%EC%8B%A0%20%EB%B2%84%EC%A0%84%20%EB%B0%94%EB%A1%9C%20%EB%8B%A4%EC%9A%B4%EB%A1%9C%EB%93%9C&color=4f46e5)](https://github.com/ppodoru/velko/releases/latest/download/Velko-Setup.exe)

## 다운로드 및 설치

👉 **[Velko 최신 버전 설치 파일 바로 다운로드 (Velko-Setup.exe)](https://github.com/ppodoru/velko/releases/latest/download/Velko-Setup.exe)** · [전체 릴리즈 및 변경 내역 보기](https://github.com/ppodoru/velko/releases)

1. 위 링크로 내려받은 **`Velko-Setup.exe`** 를 실행합니다.
2. 웹서버·포트·SSL·로그인 서버 설정 없이 바로 설치되며, Windows 설정의 앱 목록에서 제거할 수 있습니다(삭제 시 대화 데이터 보존/삭제 선택 가능).
3. 새 버전이 나오면 **설정 → Velko 설정 → 업데이트 확인** 으로 새 버전을 확인하고, **업데이트** 를 누르면 진행률을 보며 설치됩니다.
4. 아무것도 설치되지 않은 Windows PC에서도 첫 실행 마법사에서 **원클릭 `agy` / `codex` 설치 → 계정 로그인 → 기본 작업 폴더(`Documents\velko\project`) 설정** 까지 한 번에 완료합니다.

## 주요 기능

- **멀티 에이전트 (Antigravity · OpenAI Codex CLI)**
  - 사이드바 `+ AGY` / `+ Codex` 버튼으로 에이전트별 세션 생성 및 필터링
  - `agy` 원클릭 공식 설치 및 Google 로그인, `@openai/codex` 원클릭 설치·업데이트 및 ChatGPT/API 로그인
  - 유휴 상태일 때 하루 1회 CLI 자동 업데이트
- **실시간 스트리밍 채팅**
  - Thinking 접기, 도구 호출 요약/펼치기(소요 시간·파라미터·출력), 중지, 응답 중 메시지 대기열
  - 첫 턴 완료 후 AI 요약 세션 제목 자동 생성(`/title` 로 재생성)
  - 메시지 점진 로딩(스크롤 시 이전 메시지 자동 로딩), 날짜 구분선, 스크롤 날짜 배지, 맨 아래로 버튼
- **응답 렌더링**
  - GitHub 스타일 마크다운(표 정렬, Alert 박스), 코드 하이라이팅, KaTeX 수식
  - GitHub 색상의 Mermaid 다이어그램, SVG, 로컬 이미지, 확대·축소 라이트박스
  - 응답 속 파일·폴더 링크 미리보기
  - **응답 표기·메모**: 문장을 드래그해 `✓ 동의` / `✗ 이의` / `? 질문` 표기와 메모를 남기고 다음 메시지로 이어 보내기
- **첨부**
  - 이미지 붙여넣기, 파일 드래그&드롭, 100KB 초과 붙여넣기 자동 파일 전환
  - 입력창·보낸 메시지의 첨부 파일 클릭 미리보기
- **세션 관리**
  - 카테고리(드래그&드롭), 핀, 보관함, 휴지통(되돌리기 토스트, 대화 없는 세션은 즉시 영구 삭제)
  - 세션·대화 전체 검색(`Ctrl+K`): 일치 문구 하이라이트, 검색된 메시지로 바로 이동
  - 새 세션 화면에서 사용 중·최근 작업 폴더 빠른 선택
  - 세션 간 협업: `/import #N`, `/connect #N 질문`, 대화 카드에서 해당 대화로 이동
  - 예약 실행(Cron), 시스템 트레이 상주, Windows 완료 알림
  - 전역 시스템 프롬프트 & Velko 전용 도구(세션 읽기/전달, 예약 실행 제어)
- **개발 도구**
  - 내장 파일 브라우저(코드·마크다운·이미지 미리보기, 탐색기 열기)
  - Git 브랜치 칩, 커밋 히스토리, 작업 중 변경(diff) 컬러 뷰어
  - 실시간 쿼터 조회 + 사용량 보고서(일별 토큰 차트, 모델별 사용량, CSV 내보내기)
- **화면**
  - 통합 타이틀바, 다크 / 라이트 / 시스템 테마
  - 사이드바 크기 조절·접기(`Ctrl+B`), 키보드 단축키 도움말(`?`)

## 개발 및 빌드

```powershell
# 의존성 설치
npm install

# 타입 체크
npm run check

# 앱 실행
npm start

# Windows NSIS 설치 파일 빌드 (release/Velko-Setup-v<버전>.exe)
npm run pack:installer
```

`v*` 태그를 푸시하면 GitHub Actions 가 설치 파일을 빌드해 릴리즈에 올립니다.

## 데이터 저장 위치

설치된 `Velko.exe` 는 `%APPDATA%\velko\data` 폴더에 SQLite DB(`velko.db`), 첨부파일(`attachments/`), 로그를 저장합니다. 앱 업데이트나 재설치 시에도 대화 기록이 유지되며, 앱 제거 시 대화 데이터를 함께 삭제할지 선택할 수 있습니다.

## 라이선스

Velko는 **[GNU General Public License v3.0 (GPL-3.0)](LICENSE)** 라이선스 하에 배포됩니다.

- 자유롭게 사용·수정·재배포할 수 있으며, 수정된 버전을 배포할 경우 동일한 GPL-3.0 라이선스로 소스코드를 공개해야 합니다.
- Velko는 사용자의 로컬 PC에 설치된 공식 CLI(`agy`, `codex`)를 실행하는 워크스페이스 UI이며, 각 에이전트 서비스의 이용은 해당 제공사(Google · OpenAI)의 이용약관을 따릅니다.
