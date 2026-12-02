#!/usr/bin/env bash
# RPL-202 Carelog DEV 실환경 E2E.
#   ratelimit  : 가입·로그인 POST 가 한도(Worker 6/60 s 가입, 10/60 s 로그인)를 넘으면 429
#   logout     : 로그아웃 후 이전 refresh 토큰이 401/404 로 거부되는지
#   regression : 가입 -> 저장 -> 새로고침(refresh) 후 재조회 -> 타 계정 GET/PATCH/목록 차단
#   all        : 위 셋을 순서대로(사이에 창 해제 대기)
#
# 사용:  carelog.sh [--phase ratelimit|logout|regression|all] [--dry-run] [--help]
# 환경:  CARELOG_ORIGIN (기본: DEV Worker), RPL202_RESULT_DIR, RPL202_WINDOW_WAIT_SECONDS
# 종료:  0 전부 PASS / 1 단언 실패 / 2 사용법·도구 오류
#
# 주의: 이 스크립트는 실행 승인 전에는 실환경에 요청하지 않는다. --dry-run 은 네트워크를 쓰지 않는다.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

ORIGIN="${CARELOG_ORIGIN:-https://carelog-fe-dev.ranikunlabs.workers.dev}"
PHASE="all"
DRY_RUN=0

SIGNUP_PATH="/api/v1/auth/carelog/registration"
LOGIN_PATH="/api/v1/auth/login"
LOGOUT_PATH="/api/v1/auth/logout"
REFRESH_PATH="/api/v1/auth/refresh"
CUSTOMERS_PATH="/api/v1/users/customers"
EVENTS_PATH="/api/v1/customer-events"

usage() {
  # 파일 머리의 주석 블록만 출력한다.
  awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --phase)
        [[ $# -ge 2 ]] || { echo "--phase 값 필요" >&2; exit 2; }
        PHASE="$2"; shift 2 ;;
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
[dry-run] 네트워크 요청 없음. 대상: $ORIGIN  phase=$PHASE
  ratelimit : 원점 준비 확인(GET /) -> POST $SIGNUP_PATH 빈 본문 x7 (7번째 429 기대)
              -> POST $LOGIN_PATH 없는 합성 계정 x최대12 (429 나올 때까지)
              -> 창 해제 대기
  logout    : 합성 가입 -> 로그인 -> POST $LOGOUT_PATH (2xx) -> POST $REFRESH_PATH 이전 토큰 (401/404 기대)
  regression: 합성 가입A -> 로그인A -> POST $CUSTOMERS_PATH -> POST $EVENTS_PATH -> GET $EVENTS_PATH?customerId=
              -> POST $REFRESH_PATH -> GET $CUSTOMERS_PATH/{id} 재조회
              -> 합성 가입B -> 로그인B -> B로 GET/PATCH 고객, GET 이벤트 목록 (차단 기대)
PLAN
}

# ---------------------------------------------------------------- ratelimit
phase_ratelimit() {
  local i hit=0 code login_file signup_file
  local invalid_signup_file="$WORK_DIR/signup-empty.json"
  printf '{}' >"$invalid_signup_file"

  # 가입: Worker 는 업스트림 전에 카운트하므로 7번째는 429 여야 한다.
  # 1~6번은 빈 본문이라 업스트림에서 거부되며 계정은 생기지 않는다.
  # Gateway RequestRateLimiter(burst 4) 가 5·6번째를 먼저 429 로 막을 수 있다. 그래도 7번째 판정은 같다.
  for i in 1 2 3 4 5 6 7; do
    req POST "$SIGNUP_PATH" "signup-probe-$i" \
      -H 'Content-Type: application/json' -H "Idempotency-Key: $(new_key)" \
      --data-binary "@$invalid_signup_file"
    record "signup-probe-$i" POST "$SIGNUP_PATH" "$REQ_CODE" \
      "관찰: retry-after=$(header_value retry-after)"
  done
  assert_code signup-limit POST "$SIGNUP_PATH" "$REQ_CODE" "429" \
    "가입 7번째 요청 429 (Worker 6/60 s)"
  wait_window "$(header_value retry-after)"

  # 로그인: 없는 합성 계정으로 시도한다(성공 세션 없음). 429 가 나올 때까지 최대 12회.
  # Carelog 로그인은 Gateway 한도가 없으므로 기대값은 11회째(Worker 10/60 s)다.
  local nonexistent pw
  nonexistent="rpl202x$(new_suffix)"
  pw="$(new_password)"
  login_file="$(jq -cn --arg u "$nonexistent" --arg p "$pw" '{userId:$u,password:$p}' | json_file)"
  for i in $(seq 1 12); do
    req POST "$LOGIN_PATH" "login-probe-$i" \
      -H 'Content-Type: application/json' --data-binary "@$login_file"
    if [[ "$REQ_CODE" == "429" ]]; then
      hit="$i"
      break
    fi
    record "login-probe-$i" POST "$LOGIN_PATH" "$REQ_CODE" "관찰: 한도 전 응답"
  done
  assert_true login-limit POST "$LOGIN_PATH" "$REQ_CODE" \
    "$([[ "$hit" -gt 0 ]] && echo 0 || echo 1)" \
    "로그인 429 (시도 ${hit}회째, 기대 11회째, retry-after=$(header_value retry-after))"
  wait_window "$(header_value retry-after)"
}

# ---------------------------------------------------------------- helpers
# 합성 계정 가입. 결과: CL_USER, CL_PW (메모리에만)
carelog_signup() {
  local label="$1"
  CL_USER="rpl202$(new_suffix)"
  CL_PW="$(new_password)"
  local email="$CL_USER@example.test"
  local body
  body="$(jq -cn --arg u "$CL_USER" --arg e "$email" --arg p "$CL_PW" \
    '{userId:$u,email:$e,password:$p,name:"RPL202 synthetic"}' | json_file)"
  req POST "$SIGNUP_PATH" "signup-$label" \
    -H 'Content-Type: application/json' -H "Idempotency-Key: $(new_key)" \
    --data-binary "@$body"
  assert_2xx "signup-$label" POST "$SIGNUP_PATH" "$REQ_CODE" "합성 계정 $label 가입"
}

# 로그인. 결과: CL_ACCESS, CL_REFRESH
carelog_login() {
  local label="$1"
  local body
  body="$(jq -cn --arg u "$CL_USER" --arg p "$CL_PW" '{userId:$u,password:$p}' | json_file)"
  req POST "$LOGIN_PATH" "login-$label" \
    -H 'Content-Type: application/json' --data-binary "@$body"
  assert_2xx "login-$label" POST "$LOGIN_PATH" "$REQ_CODE" "계정 $label 로그인"
  CL_ACCESS="$(json_field "$REQ_BODY" accessToken)"
  CL_REFRESH="$(json_field "$REQ_BODY" refreshToken)"
  assert_true "login-$label" POST "$LOGIN_PATH" "$REQ_CODE" \
    "$([[ -n "$CL_ACCESS" && -n "$CL_REFRESH" ]] && echo 0 || echo 1)" \
    "로그인 응답에 토큰 쌍 존재"
}

carelog_refresh() {
  local token="$1" label="$2"
  local body
  body="$(jq -cn --arg t "$token" '{refreshToken:$t}' | json_file)"
  req POST "$REFRESH_PATH" "refresh-$label" \
    -H 'Content-Type: application/json' --data-binary "@$body"
}

# ---------------------------------------------------------------- logout
phase_logout() {
  carelog_signup logout
  carelog_login logout
  local old_refresh="$CL_REFRESH"
  local auth
  auth="$(auth_header_file "$CL_ACCESS")"

  req POST "$LOGOUT_PATH" "logout" -H "@$auth"
  assert_2xx logout POST "$LOGOUT_PATH" "$REQ_CODE" "로그아웃 2xx"

  carelog_refresh "$old_refresh" "after-logout"
  assert_code refresh-after-logout POST "$REFRESH_PATH" "$REQ_CODE" "401 404" \
    "로그아웃 후 이전 refresh 토큰 거부"
}

# ---------------------------------------------------------------- regression
phase_regression() {
  local suffix cust_name cust_id evt_id auth
  carelog_signup a
  carelog_login a

  auth="$(auth_header_file "$CL_ACCESS")"
  suffix="$(new_suffix)"
  cust_name="RPL202 고객 $suffix"
  local cust_body
  cust_body="$(jq -cn --arg n "$cust_name" '{displayName:$n,customerMemo:"synthetic"}' | json_file)"
  req POST "$CUSTOMERS_PATH" "customer-create" -H "@$auth" \
    -H 'Content-Type: application/json' --data-binary "@$cust_body"
  assert_2xx customer-create POST "$CUSTOMERS_PATH" "$REQ_CODE" "고객 저장(생성)"
  cust_id="$(jq -r '(.data // .).publicId // empty' "$REQ_BODY")"
  [[ -n "$cust_id" ]] || fail_exit "고객 응답에 publicId 없음"

  local evt_body
  evt_body="$(jq -cn --arg c "$cust_id" --arg t "$(iso_now)" \
    '{customerId:$c,status:"OCCURRED",occurredAt:$t,note:"synthetic"}' | json_file)"
  req POST "$EVENTS_PATH" "event-create" -H "@$auth" \
    -H 'Content-Type: application/json' --data-binary "@$evt_body"
  assert_2xx event-create POST "$EVENTS_PATH" "$REQ_CODE" "이벤트 저장"
  evt_id="$(jq -r '(.data // .).id // empty' "$REQ_BODY")"
  [[ -n "$evt_id" ]] || fail_exit "이벤트 응답에 id 없음"

  req GET "$EVENTS_PATH?customerId=$cust_id" "event-read" -H "@$auth"
  assert_2xx event-read GET "$EVENTS_PATH" "$REQ_CODE" "이벤트 목록 재조회"
  assert_true event-read GET "$EVENTS_PATH" "$REQ_CODE" \
    "$(json_contains_key_value "$REQ_BODY" id "$evt_id" && echo 0 || echo 1)" \
    "저장한 이벤트가 목록에 있음"

  # 새로고침: refresh 로 토큰 회전 후 새 토큰으로 재조회
  carelog_refresh "$CL_REFRESH" "regression"
  assert_2xx refresh-regression POST "$REFRESH_PATH" "$REQ_CODE" "refresh 로 새 토큰 발급"
  CL_ACCESS="$(json_field "$REQ_BODY" accessToken)"
  CL_REFRESH="$(json_field "$REQ_BODY" refreshToken)"
  auth="$(auth_header_file "$CL_ACCESS")"

  req GET "$CUSTOMERS_PATH/$cust_id" "customer-reread" -H "@$auth"
  assert_2xx customer-reread GET "$CUSTOMERS_PATH/{id}" "$REQ_CODE" "새로고침 후 고객 재조회"
  assert_true customer-reread GET "$CUSTOMERS_PATH/{id}" "$REQ_CODE" \
    "$(jq -e --arg n "$cust_name" '(.data // .).displayName == $n' "$REQ_BODY" >/dev/null && echo 0 || echo 1)" \
    "재조회한 고객 이름이 저장값과 일치"

  # 타 계정 차단
  carelog_signup b
  carelog_login b
  local b_auth
  b_auth="$(auth_header_file "$CL_ACCESS")"

  req GET "$CUSTOMERS_PATH/$cust_id" "cross-get" -H "@$b_auth"
  assert_code cross-get GET "$CUSTOMERS_PATH/{id}" "$REQ_CODE" "403 404" "타 계정 고객 GET 차단"

  local patch_body
  patch_body="$(jq -cn '{displayName:"cross-account-attempt"}' | json_file)"
  req PATCH "$CUSTOMERS_PATH/$cust_id" "cross-patch" -H "@$b_auth" \
    -H 'Content-Type: application/json' --data-binary "@$patch_body"
  assert_code cross-patch PATCH "$CUSTOMERS_PATH/{id}" "$REQ_CODE" "403 404" "타 계정 고객 PATCH 차단"

  # 이벤트 목록: 403/404 이거나, 200 이면 A 의 이벤트 id 가 보이면 안 된다.
  req GET "$EVENTS_PATH?customerId=$cust_id" "cross-events" -H "@$b_auth"
  local leaked=1
  if [[ "$REQ_CODE" =~ ^(403|404)$ ]]; then leaked=0; fi
  if [[ "$REQ_CODE" == "200" ]] && ! json_contains_key_value "$REQ_BODY" id "$evt_id"; then leaked=0; fi
  assert_true cross-events GET "$EVENTS_PATH" "$REQ_CODE" "$leaked" \
    "타 계정 이벤트 목록에 A 데이터 없음 (403/404 또는 빈 200)"
}

main() {
  parse_args "$@"
  if (( DRY_RUN )); then
    print_plan
    exit 0
  fi
  require_tools
  init_tsv "carelog-$PHASE"
  wait_ready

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
  echo "PASS: carelog $PHASE"
}

main "$@"
