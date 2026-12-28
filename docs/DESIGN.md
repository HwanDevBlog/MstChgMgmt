# MstChgMgmt 장비 기준정보 변경 검토 설계

단일 가상 장비 대여 조직의 카탈로그만 다룬다.
대여·반납·재고·주문·결제는 구현하지 않는다. 규칙과 예제는 이 프로젝트에서 독립적으로 정의했다.

## 1. 보장할 규칙

핵심 질문은 **승인 요청이 참조한 제출본과 실제 DB 반영 내용이 일치하는가?** 이다.
제출본 고정, 구 리비전 차단, 자기 승인 금지, 서버 권한 검사로 검증한다.
해시는 전자서명이나 사용자가 내용을 실제로 읽었다는 증거가 아니다.
계정 단위 직무 분리이며, 한 사람이 두 계정을 쓰는 것까지 차단하지 않는다.

## 2. CSV 규칙 (catalog-v1)

UTF-8만 허용하며 파일 맨 앞의 BOM 하나를 허용한다. 원본 해시는 BOM과 줄바꿈까지 포함한 원본 바이트로 계산한다.
최대 1,048,576바이트, 헤더 제외 데이터 레코드 200개.
LF·CRLF, CSV 따옴표로 감싼 쉼표와 이중 따옴표 이스케이프를 지원한다.
오류 위치는 헤더를 1로 하는 **논리 레코드 번호**다. 물리 줄 번호로 표시하지 않는다.
파일 오류는 레코드 0, 헤더 오류는 1로 표시한다. 문법 오류 위치는 다음 파싱 대상 레코드다.
빈 데이터 레코드를 건너뛰지 않는다. 마지막 줄바꿈 하나는 빈 레코드가 아니다.

고정 헤더와 순서:

```csv
operation,equipment_code,name,category,daily_fee_krw,active
```

| 필드 | 정확한 규칙 |
|---|---|
| operation | CREATE 또는 UPDATE. 존재 여부에 따른 자동 전환 없음 |
| equipment_code | `EQ-[A-Z0-9]{6}`. 생성 후 코드 변경 없음. 파일 내 모든 중복 발생 레코드 오류 |
| name | 공백만으로 구성 불가, 1~100 Unicode 코드 포인트. Java `strip()` 기준 앞뒤 공백 및 ISO 제어 문자 거부. 내부 일반 공백 허용 |
| category | CAMERA, AUDIO, LIGHTING, ACCESSORY 중 하나 |
| daily_fee_krw | `0` 또는 `[1-9][0-9]*`, 0~9,223,372,036,854,775,807. PostgreSQL bigint 대응. 부호·소수·지수·선행 0 거부 |
| active | 소문자 true 또는 false |

CREATE와 UPDATE 모두 전체 6개 필드를 요구한다. 공백 제거, 대소문자 변환, 기본값 보충을 하지 않는다.
이름은 Unicode 정규화하지 않는다. 데이터 레코드 0개는 오류다.
변경 사유는 공백만으로 구성 불가, 최대 500 Unicode 코드 포인트, NUL 불가. 사유를 자동으로 보충하지 않는다.
CSV 문법·UTF-8·용량·레코드 상한 오류에서는 부분 성공 데이터를 반환하지 않는다.
필드 오류는 정상 레코드와 함께 표시할 수 있으나 오류가 하나라도 있으면 제출 불가다.

DB 검증: CREATE 대상이 존재하면 오류, UPDATE 대상이 없으면 오류.
미리보기는 신규/변경/변경 없음, 전후 값, 기대 버전을 보관한다. 변경 없음만 있는 요청은 제출 불가다.
파일 변경 시 검증·미리보기 결과를 폐기한다.
미리보기 이후 제출 시점에 기준정보가 바뀌면 재검토를 요구하며, 제출 시 기준을 조용히 바꾸지 않는다.

## 3. 권한표

모든 권한은 활성 계정에만 적용한다. 요청자·승인자 ID는 인증된 세션에서 취한다.
기준정보 목록과 APPLIED 상세·변경 이력은 세 역할 모두 조회할 수 있다.

| 동작 | REQUESTER | APPROVER | VIEWER |
|---|---|---|---|
| 요청 생성·내 목록 | 본인 | 불가 | 불가 |
| 미완료 상세·보존 리비전 조회 | 본인만 | 타인의 SUBMITTED만 | 불가 |
| CSV 원본 조회 | 본인만 | 타인의 SUBMITTED만 | 불가 |
| 파일·사유 수정·검증 | 본인 현재 DRAFT만 | 불가 | 불가 |
| 제출 | 본인 현재 DRAFT만, 유효 검증·변경 존재 필요 | 불가 | 불가 |
| 철회 | 본인 현재 SUBMITTED만 | 불가 | 불가 |
| 승인·반려 | 불가 | 타인 현재 SUBMITTED만 | 불가 |
| 새 DRAFT 리비전 생성 | 본인 현재 REJECTED/WITHDRAWN만 | 불가 | 불가 |
| APPLIED 상세·변경 이력 | 가능 | 가능 | 가능 |

복수 역할은 권한을 합치되 자기 승인·반려 금지가 우선한다.
APPLIED 이력 조회가 CSV 원본 접근까지 허용하지는 않는다.
소유자는 자기 과거 리비전을 읽을 수 있지만 과거 리비전을 수정·결정할 수 없다.
다른 요청자의 ID를 이용한 접근은 거부한다.
목록 쿼리와 상세·원본·변경 서비스에서 각각 권한 검사를 적용한다.
Spring Security URL 검사만으로 객체 소유권 검사를 대체하지 않는다.

## 4. 상태 전이

| 현재 | 허용 동작 | 결과 |
|---|---|---|
| DRAFT | 수정 | DRAFT |
| DRAFT | 제출 | SUBMITTED |
| SUBMITTED | 승인 및 DB 반영 | APPLIED |
| SUBMITTED | 반려 | REJECTED |
| SUBMITTED | 철회 | WITHDRAWN |
| REJECTED / WITHDRAWN | 새 리비전 생성 | 별도 DRAFT 행 생성, 기존 상태·내용 보존 |
| APPLIED | 읽기 | 종료, 잘못 반영한 경우 별도 요청 |

요청당 현재 리비전은 하나이며 모든 변경 동작에서 currentRevisionId를 대조한다.
SUBMITTED 이후 파일·사유·제출 내용은 수정 불가다.
승인 실패는 예외와 트랜잭션 롤백으로 SUBMITTED를 유지한다.
기준정보 충돌은 철회 후 새 리비전에서 재검토한다.
상태 정책은 허용 여부만 판단한다. 실제 상태 변경·잠금·현재 포인터 갱신은 서비스와 DB가 담당한다.
정책에서 SUBMIT 허용만으로 CSV 검증 완료나 변경 존재를 보장하지 않는다.

## 5. 제출본 계약

승인 상세는 requestId, revisionId, contentHash, 사유, 행별 전후 값, 기대 버전을 한 묶음으로 반환한다.
화면이 렌더링한 그 묶음의 revisionId·hash만 결정 API로 보낸다. 백그라운드 조회로 식별자만 교체하지 않는다.
결정 API는 클라이언트 변경값을 받지 않고 서버 제출본에서만 반영값을 읽는다.

내용 해시 직렬화 v1은 다음의 **길이 접두사 바이너리**로 정한다. 독립적으로 계산한 고정 벡터로 검증한다.

1. 정수는 big-endian. ID·버전·금액은 signed 64-bit, 길이·행 수는 signed 32-bit이며 음수 금지.
2. 문자열은 UTF-8 바이트 길이 32-bit + 원문 바이트. Unicode 정규화·trim 없음. 불리언은 00/01 한 바이트.
3. 순서: 문자열 `catalog-submission-v1`, requestId, revisionId, requesterId, rulesVersion, reason, 행 수.
4. 행은 equipment_code ASCII 오름차순. 각 행은 operation 문자열, equipment_code 문자열,
   before 존재 바이트, 존재 시 before(name, category, dailyFeeKrw, active),
   기대 버전 존재 바이트, 존재 시 버전, after(name, category, dailyFeeKrw, active) 순서.
5. CREATE의 before·기대 버전은 없음, UPDATE에는 둘 다 있음. 중복 코드는 사전 거부.
6. 변경 없음 행도 제출본에 포함한다. 값은 보존하며 해당 행에 실제 변경 이력이나 버전 증가를 만들지 않는다.
7. 전체 바이트의 SHA-256을 소문자 64자리 hex로 표현한다. CSV 원본 해시와 별도 필드로 저장한다.

## 6. DB와 트랜잭션

사용자·역할, 장비+증가 버전, 요청+현재 리비전, 리비전 상태, 불변 제출 내용,
CSV 원본+검증 결과, 처리·실제 변경 이력을 분리한다.
제출 내용은 앱 계정에서 UPDATE·DELETE 불가하도록 스키마 권한과 DB 트리거로 통제한다.
스키마 소유자와 앱 로그인 역할을 분리한다. DB 관리자의 변경까지 막지는 않는다.

승인 단일 트랜잭션: 활성·권한 확인 → 요청 잠금 → 현재 리비전·상태·자기 승인 확인 →
서버 제출본 ID·hash 대조 → 대상 기존 장비를 코드 순으로 잠금 → 기대 버전 비교 →
CREATE 중복 확인+UNIQUE 제약 → 실제 변경·이력 저장 → APPLIED → 커밋.
변경 없음 행도 존재·버전 충돌 검사 대상이다. 사용자 검토 중에는 락을 보유하지 않는다.
신규 행은 잠글 대상이 없으므로 UNIQUE 제약이 최종 중복 방어다.
행 처리 중 실패하면 기준정보·성공 이력·승인 상태가 함께 롤백된다.
실패 진단은 추적 ID와 별도 앱 로그로 남기고 성공 이력으로 기록하지 않는다.

응답 유실 재요청은 먼저 활성·역할·자기 승인 금지를 검사하고, 동일 승인자·리비전·hash의
기존 성공 영수증이면 반환한다. 일반 APPROVE 상태 전이를 다시 실행하지 않는다.
다른 승인자의 중복 요청은 기존 승인자의 재시도와 구분하고 반영하지 않는다.

테스트 DB는 Docker 없이 PostgreSQL을 구동하는 Embedded PostgreSQL을 사용한다.
시연 DB는 프로젝트 `.local` 아래 고정 데이터 디렉터리와 종료 시 보존 설정을 사용하고,
초기 데이터는 비어 있는 DB에만 넣는다.

## 7. 기술 선택

Java 21, Spring Boot 3.5.16, Gradle 8 계열. 기본 도메인은 프레임워크에 의존하지 않는다.
CSV의 따옴표·쉼표 처리는 Apache Commons CSV 1.14.1을 사용한다. 문자열 split으로 CSV를 직접 파싱하지 않는다.
MyBatis·Spring Batch·범용 결재 엔진은 필요한 문제가 없어 사용하지 않는다.

- [Spring Boot 지원 환경](https://docs.spring.io/spring-boot/3.5/system-requirements.html)
- [Commons CSV API](https://commons.apache.org/proper/commons-csv/apidocs/)
- [Embedded PostgreSQL](https://github.com/zonkyio/embedded-postgres)
- [Gradle Windows 캐시 이동 이슈](https://github.com/gradle/gradle/issues/31438)

## 8. 인증과 요청 API

Spring Security의 기본 세션 CSRF 저장소와 마스킹 처리기를 유지한다.
GET /api/auth/csrf에서 현재 마스킹 토큰과 헤더 이름을 반환하고 클라이언트는 변경 요청마다 다시 조회한다.
로그인 성공은 204, 잘못된 인증은 401, CSRF/권한 위반은 403이다.
로그인 시 세션 ID를 교체하며 이전 CSRF 토큰을 폐기한다. 세션 쿠키는 HttpOnly·SameSite=Lax다.
API마다 활성 상태와 역할을 DB에서 다시 읽고, URL 권한 검사 전에 인증 정보를 갱신한다.

| API | 적용 규칙 |
|---|---|
| GET /api/auth/csrf | 익명 허용, no-store, 세션 마스킹 CSRF 토큰 |
| POST /api/auth/login | CSRF 필요, form username/password |
| POST /api/auth/logout | CSRF 필요, 세션 무효화 |
| GET /api/auth/me | 활성 역할 계정만, ID·계정명·역할만 반환 |
| GET /api/equipment | 세 역할 조회, 코드 정렬, 금액·버전은 십진 문자열 |
| GET /api/requests/mine | 요청자만, 인증된 ID로 서버 쿼리 제한 |
| POST /api/requests | 요청자·CSRF 필요, reason만 허용, 요청자 ID는 인증 정보에서 취함 |
| GET /api/requests/{id} | 현재 리비전에 VIEW_DETAIL 소유권·상태 정책 적용 |
| GET /api/requests/{id}/revisions/{revisionId} | 요청/리비전 소속 대조 후 동일 정책 적용 |

DRAFT는 빈 사유를 허용하며, 사유가 있으면 최대 500 코드 포인트·NUL 불가다.
사유 필수·변경 존재·검증 완료 검사는 제출 단계에서 수행한다.
요청과 첫 DRAFT는 한 트랜잭션에서 생성한다. 현재 포인터는 요청 ID와 리비전 ID의 복합 FK로 소속을 검증한다.
다른 요청의 리비전 ID를 상세 URL에 넣으면 404다. 존재하는 타인 DRAFT 접근은 403이다.
알 수 없는 JSON 필드는 거부하며, 클라이언트 requesterId로 소유자를 지정할 수 없다.

DB V1: catalog.app_user, user_role, equipment, change_request, change_revision, 인덱스와 현재 리비전 복합 FK.
mcr_owner는 NOLOGIN 스키마 소유자, mcr_app은 제한된 로그인 역할이다.
별도 관리자 연결에서 SET ROLE mcr_owner 후 Flyway를 실행한다. 앱 자동 마이그레이션은 끄고 Hibernate validate만 사용한다.
앱은 계정·역할·장비 SELECT, 요청/리비전 SELECT·INSERT·UPDATE와 해당 시퀀스 USAGE·SELECT만 받는다.
계정 UPDATE·DDL·소유자 역할 전환은 거부한다.
Embedded PostgreSQL URL의 user 쿼리 파라미터가 앱 사용자 설정을 덮어쓰지 않도록 사용자 없는 JDBC URL을 구성한다.

테스트 DB는 임시 디렉터리, 시연 DB는 .local/postgres-data 고정 디렉터리다.
시연 PostgreSQL은 127.0.0.1:15433, 웹 서버는 127.0.0.1:18081에 바인딩한다.
시연 DB는 정리 옵션을 끄고 fsync=on으로 실행한다. 초기 데이터는 빈 DB에서만 한 번 생성한다.

화면에 보이는 역할별 메뉴는 편의이며 API 권한 검사로도 동일한 접근을 통제한다.
계정 전환·401 처리 시 이전 요청 목록과 상세를 비워 이전 계정 데이터가 남지 않도록 한다.
메뉴를 옮긴 뒤 도착한 이전 화면의 응답은 새 화면에 표시하지 않는다.
화면 전환 시 목록 조회가 시작되기 전부터 로딩 상태를 적용해 입력 폼 재생성으로 사유가 사라지는 문제를 막는다.

## 9. CSV 업로드·검증·비교

작업 중인 파일과 검증 결과는 catalog.revision_workspace에 저장한다(V2__add_revision_workspace.sql).
리비전 FK, UUID 파일 ID, 정리된 파일명, 최대 1MiB의 bytea 원본, 원본 SHA-256, 검증 JSON과 업로드 시각을 보관한다.
앱 계정에는 SELECT·INSERT·UPDATE만 허용한다. 검증 JSON은 DRAFT 작업 결과이며 불변 제출본이 아니다.
정상적으로 업로드된 파일 교체는 파일 ID 재발급과 검증 결과 NULL 처리를 한 트랜잭션에서 수행한다.
과대 파일 업로드 거부는 기존 저장 파일·검증을 변경하지 않는다. 클라이언트는 파일 선택 즉시 이전 비교를 숨긴다.
수정은 리비전 행의 비관적 잠금 뒤 EDIT 정책을 검사한다. 현재 본인 DRAFT만 업로드·검증할 수 있다.
원본과 검증 조회는 VIEW_ORIGINAL 정책을 검사하고 요청·리비전 소속 불일치는 404로 처리한다.
파일 ID가 교체된 경우 검증 요청은 409다. 검증은 기준정보를 한 쿼리로 읽어 CREATE_EXISTS·UPDATE_MISSING을 검사한다.
형식 정상 행의 비교는 신규·변경·변경 없음으로 구분하며 전체 오류가 없을 때만 valid=true다.
금액·버전은 문자열로 저장·응답하고 변경 전 값·기대 버전을 보관한다. 검증은 기준정보를 변경하지 않는다.
workspace 재조회 시 저장된 변경 전 값 전체와 현재 값·버전을 비교해 stale을 응답한다. 화면의 최신 상태 확인과 상세 재조회에서 이를 표시한다.
업로드 경계는 Multipart 1MiB·전체 요청 2MB와 스트림 MAX_BYTES+1 읽기로 제한하며 초과 시 413이다.
원본은 attachment·application/octet-stream·no-store·nosniff로 제공한다.

## 10. 불변 제출본과 제출

제출본은 catalog.revision_submission에 저장하고 트리거로 UPDATE·DELETE를 차단한다(V3__add_immutable_submission.sql).
요청·리비전 소속 FK, 리비전당 1개 UNIQUE, UUID 제출/파일/검증 ID, 내용 해시, 원본 bytea·해시와 전체 JSON 스냅샷을 저장한다.
앱에는 SELECT·INSERT만 부여하며 UPDATE·DELETE·TRUNCATE는 거부된다. 소유자의 UPDATE·DELETE도 트리거가 거부한다.
SubmissionContent는 길이 접두사 바이너리 계약대로 직렬화한다. 독립 Python struct 벡터는 364바이트, SHA-256 16e894d120581b639ea00bb574c3537df77656068acd20e27fa6b4a4664b0f7d다.
SUBMIT은 요청 잠금→리비전 잠금→활성 요청자·소유권·현재 리비전·DRAFT→사유·유효 검증·변경 존재→기준정보 재조회→검토 묶음 대조→스냅샷 INSERT→SUBMITTED 순서다.
기준정보 재조회는 읽은 시점의 값·버전을 기존 비교와 대조한다. 승인할 때는 장비를 잠그고 버전을 다시 검사한다.
화면은 prepare 응답의 fileId·validationId·contentHash만 보내며 서버가 다르면 409로 거절한다. 제출 실패 시 화면의 기존 묶음을 유지하고 확인 체크를 해제한다.
사유 수정은 본인 현재 DRAFT만 가능하고 요청·리비전을 제출과 같은 순서로 잠근다. 사유 수정 후 오래된 내용 해시는 제출할 수 없다.
동일 제출 재요청은 소유권·활성·요청자 역할·현재 리비전을 검사한 뒤 SUBMITTED 상태와 묶음이 같을 때만 기존 영수증을 반환한다.
제출본 INSERT와 상태 갱신은 하나의 트랜잭션이며, 상태 갱신이 실패하면 INSERT까지 롤백한다. 동시에 제출하면 같은 영수증을 반환한다.
제출 후 원본 다운로드는 mutable workspace가 아니라 제출본의 원본 바이트를 반환한다.

## 11. 승인·반영·처리 이력

처리 결과는 revision_decision, 실제 변경은 equipment_change에 저장한다(V4__add_decisions_and_equipment_changes.sql).
based_on_revision_id는 동일 요청 리비전 FK와 UNIQUE로 연결하며 같은 과거 리비전에서 중복 새 리비전을 만들지 않는다.
앱에는 equipment INSERT·UPDATE와 이력 테이블 SELECT·INSERT만 허용한다. 성공 이력 UPDATE·DELETE는 트리거로도 차단한다.
equipment_change의 decision FK는 커밋 시 검사해 행별 이력을 먼저 INSERT하고 같은 트랜잭션에서 최종 영수증을 저장한다.
DecisionService는 요청→리비전→장비 코드순으로 잠근다. 기존 값 전체·기대 버전과 제출본 내용 해시를 대조하고 클라이언트 변경값은 받지 않는다.
변경 없음도 잠금·충돌 검사에 포함하되 UPDATE와 이력 추가를 생략한다. 신규는 version=0, 실제 UPDATE는 version+1이다.
신규 코드의 빈 행은 잠글 수 없으므로 UNIQUE가 최종 경합 방어다. 동시에 생성하면 한 건만 반영하고 나머지는 롤백한다.
장비·실제 변경 이력·처리 영수증·최종 상태는 원자적이다. 어느 단계에서 실패해도 전체를 롤백한다.
같은 승인자·리비전·해시의 재요청은 기존 영수증을 반환하며 활성·역할·자기 결정 금지를 먼저 검사한다. 다른 승인자·다른 결정은 충돌이다.
반려 사유는 필수 500 코드 포인트 이하·NUL 불가, 철회 사유는 선택이다. 반려·철회는 장비를 변경하지 않는다.
새 DRAFT는 기존 제출 사유·원본을 복사하되 파일 ID를 새로 발급하고 검증은 폐기한다. 기존 제출본·상태·영수증은 보존한다.
승인 대기에는 타인의 현재 SUBMITTED만, 반영 목록에는 현재 APPLIED만 표시한다. 리비전 이력도 VIEW_DETAIL 정책에 따라 행을 필터한다.
화면의 WorkflowActions는 실제 표시된 Snapshot의 revisionId·contentHash만 전송한다. APPLIED 이력 조회 권한은 원본 다운로드 권한과 분리한다.
계정 전환 시 sessionEpoch를 증가시켜 이전 처리의 늦은 응답과 인증 오류를 새 계정에 적용하지 않는다.
오류의 traceId는 별도 서버 로그에 남기고 실패를 성공 이력에 넣지 않는다.

## 12. 화면 규칙

- 기준정보·요청·검증 오류·변경 비교·제출 전후 값·실제 변경·리비전 표에 열 너비를 명시한다. 식별자·상태·행 동작은 중앙, 장비명·사유는 왼쪽, 금액과 기준정보 버전은 헤더·본문 모두 오른쪽으로 정렬한다. 비교 표의 기대 버전은 신규 표기를 포함하므로 중앙 정렬한다.
- 보기·원본 다운로드와 주요 동작 버튼의 크기·여백·키보드 포커스를 공통화하고 상태 배지는 텍스트와 색을 함께 사용한다.
- 긴 목록은 높이를 제한한 내부 스크롤과 고정 헤더를 사용한다. 상세 선택은 해당 요청/리비전으로 이동한다. 검증 실행 후에만 새 결과로 이동하며, 저장된 결과를 조회할 때는 강제로 이동하지 않는다.
- 업로드된 파일과 새 선택 파일을 구분하고 업로드·검증 진행 문구와 완료 안내를 분리한다.
- 전후 값 표는 필드 22%·이전 39%·이후 39%로 통일한다. 모바일은 긴 값을 줄바꿈하고 표 내부 가로 스크롤을 사용한다.

## 13. 로컬 로그인 계정

로컬 실행은 tester(REQUESTER)와 admin(APPROVER)만 활성화한다. 비밀번호는 BCrypt 해시로 저장한다.
조회자와 복수 역할 정책은 별도 임시 DB의 자동 테스트에서 검증한다.

## 14. AI 챗봇

- 로그인 후 우측 하단에서 AI 챗봇을 연다. AI가 정상일 때는 질문 입력을 제공한다. 미설정·연결 실패·이용 한도 등으로 질문할 수 없으면 이용 도움말로 바뀌고 추천 3개와 나머지 항목을 펼치는 전체 도움말 보기를 제공한다. 추천 항목과 답변은 `src/main/resources/help/topics.json`으로 관리한다. 사용자 역할에 따라 항목을 제한하며 화면 이동은 기존 메뉴 전환을 사용한다.
- `GET /api/help`는 추천 항목을 반환하고 `POST /api/help/ask`는 세션과 CSRF를 확인한 뒤 질문을 분류한다. Gemini 3.5 Flash-Lite에는 최대 300자의 질문과 허용 항목 제목만 전달한다. 검수된 질문과 별칭은 Gemini를 호출하기 전에 응답한다. Gemini가 선택한 최대 3개 ID는 서버에서 세션의 허용 항목과 대조하며 답변 본문은 검수된 자료에서 가져온다. 사이트 소개, 역할 차이, 상태별 절차와 용어를 포함한다.
- AI는 기본 비활성이다. 무료 전용 프로젝트 키와 활성화 설정을 갖춘 로컬 시연에서 사용한다. 계정당 하루 5회, 서버 전체 하루 10회와 분당 2회를 메모리에서 제한한다. Gemini의 429 이후 60초 동안 외부 호출을 중단한다. 앱 분당·일일 제한과 Gemini 제한은 별도 상태로 표시하며, 검수된 질문·별칭은 제한 이후에도 답할 수 있다.
- 도움말에 기준정보·요청 조회 또는 변경 권한을 연결하지 않는다. 기능이나 메뉴를 바꾸면 해당 도움말도 함께 갱신한다.
