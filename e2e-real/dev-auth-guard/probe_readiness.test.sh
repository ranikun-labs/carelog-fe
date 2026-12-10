#!/usr/bin/env bash
# RPL-504 준비 판정 fixture 테스트. 네트워크를 쓰지 않는다.
# 가짜 curl(PATH 앞에 둠)이 응답 목록(CODE|BODY)을 순서대로 돌려주고, 실제 lib.sh 의 probe_until 을 돌린다.
# 실행: bash e2e-real/dev-auth-guard/probe_readiness.test.sh   (종료 0 = 전부 통과)
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
cleanup() { rm -rf -- "$TMP"; }
trap cleanup EXIT

CARELOG_MSG="인증이 필요합니다. 로그인 후 다시 시도해주세요."
PASS_COUNT=0
FAIL_COUNT=0

# 가짜 curl: -o 로 받은 파일에 본문을 쓰고, 상태 코드를 stdout 으로 낸다. 호출 횟수는 FAKE_STATE 에 남긴다.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/curl" <<'FAKE'
#!/usr/bin/env bash
out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -D | -X | -H | -w | --max-time | --data-binary) shift 2 ;;
    *) shift ;;
  esac
done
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

check() {
  # check NAME 기대: 기대 값은 "이름=값" 형태 문자열로 넘긴다. 실패하면 FAIL 목록에 쌓는다.
  local name="$1" ok="$2"
  if [[ "$ok" == 1 ]]; then
    PASS_COUNT=$((PASS_COUNT + 1))
    echo "ok   - $name"
  else
    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "FAIL - $name"
  fi
}

# run_case NAME WAIT_UNMATCHED WANT_EXIT WANT_PASSES WANT_CALLS -- CODE|BODY ...
run_case() {
  local name="$1" wait="$2" want_exit="$3" want_pass="$4" want_calls="$5"
  shift 6
  local seq="$TMP/seq-$name" state="$TMP/state-$name" res="$TMP/res-$name"
  : >"$seq"
  local s
  for s in "$@"; do printf '%s\n' "$s" >>"$seq"; done
  rm -f "$state"
  local code
  PATH="$TMP/bin:$PATH" FAKE_SEQ="$seq" FAKE_STATE="$state" PROBE_INTERVAL=0 \
    RPL202_RESULT_DIR="$TMP/results" PROBE_WAIT_UNMATCHED="$wait" \
    bash -c 'source "$1"; start_run https://example.test probe >/dev/null
             probe_until warmup-product GET /api/v1/users/managers/rpl202-probe "000 502 503 504" 401 "$2"' \
    _ "$HERE/lib.sh" "$CARELOG_MSG" >"$res" 2>&1
  code=$?
  local tsv passes calls
  tsv=$(ls "$TMP"/results/rpl202-probe-*.tsv 2>/dev/null | head -1)
  passes=$(grep -c $'\tPASS: 준비 확인' "${tsv:-/dev/null}" || true)
  calls=$(cat "$state" 2>/dev/null || echo 0)
  rm -f "$TMP"/results/rpl202-probe-*.tsv
  check "$name: 종료 코드 $code = $want_exit" "$([[ $code == "$want_exit" ]] && echo 1 || echo 0)"
  check "$name: PASS 기록 $passes = $want_pass" "$([[ $passes == "$want_pass" ]] && echo 1 || echo 0)"
  check "$name: 호출 $calls = $want_calls" "$([[ $calls == "$want_calls" ]] && echo 1 || echo 0)"
}

# 1) 기동 중 Gateway 401(빈 본문)은 준비 완료가 아니다. 예산 안에서 기다리다 carelog-be 401 이 오면 PASS.
run_case gateway-empty-then-carelog 1 0 1 4 -- \
  "401|" "401|" "401|" "401|{\"message\":\"$CARELOG_MSG\"}"

# 2) Gateway 401 만 계속 오면 PASS 가 아니라 예산 초과 INVALID(3)다.
gw_empty=(); for _ in $(seq 24); do gw_empty+=("401|"); done
run_case gateway-empty-forever 1 3 0 24 -- "${gw_empty[@]}"

# 3) Gateway 가 JSON "Unauthorized." 로 바꿔 내는 401 도 carelog-be 문구가 아니므로 기다린다(INVALID).
gw_json=(); for _ in $(seq 24); do gw_json+=('401|{"status":401,"message":"Unauthorized."}'); done
run_case gateway-json-other-forever 1 3 0 24 -- "${gw_json[@]}"

# 4) carelog-be 401 문구가 바로 오면 1회에 PASS.
run_case carelog-immediate 1 0 1 1 -- "401|{\"message\":\"$CARELOG_MSG\"}"

# 5) 503(업스트림 준비 전)은 재시도한 뒤 carelog-be 문구에서 PASS.
run_case warmup-503-then-carelog 1 0 1 2 -- "503|" "401|{\"message\":\"$CARELOG_MSG\"}"

# 6) 401 이 아닌 기대 밖 상태(500)는 재시도하지 않고 FAIL(1).
run_case unexpected-500-fails 1 1 0 1 -- '500|{"message":"boom"}'

# 7) 옵션을 끄면(Finance Core 등 기존 호출) 빈 본문 401 은 기존처럼 바로 FAIL(1). 의미 변경 없음을 고정한다.
run_case flag-off-empty-401-fails 0 1 0 1 -- "401|"

# 8) OK_MSG 를 비우면 사용법 오류(2). 상태 코드만 보는 통과 경로는 없다.
guard_exit=$(PATH="$TMP/bin:$PATH" FAKE_SEQ="$TMP/seq-guard" FAKE_STATE="$TMP/state-guard" \
  RPL202_RESULT_DIR="$TMP/results" bash -c 'source "$1"; start_run https://example.test probe >/dev/null
    probe_until warmup-product GET /p "000" 401 ""' _ "$HERE/lib.sh" >/dev/null 2>&1; echo $?)
check "빈 OK_MSG 는 사용법 오류 2 = $guard_exit" "$([[ $guard_exit == 2 ]] && echo 1 || echo 0)"

# 9) 스크립트 문법과 dry-run 계획이 깨지지 않았는지 확인한다(네트워크 없음).
for f in lib.sh carelog.sh finance.sh; do
  if bash -n "$HERE/$f"; then check "bash -n $f" 1; else check "bash -n $f" 0; fi
done
plan=$(bash "$HERE/carelog.sh" --dry-run 2>&1); plan_code=$?
check "carelog --dry-run 종료 0" "$([[ $plan_code == 0 ]] && echo 1 || echo 0)"
check "carelog --dry-run 계획에 carelog-be 문구 일치 기준 표시" \
  "$(grep -q 'carelog-be 문구와 일치' <<<"$plan" && echo 1 || echo 0)"

echo "결과: PASS $PASS_COUNT / FAIL $FAIL_COUNT"
[[ $FAIL_COUNT == 0 ]]
