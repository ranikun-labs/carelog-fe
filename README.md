# Carelog

Mobile-first React frontend for Carelog — a generic customer relationship tool that keeps
customer context, timeline entries, and follow-up work in one place. Built on a localized public
site, a mobile app shell, typed ko/en messages, pre-rendering, accessible navigation, and reusable
UI primitives.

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

**준비 확인과 첫 실행**
- 원점 준비는 인증 없는 보호 API GET이 401을 돌려줄 때 끝난다. 최대 6분 동안 000/502/503/504는 재시도한다. POST는 결과가 불확실할 수 있어 재시도하지 않는다.
- 측정 중 000/502/503/504가 나오면 INVALID로 중단한다. 다시 실행하기 전에 한도 창이 풀리도록 1분 이상 기다린다.

**UNKNOWN (실행 전 확인)**
- Carelog 빈 본문 가입의 기대 상태(400/422). 다르면 FAIL로 드러난다.
- Carelog `userId`에 하이픈이 허용되는지(접두어 형식이 하이픈을 쓴다).
- Carelog 이벤트 저장 본문의 `occurredAt` 형식(UTC 시각을 보낸다).
- Gateway 429와 Worker 429의 구분은 하지 않는다(아래 PROD 목록 참고).

**소유**
- Finance journal API 계약(경로·본문·상태 코드)이 바뀌면 `finance.sh`를 같은 PR에서 함께 고친다. 담당: finance-harness-fe 소유자.
- Carelog API 계약이 바뀌면 `carelog.sh`를 같은 PR에서 함께 고친다. 담당: carelog-fe 소유자.

**PROD 전 보강 항목 (이번 범위에서 뺀 것)**
- 한도 복구 확인: 429 뒤 61 s를 기다렸을 때 다음 요청이 다시 통과하는지 확인하지 않는다.
- Worker 429와 Gateway 429 구분: 응답 헤더·본문으로 어느 계층이 막았는지 판정하지 않는다. 429는 Worker 기준(N+1 번째)으로만 본다.
- 프로세스 인자 노출 방지: `jq --arg`, `curl -H`에 비밀번호·토큰이 명령행으로 나갈 수 있다. 합성 계정과 단일 사용자 클라우드 세션을 전제로 뺐다. 인증 헤더는 파일로 넘긴다.
- 대규모 mock 테스트 확장: 현재 mock 테스트는 핵심 경로만 본다.
- Carelog 이벤트의 타 계정 차단은 확인하지 않는다(기대 상태가 코드로 확정되지 않아서).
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
