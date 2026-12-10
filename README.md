# Carelog

Carelog는 오래 이어지는 고객 관계에서 기록이 필요한 일정과 다음 할 일을 먼저 보여줍니다. 첫 적용은 물리치료사와 환자의 방문 관리입니다.

## Quick start

Requirements:

- Node 22 (`22.23.1` is pinned)
- pnpm 11 (`11.15.1` is pinned through Corepack)

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

## Routes

Public locale comes from the URL:

```text
/                 replace redirect to /ko
/:locale          localized public home (ko or en)
/:locale/features localized feature summary
```

Unsupported public locales render the public not-found screen.

The app uses local storage, then the browser locale, then `ko`:

```text
/app
/app/schedule
/app/customers
/app/customers/:customerId
/app/events/:eventId
/app/customers/:customerId/import
/app/reviews/:reviewId
/app/customers/:customerId/handoff
/app/follow-ups
```

Route constants and builders live in `src/constants/routes.ts`. Change routes there first, then
update `src/app/AppRouter.tsx` and the pre-render manifest. Primary navigation (일정 / 고객) is
configured once in `src/constants/navigation.ts`; labels remain in the typed dictionaries.

## Product contract

Carelog is a generic customer CRM, not a vertical-specific product. The canonical product model is
`User -> Workspace -> Customer -> CustomerEvent`. RPL-49 types such as `CustomerContext`,
`Interaction`, `TimelineEntry`, and `FollowUp` remain compatibility models; event-capable records
cross the legacy adapter before canonical consumers use them. The model is shared across scenarios,
for example a landlord's tenants or a physical therapist's patients. Scenario-specific words appear
only in copy and fixture metadata, never as core type, route, or component names.

### Capacitor

Capacitor dependencies and `capacitor.config.ts` are included, but native projects are deliberately
absent.

- `appId`: `com.carelog.app`
- `appName`: `Carelog`

Do not run `cap add ios` or `cap add android` until native shipping is actually planned. The web
output is `dist`.

### Font

Pretendard Variable is self-hosted in `src/assets/fonts/` and its license is included beside it.
To replace it:

1. Add the replacement font file and required license or attribution.
2. Update `src/styles/fonts.css`.
3. Update `--font-sans` in `src/styles/globals.css`.
4. Remove the Pretendard file and license only after no CSS references remain.

### Localization

Public locale is URL-owned. App locale is stored under `carelog.language`, with
`navigator.languages` and `ko` as fallbacks. `I18nProvider` keeps `<html lang>` synchronized. Add a
locale by updating the locale allowlist, both typed message resources, public path generation,
pre-render expectations, and tests.

### Pre-rendering

`pnpm build` produces static HTML for `/ko`, `/en`, `/ko/features`, and `/en/features`. App routes
remain SPA routes and use the unmarked `dist/index.html` shell as the host fallback. Update
`src/prerender/manifest.ts` and `scripts/verify-prerender-output.mjs` together when public paths
change.

### SPA Host Rewrite

The app uses `BrowserRouter`, so direct navigation and page refreshes under `/app/*` need the host
to fall back to `index.html`:

- The four public routes (`/ko`, `/en`, `/ko/features`, `/en/features`) are pre-rendered and can be
  served as static files directly.
- `/app/*` routes are client-rendered only. Any unknown path under `/app` must be rewritten to
  `index.html` by the static host or CDN, or direct links and refreshes will 404.
- Host-specific rewrite config (for example a `_redirects` or `vercel.json` file) is intentionally
  not included yet. Add the rewrite rule for the chosen host before shipping.

## Verification

```sh
corepack pnpm format:check
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm test:e2e
corepack pnpm verify:full
```

Playwright covers 375 px and 480 px phones, 768 px and 1024 px portrait tablets, and an 1180 px
landscape host. The app uses a single-column surface with bottom navigation on phones, a side rail
and approximately 520/560 px content surfaces at tablet widths, and an adaptive-host seam for later
desktop composition.

## 사설 패키지 설치

`@ranikun-labs/react-ui`는 GitHub Packages(`https://npm.pkg.github.com`)에 배포된 사설 패키지이며
`.npmrc`가 `@ranikun-labs` scope를 그 registry로 매핑한다. 설치(`pnpm install`)에는 GitHub
Packages 읽기 권한이 있는 토큰이 필요하다.

- 로컬: 읽기 권한(`read:packages`)이 있는 개인 토큰을 `NODE_AUTH_TOKEN` 환경변수 또는
  사용자 홈의 npm userconfig(`~/.npmrc`)로 제공한다. 토큰을 레포의 `.npmrc`나 커밋 가능한 파일에
  넣지 않는다.
- CI(`.github/workflows`): `actions/setup-node`의 `registry-url`과 `scope`가 npmrc auth 항목을
  생성하고, 설치 단계는 `NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}`으로 인증한다. 설치 로그에
  토큰이 남으면 로그를 지우고 실패 처리한다.
- Cloudflare Workers Builds: CI와 동등한 npmrc 인증을 빌드 환경에서 제공해야 한다(예: 빌드 변수로
  주입한 토큰을 userconfig에 기록). 이 설정이 없으면 `@ranikun-labs` 패키지 설치가 실패한다.

`.npmrc`의 registry 매핑 규칙은 변경하지 않는다.

### DEV 실환경 인증 E2E (RPL-202, 준비 단계)

`e2e-real/dev-auth-guard/`의 bash 스크립트(`lib.sh`, `carelog.sh`, `finance.sh`). 대상 URL은 스크립트에 고정돼 있고 환경 변수로 바꿀 수 없다. 아직 실행하지 않았다.

**전역 판정 규칙**
- PASS는 긍정 증거가 있을 때만 기록한다. 예상 밖 상태, JSON 파싱 실패, 전송 실패(000), 5xx는 PASS가 될 수 없다.
- 측정 중 000/502/503/504는 INVALID(측정 무효)로 기록하고 그 점검을 중단한다. 집계하지 않는다. 종료 코드 3.
- 그 밖의 예상 밖 상태는 FAIL(종료 코드 1). 사용법·도구 오류는 2.

**대상과 실행 조건**
- Carelog: `https://carelog-fe-dev.ranikunlabs.workers.dev`
- Finance: `https://finance-harness-fe-dev.ranikunlabs.workers.dev` (finance-harness-fe `origin/dev`의 `wrangler.toml` `name = "finance-harness-fe-dev"`)
- 실행 위치: **클라우드 세션**(Owner 네트워크 아님). 실행 전 DEV 서비스 4개(Gateway, Core, Carelog, Finance) 기동이 필요하다. Owner 승인 후 실행한다.
- 429는 **경로 + IPv4 또는 IPv6 /64** 단위로 센다. 같은 망의 다른 사용자가 같은 경로를 쓰면 최대 60 s 막힐 수 있다.
- 데이터: 모든 합성 계정·고객·이벤트·journal은 `e2e-rpl202-<RUN_ID>` 접두어를 갖고 DEV에 남는다. 삭제 기능은 없다. RUN_ID는 실행 시작과 요약에 출력된다.
- 필요 도구: `curl`, `jq`, `openssl`. 결과는 TSV(`step/method/path/http_code/summary/timestamp_utc`)로 `${XDG_STATE_HOME:-~/.local/state}/rpl202-e2e/`에 남는다(`RPL202_RESULT_DIR`로 변경 가능).

**실행**
- `e2e-real/dev-auth-guard/carelog.sh --phase all` (`ratelimit|logout|regression`)
- `e2e-real/dev-auth-guard/finance.sh --phase all` (`ratelimit|regression`)
- `--dry-run`은 네트워크 없이 계획만 출력, `--help`는 사용법.

**점검 내용과 기대 결과**
- 한도(N+1): 새 창을 61 s 기다린 뒤 1..N은 기대 상태(429 아님), N+1은 429여야 한다. Carelog 가입 N=6, 로그인 N=10. Finance 가입 N=6, 로그인 N=10. 요청 간격은 0.7 s다. Gateway 재충전 속도(가입·로그인 2/s, Finance 로그인 3/s)보다 느리지 않도록 둬서 Gateway 한도가 먼저 걸리지 않게 했다.
- 로그아웃: 로그아웃 전 액세스 토큰 보호 API 200, 로그아웃 204, 같은 액세스 토큰 401, 이전 refresh 토큰 404(세션 없음).
- 회귀(Carelog): 가입A -> 고객 저장 -> 본인 PATCH(긍정 대조) -> 재조회 -> 이벤트 저장·목록 -> refresh 후 재조회 -> 가입B -> B의 GET/PATCH 404 -> A가 같은 값으로 다시 읽는지 확인.
- 회귀(Finance): 가입A -> journal 저장(`occurredAt`은 오프셋 없는 현지 시각, `timeZone`은 `Asia/Seoul`) -> 재로그인 후 상세(최상위 `revision`) -> 가입B -> B의 상세 404, 삭제 403/404 -> A가 같은 id·제목·revision으로 다시 읽는지 확인.

**준비 확인 (측정 전, 쓰기 없음 또는 준비용 1회)**
- 1단계: 인증 없는 보호 API GET이 Gateway에서 401을 받는지 본다. Gateway와 JWT 필터가 살아 있다는 것만 증명한다. 제품 wake는 일으키지 않는다. 000/502/503/504는 재시도(최대 24회 × 15 s).
- 2단계(Core, 쓰기 없음): Carelog는 `POST /api/v1/auth/refresh`에 무효 토큰을 보내 401 "유효하지 않은 Refresh Token입니다."를 기대한다. Finance는 존재하지 않는 계정으로 `POST` 로그인해 401 "Invalid credentials."를 기대한다. Core 500은 이 단계에서만 재시도한다. 재시도는 61 s 간격·최대 5회로 두어 refresh 한도(20/60)·로그인 한도(10/60)를 넘기지 않게 했다. Finance는 이 뒤 61 s를 기다린 다음 워밍업 가입을 한다.
- 3단계(제품 경로): Carelog는 `GET /api/v1/users/managers/rpl202-probe`(인증 없음)가 **401 이면서 JSON 본문 `message`가 carelog-be 문구 "인증이 필요합니다. 로그인 후 다시 시도해주세요."와 같을 때만** 준비 완료로 본다. 401이어도 본문이 비었거나(0 byte) 비JSON이거나 다른 문구면 Gateway 직접 응답으로 보고 준비 전으로 취급해 예산 안에서 기다린다(RPL-504: 기동 중 Gateway 401로 가입을 시작하지 않기 위함). 상태 코드만으로는 준비 완료라고 하지 않는다.
- 4단계(앱 경로): Carelog는 `GET /api/v1/v3/api-docs`가 같은 기준(401 + carelog-be 문구 일치)을 낼 때 carelog-be 준비 완료로 본다. 가입 전에 끝낸다. `GET /api/v1/users/managers` 기본 경로는 POST 전용이라 GET 준비 확인에 쓰지 않는다. Finance는 워밍업 계정으로 로그인한 뒤 `GET /api/finance/journals`를 본다. 000/502/503/504는 wake 신호로 보고 예산(최대 24회 × 15 s, 6분) 안에서 재시도한다. 500은 준비 전 응답이 아니라 FAIL(종료 1)이다.
- 예산을 넘기면 INVALID(종료 3)로 끝나며 FAIL이 아니다. 준비 확인 어느 단계든 같은 규칙을 쓴다.
- 워밍업 가입이 503을 받으면 측정 무효다. 가입은 재시도하지 않는다(중복 생성 방지). POST 결과가 불확실한 경우도 재시도하지 않는다.
- 측정 중 000/502/503/504가 나오면 INVALID로 중단한다. 다시 실행하기 전에 한도 창이 풀리도록 1분 이상 기다린다.

**비밀번호·Idempotency-Key 규격 (코드 확인)**
- 비밀번호는 15자(`Rpl202!` + hex 8)다. Carelog 8~20 code point, Finance 10~72 byte이며 영문·숫자를 포함한다.
- Carelog 가입 `Idempotency-Key`는 소문자 UUID v4만 허용된다(Core 계약). Finance journal 키는 `rpl202-…` 형식을 그대로 쓴다.

**코드로 확인된 기대값**
- 가입 빈 본문은 두 제품 모두 400이다.
- Carelog `userId`의 하이픈은 허용된다. 이벤트 `occurredAt`의 `Z`(UTC) 형식은 유효하다.
- 타 계정 차단 404: 고객 상세·수정은 `CUSTOMER_NOT_FOUND`, 이벤트 상세는 `CUSTOMER_EVENT_NOT_FOUND`, 이벤트 목록 `?customerId=`는 `CUSTOMER_NOT_FOUND`다. 이번 회귀 흐름은 고객 GET/PATCH만 확인한다.
- 로그아웃 후 refresh는 `REFRESH_TOKEN_NOT_FOUND`(404, "Refresh Token을 찾을 수 없습니다.")이며 메시지까지 확인한다.

**UNKNOWN (실행 전 확인)**
- Finance `PUBLIC_ORIGIN`은 wrangler secret이라 레포에서 확인할 수 없다. Worker는 요청 URL의 origin이 `PUBLIC_ORIGIN`과 같은지 강제하므로, 실제 값이 `https://finance-harness-fe-dev.ranikunlabs.workers.dev`가 아니면 Finance 요청이 403이 된다. 스크립트는 값을 가정하지 않고 Origin 헤더로 이 URL을 보낸다.
- Carelog 제품 준비 경로 `GET /api/v1/users/managers/rpl202-probe`의 기대 401 메시지는 carelog-be `JwtAuthenticationEntryPoint` 문구와 대조했다. DEV에서 이 경로가 그 문구를 실제로 내는지는 아직 확인하지 않았다(RPL-504 사고: 같은 경로가 Gateway 401을 빈 본문으로 냈다). 준비 판정 테스트는 가짜 curl 기반 fixture 테스트다(`e2e-real/dev-auth-guard/probe_readiness.test.sh`).
- Gateway 429와 Worker 429의 구분은 하지 않는다(아래 PROD 목록 참고).

**소유**
- Finance journal API 계약(경로·본문·상태 코드)이 바뀌면 `finance.sh`를 같은 PR에서 함께 고친다. 담당: finance-harness-fe 소유자.
- Carelog API 계약이 바뀌면 `carelog.sh`를 같은 PR에서 함께 고친다. 담당: carelog-fe 소유자.

**PROD 전 보강 항목 (이번 범위에서 뺀 것)**
- 한도 복구 확인: 429 뒤 61 s를 기다렸을 때 다음 요청이 다시 통과하는지 확인하지 않는다.
- Worker 429와 Gateway 429 구분: 응답 헤더·본문으로 어느 계층이 막았는지 판정하지 않는다. 429는 Worker 기준(N+1 번째)으로만 본다.
- 프로세스 인자 노출 방지: `jq --arg`, `curl -H`에 비밀번호·토큰이 명령행으로 나갈 수 있다. 합성 계정과 단일 사용자 클라우드 세션을 전제로 뺐다. 인증 헤더는 파일로 넘긴다.
- 대규모 mock 테스트 확장: 현재 mock 테스트는 핵심 경로만 본다.
- Carelog 이벤트의 타 계정 차단은 이번 실행 범위 밖이다. 코드상 기대는 404(`CUSTOMER_EVENT_NOT_FOUND` / `CUSTOMER_NOT_FOUND`)이며 이번 실행에서는 확인하지 않는다.
- shellcheck 미실행(도구 없음). `bash -n`만 통과.

## Design Foundation

Visual tokens follow Ranikun Labs Design Foundation v1.0.0 (Carelog Teal, Compact). Shared UI in
`src/components/ui` is an **interim copy** of the Finance FE (`origin/dev` `7dd9590`), guarded by
`design-foundation.lock.json` and a drift test. Details and update steps:
[docs/design/carelog/README.md](docs/design/carelog/README.md).

## Provenance

This repository uses a clean initial history. Its structural foundation (routing boundaries,
localization mechanics, rendering profile, UI primitives, and verification pattern) was
materialized from a reusable template's exact tagged snapshot rather than carrying that template's
Git history or product screens. See [the provenance record](docs/provenance.md).
