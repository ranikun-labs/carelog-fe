#!/usr/bin/env bash
# RPL-202 Finance DEV 실환경 E2E.
#   ratelimit  : 가입 6/60 s, 로그인 10/60 s 한도. 1..N 은 429 아님, N+1 은 429 (Worker)
#   regression : 가입A -> 로그인 -> journal 저장 -> 재조회 -> 재로그인 후 상세 재조회(긍정 대조)
#                -> 가입B -> B 의 상세 GET 404, 삭제 403/404 -> A 가 같은 id·내용·revision 을 다시 읽는지 확인
#   all        : 위 둘을 순서대로
# Finance 에는 로그아웃 단계가 이 범위에 없다.
#
# 사용:  finance.sh [--phase ratelimit|regression|all] [--dry-run] [--help]
# 대상:  https://finance-harness-fe-dev.ranikunlabs.workers.dev (고정. 환경 변수로 바꿀 수 없다)
#        출처: finance-harness-fe origin/dev wrangler.toml 의 name = "finance-harness-fe-dev" (workers.dev)
# 실행 위치: 클라우드 세션. 429 는 경로 + IPv4 또는 IPv6 /64 단위라 같은 망의 다른 사용자가 있으면 최대 60 s 막힐 수 있다.
# 종료:  0 전부 PASS / 1 FAIL / 2 사용법·도구 오류 / 3 INVALID(측정 무효)
#
# 주의: 실행 승인 전에는 실환경에 요청하지 않는다. --dry-run 은 네트워크를 쓰지 않는다.
# 소유: Finance journal API 계약(경로·본문·상태 코드)이 바뀌면 이 스크립트를 같은 PR 에서 함께 고친다.
# 계약 근거(finance-harness-be origin/main 기준 확인):
#   - occurredAt: 오프셋·Z 없는 현지 시각(JournalTimeResolverTests), timeZone 은 IANA 이름
#   - 생성 201 + journalId, 상세는 최상위 journalId/revision/title, 타 계정 상세·삭제는 404(journal_not_found)
# 가입 빈 본문은 400 으로 확정됐다(FE 검증·Core 검증 코드 확인). 다르면 FAIL 로 드러난다.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

TARGET="https://finance-harness-fe-dev.ranikunlabs.workers.dev"
PHASE="all"
DRY_RUN=0

SIGNUP_PATH="/api/v1/auth/finance-reference/signup"
LOGIN_PATH="/api/v1/auth/finance-reference/login"
JOURNALS_PATH="/api/finance/journals"
READY_PATH="$JOURNALS_PATH"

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
    ratelimit | regression | all) ;;
    *) echo "phase 는 ratelimit|regression|all 중 하나" >&2; exit 2 ;;
  esac
}

print_plan() {
  cat <<PLAN
[dry-run] 네트워크 요청 없음. 대상: $TARGET  phase=$PHASE
  시작 시 RUN_ID 를 생성하고 모든 합성 데이터에 접두어 e2e-rpl202-<RUN_ID> 를 붙인다.
  준비 확인 1단계: GET $READY_PATH (인증 없음, 401 이 정상. 최대 6분, 503/504/000 은 재시도)
  준비 확인 1.5단계: POST $LOGIN_PATH 없는 계정 (Core 401 "Invalid credentials." 이면 준비, 500 포함 재시도, 이후 61 s 대기)
  ratelimit: 창 대기 61 s -> POST $SIGNUP_PATH 빈 본문 6회(400) -> 7회째 429
             창 대기 61 s -> POST $LOGIN_PATH 없는 계정 10회(401) -> 11회째 429
  regression: 가입A -> 로그인A -> POST $JOURNALS_PATH (study, 오프셋 없는 현지 시각)
              -> 목록 -> 재로그인A -> GET 상세(긍정 대조, revision 확인)
              -> 가입B -> 로그인B -> B의 GET 상세 404, POST {id}/delete 403/404
              -> A가 같은 id·제목·revision 으로 다시 읽는지 확인
PLAN
}

# 가입: FN_EMAIL (소문자, 로그인 userId 와 같다), FN_PW (출력하지 않는다)
fn_signup() {
  local label="$1" body
  FN_EMAIL="$PREFIX-$label@example.test"
  FN_PW="$(new_password)"
  body="$(body_file --arg e "$FN_EMAIL" --arg p "$FN_PW" '{email:$e,password:$p}')"
  req POST "$SIGNUP_PATH" "signup-$label" -H 'Content-Type: application/json' --data-binary "@$body"
  expect "signup-$label" POST "$SIGNUP_PATH" "201 202" "합성 계정 $label 가입"
}

# 로그인: FN_ACCESS 설정. userId 는 가입 email 을 trim + lowercase 한 값이다(FE 가입 검증과 같은 규칙).
fn_login() {
  local label="$1" uid body
  uid="$(printf '%s' "$FN_EMAIL" | tr 'A-Z' 'a-z' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  body="$(body_file --arg u "$uid" --arg p "$FN_PW" '{userId:$u,password:$p}')"
  req POST "$LOGIN_PATH" "login-$label" -H 'Content-Type: application/json' --data-binary "@$body"
  expect "login-$label" POST "$LOGIN_PATH" "2xx" "계정 $label 로그인"
  require_json "login-$label" POST "$LOGIN_PATH" "$REQ_BODY" "로그인 응답"
  FN_ACCESS="$(jq -r '(.data // .).accessToken // empty' "$REQ_BODY")"
  assert_that "login-$label" POST "$LOGIN_PATH" "$([[ -n "$FN_ACCESS" ]] && echo 0 || echo 1)" \
    "로그인 응답에 accessToken 존재"
}

# 2단계 준비 확인(제품 경로): 워밍업 계정을 한 번 만들고 로그인한 뒤, 보호된 journal 목록 GET 을
# 503 동안 재시도한다. 인증 없는 GET 은 Gateway 401 에서 끝나 wake 를 일으키지 않는다.
# 워밍업 가입이 503 을 받으면 측정 무효(INVALID)다. 가입은 재시도하지 않는다(중복 생성 방지).
finance_core_ready() {
  # Core 준비 확인: 존재하지 않는 계정 로그인 -> 401 "Invalid credentials." (쓰기 없음, 로그인 시도 1회 반복 허용)
  local body
  body="$(body_file --arg u "nobody-$PREFIX@example.test" --arg p "Rpl202!nobody0" '{userId:$u,password:$p}')"
  # 로그인 재시도는 창(61 s)마다 1회 + 최대 5회: 로그인 한도(10/60) 를 넘지 않게 한다.
  local PROBE_BUDGET=5 PROBE_INTERVAL="$WINDOW_SECONDS"
  probe_until warmup-core POST "$LOGIN_PATH" "000 500 502 503 504" 401 "Invalid credentials." \
    -H 'Content-Type: application/json' --data-binary "@$body"
  record warmup-core-window POST "$LOGIN_PATH" "-" "INFO: 로그인 시도 창 대기 ${WINDOW_SECONDS}s 후 워밍업 가입"
  sleep "$WINDOW_SECONDS"
}

finance_product_ready() {
  local body auth
  finance_core_ready
  fn_signup warm
  body="$(body_file --arg u "$FN_EMAIL" --arg p "$FN_PW" '{userId:$u,password:$p}')"
  product_probe warmup-product-login POST "$LOGIN_PATH" "200" \
    -H 'Content-Type: application/json' --data-binary "@$body"
  require_json warmup-product-login POST "$LOGIN_PATH" "$REQ_BODY" "워밍업 로그인 응답"
  FN_ACCESS="$(jq -r '(.data // .).accessToken // empty' "$REQ_BODY")"
  assert_that warmup-product-login POST "$LOGIN_PATH" "$([[ -n "$FN_ACCESS" ]] && echo 0 || echo 1)" \
    "워밍업 로그인 응답에 accessToken 존재"
  auth="$(auth_file "$FN_ACCESS")"
  product_probe warmup-product-journals GET "$JOURNALS_PATH" "200" -H "@$auth"
}

# ---------------------------------------------------------------- ratelimit
phase_ratelimit() {
  local empty_body login_body
  empty_body="$(body_file -n '{}')"
  limit_check signup-limit "$SIGNUP_PATH" "$empty_body" 6 "400"

  login_body="$(body_file --arg u "x$PREFIX" --arg p "$(new_password)" '{userId:$u,password:$p}')"
  limit_check login-limit "$LOGIN_PATH" "$login_body" 10 "401"
  # 뒤따르는 regression 이 소진된 창에 걸리지 않도록 창이 풀릴 때까지 기다린다
  record ratelimit-tail POST "$LOGIN_PATH" "-" "INFO: 후속 단계용 창 대기 ${WINDOW_SECONDS}s"
  sleep "$WINDOW_SECONDS"
}

# ---------------------------------------------------------------- regression
# journal 상세를 읽어 id·제목·revision 을 확인한다. 긍정 증거.
get_journal() {
  # get_journal STEP AUTH_FILE JID REV TITLE
  local step="$1" auth="$2" jid="$3" rev="$4" title="$5"
  req GET "$JOURNALS_PATH/$jid" "$step" -H "@$auth"
  expect "$step" GET "$JOURNALS_PATH/{id}" "200" "journal 상세 조회"
  require_json "$step" GET "$JOURNALS_PATH/{id}" "$REQ_BODY" "journal 상세 응답"
  assert_that "$step" GET "$JOURNALS_PATH/{id}" \
    "$(jq -e --arg id "$jid" --argjson rev "$rev" --arg t "$title" \
      '.journalId == $id and .revision == $rev and .title == $t' "$REQ_BODY" >/dev/null 2>&1; echo $?)" \
    "journal id, revision(top-level), 제목이 저장값과 일치"
}

phase_regression() {
  local auth body jid rev title="$PREFIX-journal" b_auth
  fn_signup a
  fn_login a
  auth="$(auth_file "$FN_ACCESS")"

  # Finance 서버 계약: occurredAt 은 오프셋 없는 현지 시각 + IANA timeZone
  body="$(body_file --arg t "$title" --arg o "$(finance_local_now)" '{
    type:"study", title:$t, occurredAt:$o, timeZone:"Asia/Seoul",
    keyContent:"synthetic", openQuestions:[]
  }')"
  req POST "$JOURNALS_PATH" "journal-create" -H "@$auth" -H 'Content-Type: application/json' \
    -H "Idempotency-Key: $(new_key)" --data-binary "@$body"
  expect journal-create POST "$JOURNALS_PATH" "201" "journal 저장 201"
  require_json journal-create POST "$JOURNALS_PATH" "$REQ_BODY" "journal 생성 응답"
  jid="$(jq -r '.journalId // empty' "$REQ_BODY")"
  assert_that journal-create POST "$JOURNALS_PATH" "$([[ -n "$jid" ]] && echo 0 || echo 1)" \
    "생성 응답에 journalId 존재"

  req GET "$JOURNALS_PATH" "journal-list" -H "@$auth"
  expect journal-list GET "$JOURNALS_PATH" "200" "목록 조회"
  require_json journal-list GET "$JOURNALS_PATH" "$REQ_BODY" "목록 응답"
  assert_that journal-list GET "$JOURNALS_PATH" \
    "$(jq -e --arg id "$jid" '[.. | objects | select(.journalId? == $id)] | length > 0' "$REQ_BODY" >/dev/null 2>&1; echo $?)" \
    "저장한 journal 이 목록에 있음"

  # 긍정 대조: 재로그인(액세스 토큰 300 s) 후 A 가 상세를 읽고 revision 을 얻는다
  fn_login a-relogin
  auth="$(auth_file "$FN_ACCESS")"
  req GET "$JOURNALS_PATH/$jid" "journal-reread" -H "@$auth"
  expect journal-reread GET "$JOURNALS_PATH/{id}" "200" "재로그인 후 상세 조회 (긍정 대조)"
  require_json journal-reread GET "$JOURNALS_PATH/{id}" "$REQ_BODY" "상세 응답"
  rev="$(jq -r '.revision // empty' "$REQ_BODY")"
  assert_that journal-reread GET "$JOURNALS_PATH/{id}" "$([[ "$rev" =~ ^[0-9]+$ ]] && echo 0 || echo 1)" \
    "상세 응답 최상위 revision 이 정수"
  get_journal journal-reread-check "$auth" "$jid" "$rev" "$title"

  # 타 계정 차단
  fn_signup b
  fn_login b
  b_auth="$(auth_file "$FN_ACCESS")"

  req GET "$JOURNALS_PATH/$jid" "cross-get" -H "@$b_auth"
  expect cross-get GET "$JOURNALS_PATH/{id}" "404" "타 계정 journal 상세 404"

  body="$(body_file --argjson r "$rev" '{expectedRevision:$r}')"
  req POST "$JOURNALS_PATH/$jid/delete" "cross-delete" -H "@$b_auth" \
    -H 'Content-Type: application/json' --data-binary "@$body"
  expect cross-delete POST "$JOURNALS_PATH/{id}/delete" "403 404" "타 계정 journal 삭제 403/404"

  # B 시도 뒤 A 가 같은 id·제목·revision 으로 다시 읽는지 확인
  get_journal journal-after-cross "$auth" "$jid" "$rev" "$title"
}

main() {
  parse_args "$@"
  if (( DRY_RUN )); then
    print_plan
    exit 0
  fi
  require_tools
  start_run "$TARGET" "finance-$PHASE"
  wait_ready "$READY_PATH"
  finance_product_ready

  case "$PHASE" in
    ratelimit) phase_ratelimit ;;
    regression) phase_regression ;;
    all)
      phase_ratelimit
      phase_regression
      ;;
  esac
  print_summary
  echo "PASS: finance $PHASE (RUN_ID $RUN_ID)"
}

main "$@"
