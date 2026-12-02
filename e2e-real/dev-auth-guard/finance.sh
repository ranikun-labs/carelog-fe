#!/usr/bin/env bash
# RPL-202 Finance DEV 실환경 E2E.
#   ratelimit  : 가입·로그인 POST 가 Worker 한도(6/60 s 가입, 10/60 s 로그인)를 넘으면 429
#   regression : 가입 -> 로그인 -> 저장(journal 생성) -> 재조회 -> 재로그인 후 재조회 -> 타 계정 상세·삭제 차단
#   all        : 위 둘을 순서대로(사이에 창 해제 대기)
# Finance 에는 로그아웃 엔드포인트가 이 범위에 없으므로 logout 단계는 Carelog 스크립트에만 있다.
#
# 사용:  finance.sh [--phase ratelimit|regression|all] [--dry-run] [--help]
# 환경:  FINANCE_ORIGIN (기본: DEV Worker), RPL202_RESULT_DIR, RPL202_WINDOW_WAIT_SECONDS
# 종료:  0 전부 PASS / 1 단언 실패 / 2 사용법·도구 오류
#
# 주의: 실행 승인 전에는 실환경에 요청하지 않는다. --dry-run 은 네트워크를 쓰지 않는다.
# UNKNOWN(실행 전 확인): 로그인 userId 가 가입 email 과 같은지. 기본값은 email 을 쓴다.
#   다르면 실행 시 로그인이 401 로 실패해 단언에서 멈춘다(숨기지 않는다).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

ORIGIN="${FINANCE_ORIGIN:-https://finance-harness-fe-dev.ranikunlabs.workers.dev}"
PHASE="all"
DRY_RUN=0

SIGNUP_PATH="/api/v1/auth/finance-reference/signup"
LOGIN_PATH="/api/v1/auth/finance-reference/login"
JOURNALS_PATH="/api/finance/journals"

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
    ratelimit | regression | all) ;;
    *) echo "phase 는 ratelimit|regression|all 중 하나" >&2; exit 2 ;;
  esac
}

print_plan() {
  cat <<PLAN
[dry-run] 네트워크 요청 없음. 대상: $ORIGIN  phase=$PHASE
  ratelimit : 원점 준비 확인(GET /) -> POST $SIGNUP_PATH 빈 본문 x7 (7번째 429 기대)
              -> POST $LOGIN_PATH 없는 합성 계정 x최대12 (429 나올 때까지) -> 창 해제 대기
  regression: 합성 가입A -> 로그인A -> POST $JOURNALS_PATH (study) -> GET $JOURNALS_PATH
              -> GET $JOURNALS_PATH/{id} -> 재로그인A -> 재조회
              -> 합성 가입B -> 로그인B -> B로 GET 상세, POST {id}/delete (차단 기대)
              -> A로 상세 재조회 (B 시도 뒤에도 남아 있어야 함)
PLAN
}

# ---------------------------------------------------------------- ratelimit
phase_ratelimit() {
  local i hit=0 invalid_signup_file="$WORK_DIR/signup-empty.json" login_file nonexistent pw
  printf '{}' >"$invalid_signup_file"

  # 가입: Worker 는 업스트림 전에 카운트하므로 7번째는 429 여야 한다. 1~6번은 빈 본문이라 계정이 생기지 않는다.
  for i in 1 2 3 4 5 6 7; do
    req POST "$SIGNUP_PATH" "signup-probe-$i" \
      -H 'Content-Type: application/json' --data-binary "@$invalid_signup_file"
    record "signup-probe-$i" POST "$SIGNUP_PATH" "$REQ_CODE" \
      "관찰: retry-after=$(header_value retry-after)"
  done
  assert_code signup-limit POST "$SIGNUP_PATH" "$REQ_CODE" "429" \
    "가입 7번째 요청 429 (Worker 6/60 s)"
  wait_window "$(header_value retry-after)"

  # 로그인: 없는 합성 계정. Worker 10/60 s 가 기대 11회째다.
  # Gateway exchange 한도(burst 6, 3/s)가 더 일찍 막으면 그 회차에서 429 가 나온다. 회차와 헤더를 기록한다.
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
    "로그인 429 (시도 ${hit}회째, retry-after=$(header_value retry-after))"
  wait_window "$(header_value retry-after)"
}

# ---------------------------------------------------------------- helpers
# 합성 계정 가입. 결과: FN_EMAIL, FN_PW
finance_signup() {
  local label="$1" body
  FN_EMAIL="rpl202-$(new_suffix)@example.test"
  FN_PW="$(new_password)"
  body="$(jq -cn --arg e "$FN_EMAIL" --arg p "$FN_PW" '{email:$e,password:$p}' | json_file)"
  req POST "$SIGNUP_PATH" "signup-$label" \
    -H 'Content-Type: application/json' --data-binary "@$body"
  # FE 계약: 201 또는 202 성공, 409 는 계정 존재
  assert_code "signup-$label" POST "$SIGNUP_PATH" "$REQ_CODE" "201 202" "합성 계정 $label 가입"
}

# 로그인. 결과: FN_ACCESS. userId 는 UNKNOWN 이라 email 을 사용한다.
finance_login() {
  local label="$1" body
  body="$(jq -cn --arg u "$FN_EMAIL" --arg p "$FN_PW" '{userId:$u,password:$p}' | json_file)"
  req POST "$LOGIN_PATH" "login-$label" \
    -H 'Content-Type: application/json' --data-binary "@$body"
  assert_2xx "login-$label" POST "$LOGIN_PATH" "$REQ_CODE" "계정 $label 로그인"
  FN_ACCESS="$(json_field "$REQ_BODY" accessToken)"
  assert_true "login-$label" POST "$LOGIN_PATH" "$REQ_CODE" \
    "$([[ -n "$FN_ACCESS" ]] && echo 0 || echo 1)" "로그인 응답에 accessToken 존재"
}

# ---------------------------------------------------------------- regression
phase_regression() {
  local auth journal_id revision create_body
  finance_signup a
  finance_login a
  auth="$(auth_header_file "$FN_ACCESS")"

  create_body="$(jq -cn --arg t "$(iso_now)" --arg title "RPL202 synthetic $(new_suffix)" '{
    type:"study", title:$title, occurredAt:$t, timeZone:"Asia/Seoul",
    keyContent:"synthetic", openQuestions:[]
  }' | json_file)"
  req POST "$JOURNALS_PATH" "journal-create" -H "@$auth" \
    -H 'Content-Type: application/json' -H "Idempotency-Key: $(new_key)" \
    --data-binary "@$create_body"
  assert_2xx journal-create POST "$JOURNALS_PATH" "$REQ_CODE" "journal 저장"
  journal_id="$(jq -r '(.data // .).journalId // empty' "$REQ_BODY")"
  [[ -n "$journal_id" ]] || fail_exit "journal 응답에 journalId 없음"

  req GET "$JOURNALS_PATH" "journal-list" -H "@$auth"
  assert_2xx journal-list GET "$JOURNALS_PATH" "$REQ_CODE" "목록 재조회"
  assert_true journal-list GET "$JOURNALS_PATH" "$REQ_CODE" \
    "$(json_contains_key_value "$REQ_BODY" journalId "$journal_id" && echo 0 || echo 1)" \
    "저장한 journal 이 목록에 있음"

  # late read 전에 재로그인(access token 300 s)
  finance_login a-relogin
  auth="$(auth_header_file "$FN_ACCESS")"
  req GET "$JOURNALS_PATH/$journal_id" "journal-reread" -H "@$auth"
  assert_2xx journal-reread GET "$JOURNALS_PATH/{id}" "$REQ_CODE" "재로그인 후 상세 재조회"
  revision="$(jq -r '(.data // .).revision // empty' "$REQ_BODY")"
  [[ -n "$revision" ]] || fail_exit "상세 응답에 revision 없음"

  # 타 계정 차단
  finance_signup b
  finance_login b
  local b_auth
  b_auth="$(auth_header_file "$FN_ACCESS")"

  req GET "$JOURNALS_PATH/$journal_id" "cross-get" -H "@$b_auth"
  assert_code cross-get GET "$JOURNALS_PATH/{id}" "$REQ_CODE" "403 404" "타 계정 journal 상세 차단"

  local del_body
  del_body="$(jq -cn --argjson r "$revision" '{expectedRevision:$r}' | json_file)"
  req POST "$JOURNALS_PATH/$journal_id/delete" "cross-delete" -H "@$b_auth" \
    -H 'Content-Type: application/json' --data-binary "@$del_body"
  assert_true cross-delete POST "$JOURNALS_PATH/{id}/delete" "$REQ_CODE" \
    "$([[ ! "$REQ_CODE" =~ ^2[0-9][0-9]$ ]] && echo 0 || echo 1)" \
    "타 계정 journal 삭제 차단(2xx 아님)"

  # 차단 시도 뒤에도 A 가 상세를 읽을 수 있어야 한다(삭제되지 않았음)
  req GET "$JOURNALS_PATH/$journal_id" "journal-after-cross" -H "@$auth"
  assert_2xx journal-after-cross GET "$JOURNALS_PATH/{id}" "$REQ_CODE" \
    "타 계정 시도 후 A 의 journal 유지"
}

main() {
  parse_args "$@"
  if (( DRY_RUN )); then
    print_plan
    exit 0
  fi
  require_tools
  init_tsv "finance-$PHASE"
  wait_ready

  case "$PHASE" in
    ratelimit) phase_ratelimit ;;
    regression) phase_regression ;;
    all)
      phase_ratelimit
      phase_regression
      ;;
  esac
  print_summary
  echo "PASS: finance $PHASE"
}

main "$@"
