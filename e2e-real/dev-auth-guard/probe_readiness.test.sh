#!/usr/bin/env bash
# RPL-504 준비 판정 fixture 테스트. 네트워크를 쓰지 않는다.
# 가짜 curl(PATH 앞에 둠)이 응답 목록(CODE|BODY)을 순서대로 돌려주고, 실제 lib.sh 의 probe_until 을 돌린다.
# carelog.sh 의 실제 준비 경로·문구 값을 읽어 쓰므로, 스크립트가 바뀌면 이 테스트가 같이 깨진다.
# 실행: bash e2e-real/dev-auth-guard/probe_readiness.test.sh   (종료 0 = 전부 통과)
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CARELOG_SH="$HERE/carelog.sh"
TMP="$(mktemp -d)"
cleanup() { rm -rf -- "$TMP"; }
trap cleanup EXIT

# 테스트가 기대하는 carelog-be 문구 (carelog-be JwtAuthenticationEntryPoint 문구와 대조한 값).
CARELOG_MSG="인증이 필요합니다. 로그인 후 다시 시도해주세요."
PASS_COUNT=0
FAIL_COUNT=0

check() {
  # check NAME RESULT(1 통과 / 0 실패)
  if [[ "$2" == 1 ]]; then
    PASS_COUNT=$((PASS_COUNT + 1))
    echo "ok   - $1"
  else
    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "FAIL - $1"
  fi
}

# 1) carelog.sh 의 실제 값을 읽는다. 대입문만 가져와 평가한다(스크립트 main 은 실행하지 않는다).
eval "$(grep -E '^(APP_READY_PATH|CARELOG_BE_AUTH_MSG|APP_READY_MSG)=' "$CARELOG_SH")"
CL_READY_PATH="${APP_READY_PATH:-}"
CL_READY_MSG="${APP_READY_MSG:-}"

if [[ "$CL_READY_PATH" == "/api/v1/v3/api-docs" ]]; then check "carelog.sh 준비 경로 = /api/v1/v3/api-docs" 1; else check "carelog.sh 준비 경로 = /api/v1/v3/api-docs (실제: $CL_READY_PATH)" 0; fi
if [[ "$CL_READY_MSG" == "$CARELOG_MSG" ]]; then check "carelog.sh 준비 문구 = 테스트 기대 문구" 1; else check "carelog.sh 준비 문구 = 테스트 기대 문구" 0; fi
if grep -q 'probe_until warmup-carelog-app GET "\$APP_READY_PATH" "000 502 503 504" 401 "\$APP_READY_MSG"' "$CARELOG_SH"; then
  check "carelog.sh main 이 준비 경로·문구로 probe_until 호출" 1
else
  check "carelog.sh main 이 준비 경로·문구로 probe_until 호출" 0
fi
if grep -q 'rpl202-probe' "$CARELOG_SH"; then check "carelog.sh 에 managers probe 경로 없음(준비 판정 제외)" 0; else check "carelog.sh 에 managers probe 경로 없음(준비 판정 제외)" 1; fi

# 가짜 curl: -o 로 받은 파일에 본문을 쓰고, 상태 코드를 stdout 으로 낸다. 호출 횟수는 FAKE_STATE 에 남긴다.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/curl" <<'FAKE'
#!/usr/bin/env bash
out=""
url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -D | -X | -H | -w | --max-time | --data-binary) shift 2 ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s\n' "$url" >>"$FAKE_URLS"
n=$(cat "$FAKE_STATE" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" >"$FAKE_STATE"
total=$(wc -l <"$FAKE_SEQ")
idx=$(( n > total ? total : n ))
line=$(sed -n "${idx}p" "$FAKE_SEQ")
code="${line%%|*}"
body="${line#*|}"
printf '%s' "$body" >"$out"
printf '%s' "$code"
FAKE
chmod +x "$TMP/bin/curl"

# run_case NAME WAIT_UNMATCHED WANT_EXIT WANT_PASSES WANT_CALLS -- CODE|BODY ...
# 호출은 carelog.sh 의 실제 준비 경로(CL_READY_PATH)와 문구(CL_READY_MSG)로 한다.
run_case() {
  local name="$1" wait="$2" want_exit="$3" want_pass="$4" want_calls="$5"
  shift 6
  local seq="$TMP/seq-$name" state="$TMP/state-$name" res="$TMP/res-$name" urls="$TMP/urls-$name"
  : >"$seq"
  local s
  for s in "$@"; do printf '%s\n' "$s" >>"$seq"; done
  rm -f "$state" "$urls"
  local code
  PATH="$TMP/bin:$PATH" FAKE_SEQ="$seq" FAKE_STATE="$state" FAKE_URLS="$urls" PROBE_INTERVAL=0 \
    RPL202_RESULT_DIR="$TMP/results" PROBE_WAIT_UNMATCHED="$wait" \
    bash -c 'source "$1"; start_run https://example.test readiness >/dev/null
             probe_until warmup-carelog-app GET "$3" "000 502 503 504" 401 "$2"' \
    _ "$HERE/lib.sh" "$CARELOG_MSG" "$CL_READY_PATH" >"$res" 2>&1
  code=$?
  local tsv passes calls bad_urls
  tsv=$(ls "$TMP"/results/rpl202-readiness-*.tsv 2>/dev/null | head -1)
  passes=$(grep -c $'\tPASS: 준비 확인' "${tsv:-/dev/null}" || true)
  calls=$(cat "$state" 2>/dev/null || echo 0)
  bad_urls=$(grep -vc "^https://example.test$CL_READY_PATH\$" "$urls" 2>/dev/null || true)
  rm -f "$TMP"/results/rpl202-readiness-*.tsv
  if [[ "$code" == "$want_exit" ]]; then check "$name: 종료 코드 $code = $want_exit" 1; else check "$name: 종료 코드 $code = $want_exit" 0; fi
  if [[ "$passes" == "$want_pass" ]]; then check "$name: PASS 기록 $passes = $want_pass" 1; else check "$name: PASS 기록 $passes = $want_pass" 0; fi
  if [[ "$calls" == "$want_calls" ]]; then check "$name: 호출 $calls = $want_calls" 1; else check "$name: 호출 $calls = $want_calls" 0; fi
  if [[ "${bad_urls:-0}" == 0 ]]; then check "$name: 모든 호출이 carelog.sh 준비 경로" 1; else check "$name: 모든 호출이 carelog.sh 준비 경로 (어긋난 호출 $bad_urls)" 0; fi
}

# 2) 기동 중 Gateway 401(빈 본문)은 준비 완료가 아니다. 예산 안에서 기다리다 carelog-be 401 이 오면 PASS.
run_case gateway-empty-then-carelog 1 0 1 4 -- \
  "401|" "401|" "401|" "401|{\"message\":\"$CARELOG_MSG\"}"

# 3) Gateway 401 만 계속 오면 PASS 가 아니라 예산 초과 INVALID(3)다.
gw_empty=(); for _ in $(seq 24); do gw_empty+=("401|"); done
run_case gateway-empty-forever 1 3 0 24 -- "${gw_empty[@]}"

# 4) Gateway 가 JSON "Unauthorized." 로 바꿔 내는 401 도 carelog-be 문구가 아니므로 기다린다(INVALID).
gw_json=(); for _ in $(seq 24); do gw_json+=('401|{"status":401,"message":"Unauthorized."}'); done
run_case gateway-json-other-forever 1 3 0 24 -- "${gw_json[@]}"

# 5) carelog-be 401 문구가 바로 오면 1회에 PASS.
run_case carelog-immediate 1 0 1 1 -- "401|{\"message\":\"$CARELOG_MSG\"}"

# 6) 503(업스트림 준비 전)은 재시도한 뒤 carelog-be 문구에서 PASS.
run_case warmup-503-then-carelog 1 0 1 2 -- "503|" "401|{\"message\":\"$CARELOG_MSG\"}"

# 7) 401 이 아닌 기대 밖 상태(500)는 재시도하지 않고 FAIL(1).
run_case unexpected-500-fails 1 1 0 1 -- '500|{"message":"boom"}'

# 8) 옵션을 끄면(Finance Core 등 기존 호출) 빈 본문 401 은 기존처럼 바로 FAIL(1). 의미 변경 없음을 고정한다.
run_case flag-off-empty-401-fails 0 1 0 1 -- "401|"

# 9) OK_MSG 를 비우면 사용법 오류(2). 상태 코드만 보는 통과 경로는 없다.
guard_exit=$(PATH="$TMP/bin:$PATH" FAKE_SEQ="$TMP/seq-guard" FAKE_STATE="$TMP/state-guard" FAKE_URLS="$TMP/urls-guard" \
  RPL202_RESULT_DIR="$TMP/results" bash -c 'source "$1"; start_run https://example.test probe >/dev/null
    probe_until warmup-carelog-app GET /p "000" 401 ""' _ "$HERE/lib.sh" >/dev/null 2>&1; echo $?)
if [[ "$guard_exit" == 2 ]]; then check "빈 OK_MSG 는 사용법 오류 2" 1; else check "빈 OK_MSG 는 사용법 오류 2 (실제: $guard_exit)" 0; fi

# 10) 스크립트 문법과 dry-run 계획이 깨지지 않았는지 확인한다(네트워크 없음).
for f in lib.sh carelog.sh finance.sh; do
  if bash -n "$HERE/$f"; then check "bash -n $f" 1; else check "bash -n $f" 0; fi
done
plan=$(bash "$CARELOG_SH" --dry-run 2>&1); plan_code=$?
if [[ "$plan_code" == 0 ]]; then check "carelog --dry-run 종료 0" 1; else check "carelog --dry-run 종료 0" 0; fi
if grep -q "$CL_READY_PATH" <<<"$plan"; then check "carelog --dry-run 계획이 준비 경로를 표시" 1; else check "carelog --dry-run 계획이 준비 경로를 표시" 0; fi

echo "결과: PASS $PASS_COUNT / FAIL $FAIL_COUNT"
[[ $FAIL_COUNT == 0 ]]
