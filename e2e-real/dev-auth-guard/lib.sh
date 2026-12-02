#!/usr/bin/env bash
# RPL-202 실환경 E2E 공용 헬퍼. 직접 실행하지 않고 carelog.sh / finance.sh 가 source 한다.
#
# 계약
# - 합성 계정(@example.test)만 만든다. 비밀번호·토큰·응답 본문은 출력하지 않는다.
# - 결과는 TSV 로 남긴다: step / method / path / http_code / summary / timestamp_utc
# - 단언이 하나라도 깨지면 즉시 non-zero 로 종료한다.

RPL202_RESULT_DIR="${RPL202_RESULT_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/rpl202-e2e}"
CURL_MAX_TIME="${CURL_MAX_TIME:-30}"
READY_ATTEMPTS="${READY_ATTEMPTS:-12}"
READY_INTERVAL_SECONDS="${READY_INTERVAL_SECONDS:-15}"
# 429 뒤 고정 창(60 s)이 풀리기를 기다리는 시간. 기본은 서버가 준 Retry-After 값이다.
WINDOW_WAIT_OVERRIDE="${RPL202_WINDOW_WAIT_SECONDS:-}"

WORK_DIR="$(mktemp -d)"
TSV_FILE=""
REQ_CODE=""
REQ_BODY=""
REQ_HEADERS=""

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

fail_exit() {
  echo "FAIL: $*" >&2
  exit 1
}

require_tools() {
  local tool
  for tool in curl jq openssl; do
    command -v "$tool" >/dev/null 2>&1 || {
      echo "필수 도구 없음: $tool" >&2
      exit 2
    }
  done
}

init_tsv() {
  mkdir -p "$RPL202_RESULT_DIR"
  TSV_FILE="$RPL202_RESULT_DIR/rpl202-$1-$(date -u +%Y%m%dT%H%M%SZ).tsv"
  printf 'step\tmethod\tpath\thttp_code\tsummary\ttimestamp_utc\n' >"$TSV_FILE"
  echo "결과 TSV: $TSV_FILE"
}

record() {
  # record STEP METHOD PATH CODE SUMMARY
  local summary="${5//$'\t'/ }"
  summary="${summary//$'\n'/ }"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$summary" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$TSV_FILE"
}

# assert_code STEP METHOD PATH CODE "EXPECTED..." SUMMARY
assert_code() {
  local step="$1" method="$2" path="$3" code="$4" expected="$5" summary="$6"
  if [[ " $expected " == *" $code "* ]]; then
    record "$step" "$method" "$path" "$code" "PASS: $summary"
  else
    record "$step" "$method" "$path" "$code" "FAIL: $summary (기대 $expected)"
    fail_exit "$step ($method $path) HTTP $code, 기대 $expected"
  fi
}

# assert_2xx STEP METHOD PATH CODE SUMMARY
assert_2xx() {
  local step="$1" method="$2" path="$3" code="$4" summary="$5"
  if [[ "$code" =~ ^2[0-9][0-9]$ ]]; then
    record "$step" "$method" "$path" "$code" "PASS: $summary"
  else
    record "$step" "$method" "$path" "$code" "FAIL: $summary (2xx 기대)"
    fail_exit "$step ($method $path) HTTP $code, 2xx 기대"
  fi
}

# assert_true STEP METHOD PATH CODE CONDITION_RESULT(0|1) SUMMARY
assert_true() {
  local step="$1" method="$2" path="$3" code="$4" ok="$5" summary="$6"
  if [[ "$ok" == "0" ]]; then
    record "$step" "$method" "$path" "$code" "PASS: $summary"
  else
    record "$step" "$method" "$path" "$code" "FAIL: $summary"
    fail_exit "$step: $summary"
  fi
}

# req METHOD PATH NAME [curl args...]
# 결과: REQ_CODE, REQ_BODY(파일), REQ_HEADERS(파일). 호출한 쪽이 base URL 을 정한다.
req() {
  local method="$1" path="$2" name="$3"
  shift 3
  REQ_BODY="$WORK_DIR/$name.body"
  REQ_HEADERS="$WORK_DIR/$name.headers"
  REQ_CODE="$(curl -sS -X "$method" -o "$REQ_BODY" -D "$REQ_HEADERS" \
    -w '%{http_code}' --max-time "$CURL_MAX_TIME" "$@" "$ORIGIN$path" 2>/dev/null)" \
    || REQ_CODE="000"
  [[ -n "$REQ_CODE" ]] || REQ_CODE="000"
}

# 응답 헤더 값(소문자 이름). 없으면 빈 문자열.
header_value() {
  tr -d '\r' <"$REQ_HEADERS" | awk -F': ' -v h="$1" 'tolower($1) == h { v = $2 } END { print v }'
}

# Bearer 헤더를 파일로 만든다(argv 에 토큰이 노출되지 않게). 경로를 stdout 으로 낸다.
auth_header_file() {
  local file="$WORK_DIR/auth-$RANDOM.hdr"
  (umask 077 && printf 'Authorization: Bearer %s\n' "$1" >"$file")
  printf '%s' "$file"
}

# JSON 본문을 파일로 만든다. stdout 으로 경로를 낸다.
json_file() {
  local file="$WORK_DIR/body-$RANDOM.json"
  (umask 077 && cat >"$file")
  printf '%s' "$file"
}

new_key() { printf 'rpl202-%s' "$(openssl rand -hex 12)"; }
new_suffix() { openssl rand -hex 4; }
# 정책 문구와 무관하게 대/소문자·숫자·기호를 모두 포함. 출력하지 않는다.
new_password() { printf 'Rpl202!%s' "$(openssl rand -hex 12)"; }
iso_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# 고정 창 해제 대기. 인자는 429 의 Retry-After 값이며, 없거나 숫자가 아니면 60 s.
wait_window() {
  local seconds="${1:-}"
  [[ "$seconds" =~ ^[0-9]+$ ]] || seconds=60
  if [[ -n "$WINDOW_WAIT_OVERRIDE" ]]; then seconds="$WINDOW_WAIT_OVERRIDE"; fi
  sleep "$seconds"
}

# 원점이 살아 있는지 GET 으로 확인한다. GET 만 재시도하며(POST 는 결과 불확실이 생길 수 있어 재시도 금지),
# 콜드 스타트 중의 503/504 는 기다렸다 다시 본다.
wait_ready() {
  local i code
  for i in $(seq 1 "$READY_ATTEMPTS"); do
    req GET / "warmup-$i"
    code="$REQ_CODE"
    if [[ "$code" =~ ^[234][0-9][0-9]$ ]]; then
      assert_true warmup GET / "$code" 0 "원점 응답 확인(시도 $i)"
      return 0
    fi
    record "warmup-$i" GET / "$code" "WARM-UP: 아직 준비 안 됨, 재시도 대기"
    sleep "$READY_INTERVAL_SECONDS"
  done
  fail_exit "원점이 ${READY_ATTEMPTS}회 안에 준비되지 않음 (마지막 HTTP $code)"
}

# 목록/상세 응답에서 키가 있는 객체를 찾는다(응답 envelope 차이를 흡수). 존재하면 0.
json_contains_key_value() {
  # json_contains_key_value FILE KEY VALUE
  jq -e --arg k "$2" --arg v "$3" \
    '[.. | objects | select(.[$k]? == $v)] | length > 0' "$1" >/dev/null 2>&1
}

# envelope({status,message,data}) 와 평문 응답을 모두 받아 필드를 꺼낸다.
json_field() {
  # json_field FILE JQ_PATH   (예: accessToken)
  jq -r --arg f "$2" '(.data // .) | .[$f] // empty' "$1" 2>/dev/null || true
}

print_summary() {
  # 단언 행(PASS/FAIL)만 센다. 관찰·warm-up 행은 제외한다.
  echo "단언 결과 (PASS / 단언 전체):"
  awk -F'\t' 'NR > 1 && $5 ~ /^(PASS|FAIL)/ { total++; if ($5 ~ /^PASS/) pass++ }
    END { printf "  %d / %d\n", pass + 0, total + 0 }' "$TSV_FILE"
}
