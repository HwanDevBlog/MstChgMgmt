# MstChgMgmt

[![Backend CI](https://github.com/HwanDevBlog/MstChgMgmt/actions/workflows/backend-ci.yml/badge.svg)](https://github.com/HwanDevBlog/MstChgMgmt/actions/workflows/backend-ci.yml)
[![Frontend CI](https://github.com/HwanDevBlog/MstChgMgmt/actions/workflows/frontend-ci.yml/badge.svg)](https://github.com/HwanDevBlog/MstChgMgmt/actions/workflows/frontend-ci.yml)

장비 기준정보를 CSV로 일괄 변경할 때 필요한 검증, 승인, 반영 과정을 다루는 개인 프로젝트입니다.

![승인 대기 화면](docs/images/approval-review.png)

승인자가 제출된 변경 내용을 검토하는 화면입니다.

다음 문제를 코드와 테스트로 확인하는 데 초점을 맞췄습니다.

- 잘못된 형식이나 중복 장비 코드가 포함된 CSV를 찾아내는가
- 로그인한 사용자가 자신의 변경 요청만 작성하고 조회할 수 있는가
- 계정이 비활성화되거나 역할이 회수되면 기존 세션의 접근도 차단되는가
- 승인자가 검토한 내용과 실제 DB에 반영되는 내용이 일치하는가

## 구현 범위

- 세션 로그인과 CSRF 검사, 역할별 접근 제어(요청자, 승인자, 조회자)
- CSV 업로드와 형식, 필드, 중복 검증
- 신규, 변경, 변경 없음 분류와 변경 전후 값 비교
- 제출 내용을 고정하는 불변 제출본과 내용 해시
- 승인과 기준정보 반영, 반려, 철회, 새 리비전 작성
- 리비전과 실제 변경 이력 조회
- Gemini 기반 도움말 챗봇
- React 기반 화면
- GitHub Actions 백엔드, 프론트엔드 자동 테스트

## 핵심 설계

### 변경 요청과 리비전

`ChangeRequest`는 작성자와 현재 리비전을 가리키고, `ChangeRevision`은 리비전 번호, 상태, 변경 사유를 보관합니다.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> SUBMITTED: 제출
    SUBMITTED --> APPLIED: 승인과 DB 반영
    SUBMITTED --> REJECTED: 반려
    SUBMITTED --> WITHDRAWN: 철회
```

반려하거나 철회한 리비전은 그대로 보존하고, 다시 작성할 때는 새 `DRAFT` 리비전을 만듭니다. 새 리비전에는 사유와 원본 파일을 복사하고 검증은 다시 수행합니다.

### 인증과 접근 권한

- 작성자와 승인자는 요청 본문이 아니라 로그인 세션에서 가져옵니다.
- URL별 역할 검사와 요청별 소유권 검사를 함께 적용합니다.
- API를 호출할 때마다 계정 상태와 역할을 DB에서 다시 확인합니다.
- 요청자와 승인자 역할을 모두 가진 계정도 자신의 요청은 승인하거나 반려할 수 없습니다.

### CSV 검증

- UTF-8, 1MiB, 200행까지 허용하고 헤더, 필드 형식, 파일 안의 중복 장비 코드를 검사합니다. 빈칸이나 대소문자는 자동으로 고치지 않습니다.
- 파일을 교체하면 이전 검증 결과를 버립니다. 화면이 보낸 파일 ID가 현재 파일과 다르면 `409`로 거절합니다.
- 검증한 뒤 기준정보가 바뀌면 다시 검증하도록 안내합니다.
- 금액과 버전은 JSON 문자열로 전달하고 화면에서 `bigint`로 표시해, 큰 정수의 정밀도가 손실되지 않게 합니다.

### 불변 제출본과 내용 해시

- 제출할 때 사유, 파일, 변경 전후 값, 기대 버전을 하나로 묶어 SHA-256 내용 해시를 계산합니다.
- 화면은 사용자가 확인한 묶음의 식별자와 해시만 보냅니다. 확인한 뒤 내용이 바뀌었으면 `409`로 거절합니다.
- 제출본은 DB 권한과 트리거로 수정과 삭제를 막습니다.

### 승인과 반영

- 승인자가 확인한 리비전 ID와 내용 해시를 서버의 제출본과 대조합니다.
- 기존 장비를 코드순으로 잠그고, 변경 전 값과 버전이 다르면 충돌로 거절합니다. 신규 장비의 동시 생성은 UNIQUE 제약으로 막습니다.
- 장비 변경, 변경 이력, 승인 기록, 상태 전환을 한 트랜잭션으로 처리해, 하나라도 실패하면 모두 롤백합니다.
- 같은 승인자가 같은 요청을 다시 보내면 기존 처리 결과를 반환합니다.

### DB 계정 분리

스키마를 만드는 소유자 계정과 애플리케이션 계정을 나눴습니다. 애플리케이션 계정은 스키마를 변경하거나 계정 정보를 수정할 수 없고, 제출본과 이력은 조회와 추가만 할 수 있습니다.

### AI 도움말 챗봇

검수된 질문과 일치하면 앱이 바로 답하고, 다른 표현으로 물으면 Gemini가 관련 도움말을 최대 3개 고릅니다. 답변 본문은 항상 검수된 자료에서 가져오며, Gemini에는 질문과 도움말 제목만 전달합니다. AI를 사용할 수 없을 때는 기본 도움말을 보여줍니다.

자세한 업무 규칙은 [설계 문서](docs/DESIGN.md)에 정리했습니다.

## 기술 스택

| 구분 | 기술 |
|---|---|
| Language | Java 21 |
| Backend | Spring Boot 3.5, Spring MVC, Spring Data JPA, Spring Security |
| Query | Hibernate, JdbcTemplate |
| Database | PostgreSQL 16, Flyway |
| CSV | Apache Commons CSV |
| AI | Gemini API (Gemini 3.5 Flash-Lite) |
| Test | JUnit 5, AssertJ, Spring Boot Test, Zonky Embedded PostgreSQL, Vitest, Testing Library, Playwright |
| Frontend | React 18, TypeScript, Vite |
| Build / CI | Gradle Wrapper, npm, GitHub Actions |

## 실행 방법

Java 21과 Node.js 24가 필요합니다. 별도의 PostgreSQL이나 컨테이너 없이 로컬 실행용 임베디드 PostgreSQL이 함께 시작됩니다.

Windows에서 프론트엔드 빌드와 애플리케이션 실행:

```powershell
cd frontend
npm ci
npm run build
cd ..
.\scripts\dev.ps1 -Tasks localRun
```

웹 화면은 `http://127.0.0.1:18081`입니다. 종료는 실행 터미널에서 `Ctrl+C`를 누릅니다. 데이터는 `.local/postgres-data`에 저장되어 다시 실행해도 남아 있습니다.

`dev.ps1`은 `JAVA_HOME` 또는 PATH의 JDK를 사용합니다. 이클립스에서는 프로젝트 루트의 `MstChgMgmt - localRun.launch`로 실행할 수 있습니다.

로컬 로그인 계정:

| 계정 / 비밀번호 | 역할 |
|---|---|
| `tester` / `1` | 요청자 |
| `admin` / `1` | 승인자 |

로컬 DB 접속 정보(애플리케이션 실행 중):

| 항목 | 값 |
|---|---|
| Host / Port | 127.0.0.1 / 15433 |
| Database / Schema | catalog_review / catalog |
| Username / Password | mcr_app / local-app-only |

테스트 실행:

```powershell
.\scripts\dev.ps1 -Tasks test

cd frontend
npm run typecheck
npm run test:run
```

실행 중인 로컬 서버에 연결하는 Chrome E2E 테스트(`frontend` 디렉터리 기준):

```powershell
$env:MCR_BASE_URL = 'http://127.0.0.1:18081'
npm run test:e2e
```

E2E 테스트에서 만든 장비와 요청은 로컬 DB에 남습니다. 서버 자동 테스트는 별도의 임시 DB를 사용합니다.

### 주요 흐름 확인

1. `tester`로 로그인해 `내 변경 요청`에서 사유를 입력하고 임시 저장합니다.
2. [오류 샘플](samples/catalog-invalid.csv)을 업로드해 검증하고, 오류가 있으면 제출할 수 없는 것을 확인합니다.
3. [변경 샘플](samples/catalog-change.csv)로 교체해 다시 검증하고, 변경 전후 값을 확인한 뒤 제출합니다.
4. `admin`으로 로그인해 `승인 대기`에서 내용을 검토하고 승인합니다.
5. `반영 이력`에서 실제 변경 내용과 버전을 확인합니다.

반려, 철회, 충돌을 재현하는 순서는 [시연 안내](docs/DEMO.md)에 정리했습니다.

### AI 챗봇 사용

기본으로 꺼져 있습니다. 환경 변수 `GEMINI_API_KEY`와 `MCR_HELP_AI_ENABLED=true`를 설정하고 서버를 시작하면 화면 오른쪽 아래의 **AI 챗봇**에서 자유롭게 질문할 수 있습니다. 결제를 연결하지 않은 무료 프로젝트의 키를 권장합니다.

Gemini 호출은 계정당 하루 5회, 서버 전체 하루 10회, 분당 2회로 제한합니다. 질문은 외부 서비스로 전달되므로 개인정보를 입력하지 않습니다.

## 주요 API

| Method | URL | 설명 |
|---|---|---|
| `POST` | `/api/auth/login` | 세션 로그인 |
| `GET` | `/api/equipment` | 장비 기준정보 조회 |
| `POST` | `/api/requests` | 변경 요청 생성 |
| `GET` | `/api/requests/mine` | 본인 요청 목록 조회 |
| `POST` | `/api/requests/{requestId}/revisions/{revisionId}/file` | CSV 업로드와 교체 |
| `POST` | `/api/requests/{requestId}/revisions/{revisionId}/validation` | 검증과 변경 전후 비교 |
| `GET` | `/api/requests/{requestId}/revisions/{revisionId}/submission-preview` | 제출할 내용과 해시 조회 |
| `POST` | `/api/requests/{requestId}/revisions/{revisionId}/submission` | 제출본 저장 |
| `GET` | `/api/approvals/pending` | 승인 대기 목록 조회 |
| `POST` | `/api/requests/{requestId}/approve` | 승인과 기준정보 반영 |
| `POST` | `/api/requests/{requestId}/reject` | 반려 |
| `POST` | `/api/requests/{requestId}/withdraw` | 철회 |
| `POST` | `/api/requests/{requestId}/revisions` | 새 리비전 작성 |
| `GET` | `/api/requests/{requestId}/history` | 리비전 이력 조회 |
| `POST` | `/api/help/ask` | 질문에 맞는 도움말 조회 |

모든 `POST` 요청에는 CSRF 토큰이 필요합니다.

## 테스트에서 확인하는 내용

- 인코딩, 크기, 헤더, 필드, 중복 코드 오류가 있는 CSV를 거절하는지
- 다른 사용자의 요청 조회와 작성자 ID 조작을 서버에서 차단하는지
- 비활성 계정과 역할 회수가 다음 API 요청부터 적용되는지
- 확인한 뒤 파일, 사유, 기준정보가 바뀌면 제출을 거절하는지
- 같은 제출을 동시에 보내도 제출본이 하나만 저장되는지
- 애플리케이션 계정이 제출본을 수정하거나 삭제할 수 없는지
- 반영 도중 실패하면 장비, 이력, 상태가 함께 롤백되는지
- 승인자 두 명의 동시 결정과 같은 신규 코드의 동시 생성을 처리하는지
- 반려하거나 철회한 뒤에도 이전 제출본과 처리 결과가 남아 있는지
- 계정을 전환하거나 메뉴를 옮긴 뒤 이전 화면의 응답이 표시되지 않는지
- 챗봇의 호출 한도와 외부 오류 상황에서 기본 도움말을 제공하는지

| 구분 | 결과 | 실행 환경 |
|---|---|---|
| 서버 테스트 | 130건 통과 | GitHub Actions |
| 프론트엔드 테스트 | 34건 통과 | GitHub Actions |
| Chrome E2E | 7건 통과 | 로컬 (2026-12-28) |

소유권 검사 코드를 일부러 제거했을 때 권한 테스트가 실패하는 것도 확인했습니다.

main 브랜치에 push하거나 main 대상 Pull Request를 열면 GitHub Actions가 PostgreSQL 기반 서버 테스트와 프론트엔드 타입 검사, 테스트, 빌드를 실행합니다.

## 개발 및 검증 방식

가상 장비 대여 조직을 주제로 기능 범위를 직접 정했고, 업무 규칙, 설계와 코드 작성은 Codex에 단계별로 작업을 지시해 진행했습니다. 결과를 확인해 수정을 요청했으며, 화면과 주요 시나리오, 재시작 후 데이터 보존은 직접 실행해 확인했습니다. 동작은 PostgreSQL 기반 서버 테스트와 프론트엔드 자동화 테스트로 확인합니다.

## 현재 범위 밖의 항목

- OpenAPI 문서와 Swagger UI
- 회원 가입과 계정 관리 화면
- 운영 환경 배포 구성
