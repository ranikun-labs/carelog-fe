#!/usr/bin/env bash
# RPL-202 Carelog DEV 실환경 E2E.
#   ratelimit  : 가입 6/60 s, 로그인 10/60 s 한도. 1..N 은 429 아님, N+1 은 429 (Worker)
#   logout     : 로그아웃 전 액세스 토큰 200 -> 로그아웃 204 -> 같은 액세스 토큰 401 -> 이전 refresh 404
#   regression : 가입A -> 저장(고객·이벤트) -> 긍정 대조(A 자신의 PATCH·재조회) -> refresh 후 재조회
#                -> 가입B -> B 의 고객 GET/PATCH 는 404 -> A 데이터는 그대로인지 재조회
#   all        : 위 셋을 순서대로
#
# 사용:  carelog.sh [--phase ratelimit|logout|regression|all] [--dry-run] [--help]
# 대상:  https://carelog-fe-dev.ranikunlabs.workers.dev (고정. 환경 변수로 바꿀 수 없다)
# 실행 위치: 클라우드 세션. 429 는 경로 + IPv4 또는 IPv6 /64 단위라 같은 망의 다른 사용자가 있으면 최대 60 s 막힐 수 있다.
# 종료:  0 전부 PASS / 1 FAIL / 2 사용법·도구 오류 / 3 INVALID(측정 무효)
#
# 주의: 실행 승인 전에는 실환경에 요청하지 않는다. --dry-run 은 네트워크를 쓰지 않는다.
# 소유: Carelog API 계약이 바뀌면 이 스크립트를 같은 PR 에서 함께 고친다.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

TARGET="https://carelog-fe-dev.ranikunlabs.workers.dev"
PHASE="all"
DRY_RUN=0

SIGNUP_PATH="/api/v1/auth/carelog/registration"
LOGIN_PATH="/api/v1/auth/login"
LOGOUT_PATH="/api/v1/auth/logout"
REFRESH_PATH="/api/v1/auth/refresh"
CUSTOMERS_PATH="/api/v1/users/customers"
EVENTS_PATH="/api/v1/customer-events"
READY_PATH="$CUSTOMERS_PATH"
PRODUCT_READY_PATH="/api/v1/users/managers/rpl202-probe"
# carelog-be 준비 증거 (단일 기준, RPL-504): 401 이고 JSON 본문 message 가 아래 문구와 같을 때만 "carelog-be 준비 완료"다.
#   출처: carelog-be JwtAuthenticationEntryPoint 가 내는 401 문구.
#   Gateway 가 JWT 필터에서 내는 401 은 본문이 비어 있거나(0 byte) 다른 문구라 통과하지 못하고, 예산 안에서 기다린다.
#   같은 문구를 쓰는 것이 기준이다. README "DEV 실환경 인증 E2E" 준비 확인 절과 함께 고친다.
CARELOG_BE_AUTH_MSG="인증이 필요합니다. 로그인 후 다시 시도해주세요."
# 제품 경로 준비 확인 (3단계): 공개 managers 하위 경로(인증 필요)에 carelog-be 401 문구를 요구한다.
PRODUCT_READY_MSG="$CARELOG_BE_AUTH_MSG"
# 앱 준비 확인 (4단계): Gateway 공개 경로(/api/v1/v3/api-docs)는 JWT 필터를 통과해 carelog-be 까지 간다.
# carelog-be 가 아직 안 떴으면 Gateway 가 503(업스트림 불가)을 내므로 재시도한다.
APP_READY_PATH="/api/v1/v3/api-docs"
APP_READY_MSG="$CARELOG_BE_AUTH_MSG"
# Core 준비 증거: 유효하지 않은 refresh 토큰 -> Core 401 (INVALID_REFRESH_TOKEN)
CORE_READY_MSG="유효하지 않은 Refresh Token입니다."

usage() {
  # 파일 머리의 주석 블록만 출력한다.
  awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --phase)
        [[ $# -ge 2 ]] || { echo "--phase 값 필요" >&2; exit 2; }
        PHASE="$2"
        shift 2
        ;;
      --dry-run) DRY_RUN=1; shift ;;
      -h | --help) usage; exit 0 ;;
      *) echo "알 수 없는 인자: $1" >&2; usage >&2; exit 2 ;;
    esac
  done
  case "$PHASE" in
    ratelimit | logout | regression | all) ;;
    *) echo "phase 는 ratelimit|logout|regression|all 중 하나" >&2; exit 2 ;;
  esac
}

print_plan() {
  cat <<PLAN
[dry-run] 네트워크 요청 없음. 대상: $TARGET  phase=$PHASE
  시작 시 RUN_ID 를 생성하고 모든 합성 데이터에 접두어 e2e-rpl202-<RUN_ID> 를 붙인다.
  준비 확인 1단계: GET $READY_PATH (인증 없음, 401 이 정상. 최대 6분, 503/504/000 은 재시도)
  준비 확인 2단계: POST $REFRESH_PATH 무효 토큰 (쓰기 없음). Core 401 + 메시지 준비 완료, 000/500/502/503/504 재시도
  준비 확인 3단계: GET $PRODUCT_READY_PATH (401 + JSON message 가 carelog-be 문구와 일치할 때만 준비 완료.
                   빈 본문·비JSON·다른 401 은 Gateway 직접 응답으로 보고 재시도, 000/502/503/504 재시도, 500 은 FAIL)
  준비 확인 4단계: GET $APP_READY_PATH (401 + carelog-be 문구 일치 시 앱 준비 완료, 빈 본문·다른 401 은 재시도, 000/502/503/504 재시도)
  ratelimit: 창 대기 61 s -> POST $SIGNUP_PATH 빈 본문 6회(400) -> 7회째 429
             창 대기 61 s -> POST $LOGIN_PATH 없는 계정 10회(401) -> 11회째 429
  logout   : 가입 -> 로그인 -> GET $CUSTOMERS_PATH 200 -> POST $LOGOUT_PATH 204
             -> 같은 액세스 토큰 GET 401 -> POST $REFRESH_PATH 이전 토큰 404
  regression: 가입A -> 로그인A -> POST $CUSTOMERS_PATH -> PATCH(긍정 대조) -> GET
              -> POST $EVENTS_PATH -> GET $EVENTS_PATH?customerId= -> refresh -> GET
              -> 가입B -> 로그인B -> B의 GET/PATCH 404 -> A 재조회로 값 보존 확인
PLAN
}

# 고객 공개 ID 와 표시 이름을 확인하는 GET (긍정 증거)
get_customer() {
  # get_customer STEP AUTH_FILE CUSTOMER_ID EXPECT_NAME
  local step="$1" auth="$2" cid="$3" name="$4"
  req GET "$CUSTOMERS_PATH/$cid" "$step" -H "@$auth"
  expect "$step" GET "$CUSTOMERS_PATH/{id}" "200" "고객 조회"
  require_json "$step" GET "$CUSTOMERS_PATH/{id}" "$REQ_BODY" "고객 조회 응답"
  assert_that "$step" GET "$CUSTOMERS_PATH/{id}" \
    "$(jq -e --arg id "$cid" --arg n "$name" '(.data // .) | (.publicId == $id and .displayName == $n)' "$REQ_BODY" >/dev/null 2>&1; echo $?)" \
    "고객 id 와 표시 이름이 저장값과 일치"
}

# 가입: 합성 계정 CL_USER / CL_PW (CL_PW 는 출력하지 않는다)
cl_signup() {
  local label="$1"
  CL_USER="$PREFIX-$label"
  CL_PW="$(new_password)"
  local body
  body="$(body_file --arg u "$CL_USER" --arg e "$CL_USER@example.test" --arg p "$CL_PW" \
    '{userId:$u,email:$e,password:$p,name:"RPL202 synthetic"}')"
  req POST "$SIGNUP_PATH" "signup-$label" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(new_uuid4)" --data-binary "@$body"
  expect "signup-$label" POST "$SIGNUP_PATH" "2xx" "합성 계정 $label 가입"
}

# 로그인: CL_ACCESS / CL_REFRESH 설정
cl_login() {
  local label="$1" body
  body="$(body_file --arg u "$CL_USER" --arg p "$CL_PW" '{userId:$u,password:$p}')"
  req POST "$LOGIN_PATH" "login-$label" -H 'Content-Type: application/json' --data-binary "@$body"
  expect "login-$label" POST "$LOGIN_PATH" "2xx" "계정 $label 로그인"
  require_json "login-$label" POST "$LOGIN_PATH" "$REQ_BODY" "로그인 응답"
  CL_ACCESS="$(jq -r '(.data // .).accessToken // empty' "$REQ_BODY")"
  CL_REFRESH="$(jq -r '(.data // .).refreshToken // empty' "$REQ_BODY")"
  assert_that "login-$label" POST "$LOGIN_PATH" \
    "$([[ -n "$CL_ACCESS" && -n "$CL_REFRESH" ]] && echo 0 || echo 1)" "로그인 응답에 토큰 쌍 존재"
}

# ---------------------------------------------------------------- ratelimit
phase_ratelimit() {
  local empty_body
  empty_body="$(body_file -n '{}')"
  # 가입: 빈 본문. Worker 는 업스트림 전에 세므로 7번째는 429. 1~6번은 계정을 만들지 않고 400 을 받는다(코드 확인).
  LIMIT_IDEMPOTENCY=1 limit_check signup-limit "$SIGNUP_PATH" "$empty_body" 6 "400"

  local login_body
  login_body="$(body_file --arg u "x$PREFIX" --arg p "$(new_password)" '{userId:$u,password:$p}')"
  limit_check login-limit "$LOGIN_PATH" "$login_body" 10 "401"
  # 뒤따르는 단계(logout·regression)가 소진된 창에 걸리지 않도록 창이 풀릴 때까지 기다린다
  record ratelimit-tail POST "$LOGIN_PATH" "-" "INFO: 후속 단계용 창 대기 ${WINDOW_SECONDS}s"
  sleep "$WINDOW_SECONDS"
}

# ---------------------------------------------------------------- logout
phase_logout() {
  cl_signup logout
  cl_login logout
  local old_access="$CL_ACCESS" old_refresh="$CL_REFRESH" auth
  auth="$(auth_file "$old_access")"

  req GET "$CUSTOMERS_PATH" "logout-before" -H "@$auth"
  expect logout-before GET "$CUSTOMERS_PATH" "200" "로그아웃 전 액세스 토큰으로 보호 API 200"

  req POST "$LOGOUT_PATH" "logout" -H "@$auth"
  expect logout POST "$LOGOUT_PATH" "2xx" "로그아웃 2xx (서버 세션 폐기)"

  req GET "$CUSTOMERS_PATH" "logout-after" -H "@$auth"
  expect logout-after GET "$CUSTOMERS_PATH" "401" "로그아웃 후 같은 액세스 토큰 401"

  local body
  body="$(body_file --arg t "$old_refresh" '{refreshToken:$t}')"
  req POST "$REFRESH_PATH" "refresh-after-logout" -H 'Content-Type: application/json' --data-binary "@$body"
  expect refresh-after-logout POST "$REFRESH_PATH" "404" "로그아웃 후 이전 refresh 토큰 404 (세션 없음)"
  require_json refresh-after-logout POST "$REFRESH_PATH" "$REQ_BODY" "refresh 거부 응답"
  # REFRESH_TOKEN_NOT_FOUND (IdentityHttpExceptionHandler) 의 상태와 메시지를 함께 확인한다
  assert_that refresh-after-logout POST "$REFRESH_PATH" \
    "$(jq -e '.status == 404 and .message == "Refresh Token을 찾을 수 없습니다."' "$REQ_BODY" >/dev/null 2>&1; echo $?)" \
    "거부 응답이 REFRESH_TOKEN_NOT_FOUND(404, 세션 없음) 와 일치"
}

# ---------------------------------------------------------------- regression
phase_regression() {
  local auth body cid eid marker="$PREFIX-customer" marker_b
  cl_signup a
  cl_login a
  auth="$(auth_file "$CL_ACCESS")"

  body="$(body_file --arg n "$marker" '{displayName:$n,customerMemo:"synthetic"}')"
  req POST "$CUSTOMERS_PATH" "customer-create" -H "@$auth" -H "Idempotency-Key: $(new_uuid4)" -H 'Content-Type: application/json' --data-binary "@$body"
  expect customer-create POST "$CUSTOMERS_PATH" "2xx" "고객 저장(생성)"
  require_json customer-create POST "$CUSTOMERS_PATH" "$REQ_BODY" "고객 생성 응답"
  cid="$(jq -r '(.data // .).publicId // empty' "$REQ_BODY")"
  assert_that customer-create POST "$CUSTOMERS_PATH" "$([[ -n "$cid" ]] && echo 0 || echo 1)" "생성 응답에 publicId 존재"

  # 긍정 대조: A 가 같은 PATCH 를 성공시키고, 재조회로 값이 바뀌었는지 확인
  body="$(body_file --arg n "$marker-edited" '{displayName:$n}')"
  req PATCH "$CUSTOMERS_PATH/$cid" "owner-patch" -H "@$auth" -H 'Content-Type: application/json' --data-binary "@$body"
  expect owner-patch PATCH "$CUSTOMERS_PATH/{id}" "2xx" "A 본인 고객 PATCH 성공 (긍정 대조)"
  get_customer owner-read-1 "$auth" "$cid" "$marker-edited"

  body="$(body_file --arg c "$cid" --arg t "$(utc_now)" '{customerId:$c,status:"OCCURRED",occurredAt:$t,note:"synthetic"}')"
  req POST "$EVENTS_PATH" "event-create" -H "@$auth" -H "Idempotency-Key: $(new_uuid4)" -H 'Content-Type: application/json' --data-binary "@$body"
  expect event-create POST "$EVENTS_PATH" "2xx" "이벤트 저장"
  require_json event-create POST "$EVENTS_PATH" "$REQ_BODY" "이벤트 생성 응답"
  eid="$(jq -r '(.data // .).id // empty' "$REQ_BODY")"
  assert_that event-create POST "$EVENTS_PATH" "$([[ -n "$eid" ]] && echo 0 || echo 1)" "생성 응답에 id 존재"

  req GET "$EVENTS_PATH?customerId=$cid" "event-read" -H "@$auth"
  expect event-read GET "$EVENTS_PATH" "200" "이벤트 목록 재조회"
  require_json event-read GET "$EVENTS_PATH" "$REQ_BODY" "이벤트 목록 응답"
  assert_that event-read GET "$EVENTS_PATH" \
    "$(jq -e --arg id "$eid" '[.. | objects | select(.id? == $id)] | length > 0' "$REQ_BODY" >/dev/null 2>&1; echo $?)" \
    "저장한 이벤트가 목록에 있음"

  # 새로고침: refresh 로 토큰 회전 후 새 토큰으로 재조회
  body="$(body_file --arg t "$CL_REFRESH" '{refreshToken:$t}')"
  req POST "$REFRESH_PATH" "refresh-regression" -H 'Content-Type: application/json' --data-binary "@$body"
  expect refresh-regression POST "$REFRESH_PATH" "2xx" "refresh 로 새 토큰 발급"
  require_json refresh-regression POST "$REFRESH_PATH" "$REQ_BODY" "refresh 응답"
  CL_ACCESS="$(jq -r '(.data // .).accessToken // empty' "$REQ_BODY")"
  CL_REFRESH="$(jq -r '(.data // .).refreshToken // empty' "$REQ_BODY")"
  assert_that refresh-regression POST "$REFRESH_PATH" \
    "$([[ -n "$CL_ACCESS" && -n "$CL_REFRESH" ]] && echo 0 || echo 1)" "새 토큰 쌍 존재"
  auth="$(auth_file "$CL_ACCESS")"
  get_customer reread-after-refresh "$auth" "$cid" "$marker-edited"

  # 타 계정: B 는 A 의 고객을 읽거나 고칠 수 없다(404 = CUSTOMER_NOT_FOUND)
  cl_signup b
  cl_login b
  local b_auth
  b_auth="$(auth_file "$CL_ACCESS")"
  req GET "$CUSTOMERS_PATH/$cid" "cross-get" -H "@$b_auth"
  expect cross-get GET "$CUSTOMERS_PATH/{id}" "404" "타 계정 고객 GET 404"

  marker_b="$marker-b-attempt"
  body="$(body_file --arg n "$marker_b" '{displayName:$n}')"
  req PATCH "$CUSTOMERS_PATH/$cid" "cross-patch" -H "@$b_auth" -H 'Content-Type: application/json' --data-binary "@$body"
  expect cross-patch PATCH "$CUSTOMERS_PATH/{id}" "404" "타 계정 고객 PATCH 404"

  # B 시도 뒤 A 가 재조회: 값과 id 가 그대로여야 한다
  get_customer owner-read-after-cross "$auth" "$cid" "$marker-edited"
}

carelog_core_ready() {
  # 2단계: Core 준비 확인. 쓰기 없는 무효 refresh 토큰 요청. Core 가 JSON 500 을 내는 콜드 상태는 여기서만 재시도한다.
  local bogus
  bogus="$(body_file --arg t "bogus-$PREFIX" '{refreshToken:$t}')"
  # Core 재시도는 창(61 s)마다 1회 + 최대 5회: refresh 한도(20/60) 를 넘지 않게 한다.
  # local 로 둬서 제품 준비 단계(기본 24x15 s)에 값이 새지 않게 한다.
  local PROBE_BUDGET=5 PROBE_INTERVAL="$WINDOW_SECONDS"
  probe_until warmup-core POST "$REFRESH_PATH" "000 500 502 503 504" 401 "$CORE_READY_MSG" \
    -H 'Content-Type: application/json' --data-binary "@$bogus"
}

main() {
  parse_args "$@"
  if (( DRY_RUN )); then
    print_plan
    exit 0
  fi
  require_tools
  start_run "$TARGET" "carelog-$PHASE"
  wait_ready "$READY_PATH"
  carelog_core_ready
  # 3단계·4단계: carelog-be 준비 확인. 401 이어도 carelog-be 문구가 아니면(Gateway 직접 401) 준비 완료로 보지 않는다 (RPL-504).
  # 이 두 단계만 PROBE_WAIT_UNMATCHED 를 켠다. Core 준비(warmup-core)는 Finance 와 공용이라 기존 규칙을 그대로 둔다.
  local PROBE_WAIT_UNMATCHED=1
  # 3단계: 제품 경로. 공개 managers 하위 경로는 인증이 필요해 401 이 정상이지만, 본문 문구로 carelog-be 의 응답인지 확인한다.
  probe_until warmup-product GET "$PRODUCT_READY_PATH" "000 502 503 504" 401 "$PRODUCT_READY_MSG"
  # 4단계: carelog-be 앱 자체 준비 확인 (warmup-carelog-app). Core 가 가입 때 carelog-be 를 호출하므로 가입 전에 끝낸다.
  probe_until warmup-carelog-app GET "$APP_READY_PATH" "000 502 503 504" 401 "$APP_READY_MSG"

  case "$PHASE" in
    ratelimit) phase_ratelimit ;;
    logout) phase_logout ;;
    regression) phase_regression ;;
    all)
      phase_ratelimit
      phase_logout
      phase_regression
      ;;
  esac
  print_summary
  echo "PASS: carelog $PHASE (RUN_ID $RUN_ID)"
}

main "$@"
