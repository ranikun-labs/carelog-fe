#!/usr/bin/env bash
# RPL-202 DEV 실환경 E2E 공용 헬퍼. 직접 실행하지 않는다. carelog.sh / finance.sh 가 source 한다.
#
# 판정 규칙 (전역):
#   PASS 는 긍정 증거가 있을 때만 기록한다.
#   예상 밖 상태, JSON 파싱 실패, 전송 실패(000), 5xx 는 PASS 가 될 수 없다.
#   측정 중 000/502/503/504 는 INVALID(측정 무효)로 기록하고 그 점검을 중단한다(집계하지 않음).
#   그 밖의 예상 밖 상태는 FAIL.
# 종료 코드: 0 전부 PASS, 1 FAIL, 2 사용법·도구 오류, 3 INVALID(측정 무효)
#
# 보안: 토큰·비밀번호는 stdout/TSV 에 쓰지 않는다. 응답 본문(토큰 포함 가능)은 0700 임시 디렉터리에만
#       두고 EXIT/INT/TERM/HUP 에서 덮어쓴 뒤 삭제한다. 인증 헤더는 파일(-H @file)로 넘긴다.

RESULT_DIR="${RPL202_RESULT_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/rpl202-e2e}"
CURL_MAX_TIME=30
READY_MAX_ATTEMPTS=24        # 24 x 15 s = 6 min 상한
READY_INTERVAL_SECONDS=15
WINDOW_SECONDS=61            # 60 s 고정 창이 확실히 풀리도록 한 번 기다린다
PACE_SECONDS=0.7             # Gateway 한도 재충전 속도 이상으로 간격을 둬 Gateway 429 가 먼저 나지 않게 한다

RUN_ID=""
PREFIX=""
ORIGIN=""
TSV_FILE=""
REQ_CODE=""
REQ_BODY=""
REQ_HEADERS=""

WORK_DIR="$(mktemp -d)"
chmod 700 "$WORK_DIR"

cleanup() {
  local f
  if [[ -n "${WORK_DIR:-}" && -d "$WORK_DIR" ]]; then
    while IFS= read -r -d '' f; do
      shred -u -- "$f" 2>/dev/null || rm -f -- "$f"
    done < <(find "$WORK_DIR" -type f -print0)
    rm -rf -- "${WORK_DIR:?}"
  fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM
trap 'cleanup; exit 129' HUP

fail_exit() {
  echo "FAIL: $*" >&2
  exit 1
}

invalid_exit() {
  echo "INVALID(측정 무효): $*" >&2
  exit 3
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

# start_run ORIGIN_URL RESULT_NAME : RUN_ID 를 만들고 TSV 를 연다.
start_run() {
  ORIGIN="$1"
  RUN_ID="$(date -u +%Y%m%dt%H%M%Sz)-$(openssl rand -hex 3)"   # 소문자(이메일 기준)
  PREFIX="e2e-rpl202-$RUN_ID"
  mkdir -p "$RESULT_DIR"
  TSV_FILE="$RESULT_DIR/rpl202-$2-$RUN_ID.tsv"
  printf 'step\tmethod\tpath\thttp_code\tsummary\ttimestamp_utc\n' >"$TSV_FILE"
  echo "RUN_ID: $RUN_ID"
  echo "접두어(DEV에 남는 합성 데이터): $PREFIX"
  echo "결과 TSV: $TSV_FILE"
}

record() {
  # record STEP METHOD PATH CODE SUMMARY
  local summary="${5//$'\t'/ }"
  summary="${summary//$'\n'/ }"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$summary" \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$TSV_FILE"
}

# req METHOD PATH NAME [curl 인자...]  -> REQ_CODE, REQ_BODY, REQ_HEADERS
# 모든 요청에 공개 Origin 을 보낸다(Worker 는 쓰기 요청에 정확한 Origin 을 요구한다).
req() {
  local method="$1" path="$2" name="$3"
  shift 3
  REQ_BODY="$WORK_DIR/$name.body"
  REQ_HEADERS="$WORK_DIR/$name.headers"
  REQ_CODE="$(curl -sS -X "$method" -H "Origin: $ORIGIN" \
    -o "$REQ_BODY" -D "$REQ_HEADERS" -w '%{http_code}' \
    --max-time "$CURL_MAX_TIME" "$@" "$ORIGIN$path" 2>/dev/null)" || REQ_CODE="000"
  [[ -n "$REQ_CODE" ]] || REQ_CODE="000"
}

# expect STEP METHOD PATH "EXPECTED" SUMMARY  (EXPECTED 에 2xx 를 쓰면 모든 2xx 를 허용)
expect() {
  local step="$1" method="$2" path="$3" expected="$4" summary="$5"
  if [[ "$expected" == "2xx" && "$REQ_CODE" =~ ^2[0-9][0-9]$ ]]; then
    record "$step" "$method" "$path" "$REQ_CODE" "PASS: $summary"
    return 0
  fi
  case " $expected " in
    *" $REQ_CODE "*)
      record "$step" "$method" "$path" "$REQ_CODE" "PASS: $summary"
      return 0
      ;;
  esac
  case "$REQ_CODE" in
    000 | 502 | 503 | 504)
      record "$step" "$method" "$path" "$REQ_CODE" "INVALID: $summary (측정 중 $REQ_CODE)"
      invalid_exit "$step ($method $path) HTTP $REQ_CODE"
      ;;
  esac
  record "$step" "$method" "$path" "$REQ_CODE" "FAIL: $summary (기대 $expected)"
  fail_exit "$step ($method $path) HTTP $REQ_CODE, 기대 $expected"
}

# require_json STEP METHOD PATH FILE SUMMARY : 파싱 실패는 INVALID
require_json() {
  if ! jq -e . "$4" >/dev/null 2>&1; then
    record "$1" "$2" "$3" "$REQ_CODE" "INVALID: $5 (JSON 파싱 실패)"
    invalid_exit "$1 응답 JSON 파싱 실패"
  fi
}

# assert_that STEP METHOD PATH CONDITION(0 참, 그 외 거짓) SUMMARY : 긍정 증거 단언
assert_that() {
  if [[ "$4" == "0" ]]; then
    record "$1" "$2" "$3" "$REQ_CODE" "PASS: $5"
  else
    record "$1" "$2" "$3" "$REQ_CODE" "FAIL: $5"
    fail_exit "$1: $5"
  fi
}

# 인증 헤더 파일(0600, 0700 디렉터리 안). 경로를 stdout 으로 낸다.
auth_file() {
  local file="$WORK_DIR/auth-$RANDOM$RANDOM.hdr"
  (umask 077 && printf 'Authorization: Bearer %s\n' "$1" >"$file")
  printf '%s' "$file"
}

# 요청 본문 파일을 만든다. 인자: jq 인자들(마지막에 필터). 경로를 stdout 으로 낸다.
body_file() {
  local file="$WORK_DIR/body-$RANDOM$RANDOM.json"
  (umask 077 && jq -n "$@" >"$file")
  printf '%s' "$file"
}

new_key() { printf 'rpl202-%s' "$(openssl rand -hex 12)"; }
new_suffix() { openssl rand -hex 4; }
# 15자: Carelog 8~20 code point, Finance 10~72 byte + 영문·숫자 포함을 모두 만족한다.
new_password() { printf 'Rpl202!%s' "$(openssl rand -hex 4)"; }
# Carelog 가입 Idempotency-Key: 소문자 UUID v4 만 허용된다(Core 계약).
new_uuid4() {
  local h v
  h="$(openssl rand -hex 16)"
  v=(8 9 a b)
  printf '%s-%s-4%s-%s%s-%s' "${h:0:8}" "${h:8:4}" "${h:13:3}" "${v[RANDOM % 4]}" "${h:17:3}" "${h:20:12}"
}
# DEV 데이터 기록용 시각. Finance 서버 계약: 오프셋 없는 현지 시각 + IANA 시간대.
finance_local_now() { TZ=Asia/Seoul date +%Y-%m-%dT%H:%M:%S; }
utc_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# 원점 준비 확인: 보호 API 를 인증 없이 GET 하면 401 이 정상 준비 상태다.
# 000/502/503/504 는 콜드 스타트로 보고 기다린다. 최대 READY_MAX_ATTEMPTS 회.
wait_ready() {
  local path="$1" n=0
  while (( n < READY_MAX_ATTEMPTS )); do
    n=$((n + 1))
    req GET "$path" "warmup-$n"
    case "$REQ_CODE" in
      401)
        record warmup GET "$path" 401 "PASS: 원점 API 준비 확인 (보호 경로 401, 시도 $n)"
        return 0
        ;;
      000 | 502 | 503 | 504)
        record "warmup-$n" GET "$path" "$REQ_CODE" "WARM-UP: 준비 전 응답, 재시도"
        sleep "$READY_INTERVAL_SECONDS"
        ;;
      *)
        record warmup GET "$path" "$REQ_CODE" "FAIL: 준비 확인 중 기대 밖 응답 (기대 401)"
        fail_exit "준비 확인 기대 밖 응답 HTTP $REQ_CODE"
        ;;
    esac
  done
  record warmup GET "$path" "$REQ_CODE" "INVALID: ${READY_MAX_ATTEMPTS}회 안에 준비되지 않음 (마지막 $REQ_CODE), 잠시 후 재실행"
  invalid_exit "원점 준비 시간 초과"
}

# 2단계 준비 확인: 제품 경로 요청을 503/502/504/000 동안 예산 안에서 재시도한다.
# 503 은 wake 신호이므로 기다리면 제품이 올라온다. 예산을 넘기면 INVALID(측정 무효).
# 인자: STEP METHOD PATH "OK_STATUSES" [curl 인자...]   (성공하면 REQ_BODY 는 그 응답)
product_probe() {
  local step="$1" method="$2" path="$3" ok="$4" n=0
  shift 4
  while (( n < READY_MAX_ATTEMPTS )); do
    n=$((n + 1))
    req "$method" "$path" "$step-$n" "$@"
    case "$REQ_CODE" in
      000 | 502 | 503 | 504)
        record "$step-$n" "$method" "$path" "$REQ_CODE" "WARM-UP: 제품 준비 전 응답, 재시도"
        sleep "$READY_INTERVAL_SECONDS"
        ;;
      *)
        if [[ " $ok " == *" $REQ_CODE "* ]]; then
          record "$step" "$method" "$path" "$REQ_CODE" "PASS: 제품 경로 준비 확인 (시도 $n)"
          return 0
        fi
        record "$step" "$method" "$path" "$REQ_CODE" "FAIL: 제품 준비 확인 중 기대 밖 응답 (기대 $ok)"
        fail_exit "$step 기대 밖 응답 HTTP $REQ_CODE"
        ;;
    esac
  done
  record "$step" "$method" "$path" "$REQ_CODE" "INVALID: 제품 준비 예산 ${READY_MAX_ATTEMPTS}회 초과 (마지막 $REQ_CODE), 잠시 후 재실행"
  invalid_exit "$step 준비 예산 초과"
}

# 준비 확인 (상태 + 메시지 일치): RETRY 상태 동안 예산 안에서 재시도한다.
# 상태가 OK_CODE 이고 응답 JSON message 가 OK_MSG 와 같을 때만 준비 완료(PASS). OK_MSG 는 필수다.
#   빈 메시지로 상태 코드만 보는 모드는 없다. Gateway 직접 401 이 준비 완료로 통과하는 것을 막기 위함이다(RPL-504).
# PROBE_WAIT_UNMATCHED=1 이면 OK_CODE 이지만 메시지가 다른 응답(빈 본문·비JSON·다른 JSON 메시지)을
#   "제품 미준비(Gateway 직접 응답)"으로 보고 예산 안에서 재시도한다. 제품 경로 준비 확인에서만 켠다.
# 예산 초과는 INVALID(3). 그 밖의 응답은 FAIL(1).
# 인자: STEP METHOD PATH "RETRY_CODES" OK_CODE OK_MSG [curl 인자...]
# PROBE_BUDGET / PROBE_INTERVAL 은 호출 측에서 local 로 덮어쓸 수 있다 (Core 로그인/refresh 한도 보호).
probe_until() {
  local step="$1" method="$2" path="$3" retry="$4" ok_code="$5" ok_msg="$6" n=0
  local budget="${PROBE_BUDGET:-$READY_MAX_ATTEMPTS}" interval="${PROBE_INTERVAL:-$READY_INTERVAL_SECONDS}"
  [[ -n "$ok_msg" ]] || { echo "probe_until: OK_MSG 는 필수" >&2; exit 2; }
  shift 6
  while (( n < budget )); do
    n=$((n + 1))
    req "$method" "$path" "$step-$n" "$@"
    if [[ " $retry " == *" $REQ_CODE "* ]]; then
      record "$step-$n" "$method" "$path" "$REQ_CODE" "WARM-UP: 준비 전 응답, 재시도"
      sleep "$interval"
      continue
    fi
    if [[ "$REQ_CODE" == "$ok_code" ]] && jq -e --arg m "$ok_msg" '.message == $m' "$REQ_BODY" >/dev/null 2>&1; then
      record "$step" "$method" "$path" "$REQ_CODE" "PASS: 준비 확인 (시도 $n, 메시지 일치)"
      return 0
    fi
    if [[ "$REQ_CODE" == "$ok_code" && "${PROBE_WAIT_UNMATCHED:-0}" == 1 ]]; then
      record "$step-$n" "$method" "$path" "$REQ_CODE" "WARM-UP: $ok_code 이지만 제품 메시지 불일치 (Gateway 직접 응답으로 간주), 재시도"
      sleep "$interval"
      continue
    fi
    record "$step" "$method" "$path" "$REQ_CODE" "FAIL: 준비 확인 응답이 기대와 다름 (기대 $ok_code + 메시지)"
    fail_exit "$step 기대 밖 응답 HTTP $REQ_CODE"
  done
  record "$step" "$method" "$path" "$REQ_CODE" "INVALID: 준비 예산 ${budget}회 초과 (마지막 $REQ_CODE), 잠시 후 재실행"
  invalid_exit "$step 준비 예산 초과"
}

# 한도 점검: 새 창을 기다린 뒤 1..N 은 기대 상태(429 아님), N+1 은 429 여야 한다.
# 인자: STEP PATH BODY_FILE LIMIT "OK_STATUSES" [extra curl args...]
# LIMIT_IDEMPOTENCY=1 이면 요청마다 새 Idempotency-Key 를 보낸다 (키 재사용으로 한도 검증이 왜곡되지 않게).
limit_check() {
  local step="$1" path="$2" body="$3" limit="$4" ok="$5"
  shift 5
  local i
  record "$step-window" POST "$path" "-" "INFO: 새 한도 창 대기 ${WINDOW_SECONDS}s (고정 창 60s)"
  sleep "$WINDOW_SECONDS"
  for i in $(seq 1 "$limit"); do
    if (( i > 1 )); then sleep "$PACE_SECONDS"; fi
    local -a idem=()
    if [[ "${LIMIT_IDEMPOTENCY:-0}" == 1 ]]; then idem=(-H "Idempotency-Key: $(new_uuid4)"); fi
    req POST "$path" "$step-$i" -H 'Content-Type: application/json' --data-binary "@$body" ${idem[@]+"${idem[@]}"} "$@"
    expect "$step-$i" POST "$path" "$ok" "한도 내 요청 $i/$limit 은 기대 상태 (429 아님)"
  done
  sleep "$PACE_SECONDS"
  local over=$((limit + 1))
  local -a idem_over=()
  if [[ "${LIMIT_IDEMPOTENCY:-0}" == 1 ]]; then idem_over=(-H "Idempotency-Key: $(new_uuid4)"); fi
  req POST "$path" "$step-$over" -H 'Content-Type: application/json' --data-binary "@$body" ${idem_over[@]+"${idem_over[@]}"} "$@"
  expect "$step-$over" POST "$path" "429" "한도 초과 요청 $over/$limit 은 429"
}

print_summary() {
  echo "RUN_ID: $RUN_ID"
  echo "단언 결과 (PASS / 단언 전체):"
  awk -F'\t' 'NR > 1 && $5 ~ /^(PASS|FAIL|INVALID)/ { total++; if ($5 ~ /^PASS/) pass++ }
    END { printf "  %d / %d\n", pass + 0, total + 0 }' "$TSV_FILE"
  echo "결과 TSV: $TSV_FILE"
}
