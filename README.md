# 모두의 이음(LINK) LMS

전 과목 협력수업·학습지원 LMS. GitHub Pages(화면) + Apps Script 웹 앱(서버) + Google Sheets(데이터).
계획서: [`docs/PLAN.md`](docs/PLAN.md) (v3.0)

## 진행 상황

| 차 | 범위 | 상태 |
|---|---|---|
| **1차** 뼈대·계정 | 시트 자동 생성, 가입·승인·임시 비밀번호, 과목·학급·구성원, 연결 점검, 예시 데이터, 백업, 앱 껍데기 | **코드 완료 · 가짜 환경 시험 통과 · 실제 배포 대기** |
| 2차 수업 콕핏 | 세션·신호등·레이더·댓글·SOS·3분 마무리·재전송 대기함 | 예정 |
| 3차 문항·활동·워크북 | 문항은행·쌍둥이·채점·수직선 | 예정 |
| 4차 분석·연계 | 시각화·단계 이동·문서 | 예정 |

## 배포 (사용자가 1회)

### 1. Apps Script
1. 개인 Google 계정으로 **새 구글 시트**를 만든다(예: `모두의 이음 DB`). 공유하지 않는다.
2. 확장 프로그램 → **Apps Script**.
3. [`server/Code.gs`](server/Code.gs) 내용을 `Code.gs`에 **전부** 붙여넣는다.
4. 프로젝트 설정(톱니) → "`appsscript.json` 매니페스트 파일 표시" 켜기 → 편집기의 `appsscript.json`을 [`server/appsscript.json`](server/appsscript.json) 내용으로 바꾼다.
5. 위쪽 함수 목록에서 **`setup`** → **실행** → 권한 승인('확인되지 않은 앱'은 본인 스크립트이므로 고급 → 이동).
6. 실행 로그(또는 시트의 `Accounts` 2행 `temp_pw` 칸)에서 **슈퍼관리자 임시 비밀번호**를 확인한다.
7. 배포 → 새 배포 → 유형 **웹 앱** → 실행 계정 **나** → 액세스 **모든 사용자** → 배포 → **웹 앱 URL(`…/exec`)** 을 복사해 Claude에게 전달.

코드가 바뀌면: `Code.gs` 교체 → 배포 관리 → 편집(연필) → 버전 **새 버전** → 배포. URL은 그대로다.

### 2. GitHub Pages
1. Claude가 URL을 `config.js`에 넣고 저장소에 push한다.
2. 저장소 Settings → Pages → Source **Deploy from a branch** → `main` / `(root)` → Save.
3. 몇 분 뒤 `https://<계정>.github.io/modu-link-lms/` 접속.

### 3. 첫 확인
1. 슈퍼관리자로 로그인 → 새 비밀번호 설정.
2. 관리 → **연결 점검**을 PC와 휴대폰에서 각각 실행(로그인 화면의 '연결 점검' 링크로도 가능).
3. 관리 → 예시 데이터 만들기 → 표시된 예시 교사·학생 계정으로 로그인해 본다.

| 증상 | 먼저 볼 것 |
|---|---|
| 연결 오류 | 배포 액세스가 '모든 사용자'인지, URL이 `/exec`로 끝나는지(`/dev`는 안 됨) |
| 고쳤는데 그대로 | **새 버전**으로 배포했는지 |
| 휴대폰만 오류 | 연결 점검의 '결과 복사' 내용을 알려 주면 호출 방식을 바꾼다 |

## 구조

```text
index.html  config.js           앱 껍데기 · 서버 주소(비밀 값 없음)
css/app.css                     자체 CSS(빌드·CDN 없음)
js/app.js  router.js  store.js  ui.js  api.js
js/features/  auth · home · admin · check
server/Code.gs  appsscript.json Apps Script(붙여넣기용 파일 1개, [AUTH] [SCHEMA] … 구역)
tests/  gas-fake.js · server.test.js · e2e.test.js
```

## 서버 API (1차)

`POST` 본문(`text/plain` JSON) `{ action, token, payload, requestId }` → `{ ok, data | error }`. `GET ?ping`은 상태 확인.
사용자·역할은 클라이언트가 보낸 값이 아니라 **토큰 서명 + 시트**로 정한다.

| 허용 | action |
|---|---|
| 누구나 | `ping` `signup` `login` |
| 로그인(임시 비밀번호 상태 포함) | `setPassword` `me` |
| 로그인 | `home` |
| 교사(담당 학급) · 슈퍼관리자 | `roster.get`(이름은 `reveal:true`일 때만, 열람 기록) `subjects` |
| 슈퍼관리자 | `pending.list` `approve` `reject` `resetTemp` `users` `user.update` `subject.save` `classes` `class.save` `members.list` `member.save` `members.import` `diag` `seedDemo` `clearDemo` `backup` |

## 시험 결과 (실제 실행 기록)

`npm test` — Node 22, 헤드리스 Chromium. 2026-12-02 실행: **16개 중 16개 통과**.

| 기준 | 시험 | 결과 |
|---|---|---|
| A1 가입→승인→로그인, 승인 전 거부 | server · e2e | 통과 |
| A2 시트 등록 계정: 임시 비밀번호 → 새 비밀번호 → 임시 칸 삭제 | server | 통과 |
| A3 빈 시트 `setup` → 14개 시트·열, 재실행 시 데이터 유지, 없는 열만 추가 | server | 통과 |
| A4 학생→교사/관리 action, 교사→담당 아닌 학급·관리 action 거부, 종료일 지난 교사 거부 | server · e2e | 통과 |
| A8(1차 범위) 응답에 해시·임시 비밀번호 없음 | server | 통과 |
| A9 `1/2` `-3` `=1+1` `<img>` 왕복 + 화면에서 글자로 표시(스크립트 실행 0) | server · e2e | 통과(가짜 시트) |
| A10 금지 용어 0건, 보호 모드에서 실명 0건 | server · e2e | 통과 |
| 그 밖 | 로그인 5회 실패 잠금·해제, 임시 비밀번호 72시간 만료, 토큰 위조·만료·비밀번호 변경 시 무효, 비활성화 즉시/시트 수정 30초 반영, 가입 시간당 한도, 캐시 비어도 동작, 예시 데이터 만들기·지우기, 명단 붙여넣기, 360px 가로 스크롤 없음, 콘솔 오류 0 | 통과 |

**가짜 환경에서는 알 수 없어 배포 후 확인할 항목**

| 항목 | 확인 방법 |
|---|---|
| 실제 시트에서 `'` 접두 저장이 그대로 왕복되는가(A9) | 관리 → 연결 점검의 '입력 그대로 저장' |
| 비밀번호 해시 속도(반복 1000회 기본) | 연결 점검의 '비밀번호 해시' ms → `Config.pw_iterations` 조정 |
| PC·휴대폰 브라우저 연결, 응답 속도 | 연결 점검(GET/POST 중앙값) |
| A5·A6·A7(콕핏 반영 속도, 오프라인 재전송, 30명 동시 제출) | 2·3차 범위 |

## 계획서와 다르게 정한 점

| 항목 | 계획서 | 구현 | 이유 |
|---|---|---|---|
| 수식·날짜 변환 방지 | 일반 텍스트 서식 | 모든 문자열을 `'` 접두로 저장 | 텍스트 서식만으로는 API 쓰기에서 `=`가 수식이 될 수 있고, 텍스트 서식+`'`는 `'`가 글자로 남을 수 있음. 접두 방식은 시트가 떼고 돌려준다. 연결 점검에서 실측. |
| `Accounts` 열 | 13개 | + `fail_count` `locked_until` `token_ver` `source` | 로그인 잠금, 비밀번호 변경·재발급·비활성화 시 이전 토큰 즉시 무효 |
| `Members` | 키 없음 | + `member_id` | 구성원 수정(종료일·좌석)을 안전하게 |
| `Classes` | – | + `phases_json` | 학급별 수업 구간(2차) |
| 기본 과목 | 직접 등록 | `setup` 때 국어·수학·영어·과학·사회와 예시 태그를 넣음(시트가 비었을 때만) | 바로 학급을 만들 수 있게. 수정·비활성 가능 |
| 슈퍼관리자 임시 비밀번호 | – | `setup`으로 만든 것은 만료 없음, 나머지는 72시간 | 첫 로그인 전에 만료되지 않게 |

## 보안 메모

- 저장소와 `config.js`는 공개된다. 비밀 값은 없다. 토큰 서명 키는 Apps Script의 스크립트 속성에만 있다.
- 비밀번호: 솔트 + 반복 SHA-256, 평문 저장 없음. 임시 비밀번호는 관리자가 전달해야 하므로 시트에 평문으로 있고 첫 로그인 때 지워진다.
- 화면은 사용자 입력을 `textContent`로만 출력하고, CSP로 외부 스크립트를 막는다.
- 실제 학생 정보 입력 전 확인 사항은 계획서 7장 참고. 그 전에는 **예시 데이터로만** 시연한다.

ⓒ 2026. 창순기획 Co. All rights reserved.
