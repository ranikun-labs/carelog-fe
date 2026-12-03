# ADR 0002: Serve the DEV frontend same-origin through a Worker

- Status: Accepted for Seoul DEV. Not yet deployed. No Worker or Gateway change was applied from this repository.
- Scope: `worker/` (edge code), root `wrangler.jsonc`, `e2e-same-origin/`, `src/integrations/carelog/*` (`VITE_CARELOG_API_BASE_URL=/`).

## VPC transport update

The public Gateway transport below is superseded: API requests now use only the `DEV_GATEWAY` Workers VPC Service binding. The root Wrangler file contains the official `vpc_services` binding and a non-deployable service ID placeholder; provisioning and the approved ID remain external. The configuration shape follows [Cloudflare VPC Services](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/). The VPC Service must be configured to reach the private Gateway, and `GATEWAY_ORIGIN` must be an HTTP origin for the private Gateway listener on port 8080; the VPC Service binding selects the actual private destination. HTTP between the tunnel and Gateway is plaintext. No public fetch fallback exists.

`PUBLIC_ORIGIN` is `https://carelog-fe-dev.ranikunlabs.workers.dev` and `GATEWAY_ORIGIN` is `http://127.0.0.1:8080`. Requests arriving at any other origin are rejected, including assets. API requests with an Origin header must match it, and API methods other than GET or HEAD require it. Registration forwards that exact Origin, while other paths do not forward it. Configure the Gateway registration allowlist accordingly. The VPC path, private Gateway and public origin require independent live verification before activation.

Note: `https://dev-carelog-fe-dev.ranikunlabs.workers.dev` is only the branch preview alias (branch `dev` of Worker `carelog-fe-dev`), not a separate Worker. `PUBLIC_ORIGIN` must be the production workers.dev URL `https://carelog-fe-dev.ranikunlabs.workers.dev`, which matches the Worker `name`.

Build with `VITE_CARELOG_API_BASE_URL=/ pnpm build`. Configure `DEV_GATEWAY_SERVICE_ID` as a protected Cloudflare Builds variable, then use `pnpm deploy:dev` as the deploy command. It requires a valid ID, generates a root-adjacent ignored config with restrictive permissions, invokes the pinned Wrangler using that config, redacts the ID in output, disables Wrangler disk logs, enables log sanitization and isolates any Wrangler logs in a private temporary directory, and removes both on completion. A cleanup failure fails the command. Deployment requires Cloudflare Builds (`WORKERS_CI=1`) with `WORKERS_CI_BRANCH=dev`; local `--check` does not deploy. `node scripts/deploy-dev-worker.mjs --check` validates generation without deploying. Never commit or print the ID; provision and protect the binding separately. Abrupt termination can leave the ignored temporary file or private Wrangler logs behind; remove them securely before sharing the workspace.

The Worker enables workers.dev and disables preview URLs. The historical public-Gateway description and checklist below record the earlier design and are not the deployment instructions for VPC transport.

## Context

- The browser must call the Gateway from the same origin as the page. Login, refresh and
  product APIs have no CORS configuration on the Gateway. Only the registration route
  (`carelog-registration-enabled`) has a CORS filter, and it accepts exact origins only.
- The Gateway's `CarelogRegistrationCorsConfiguration` (platform-services `f9adfd3`) rejects
  a non-allowlisted `Origin` with 403 on every request to that path, including the actual
  POST, not only the preflight. So the Origin the Worker sends must be in the allowlist.
- The root `wrangler.jsonc` is the single Worker definition for `carelog-fe-dev`.

## Decision

- A Worker serves the built SPA (`dist/`) and proxies every `/api` request to the shared Gateway.
  The FE is built with `VITE_CARELOG_API_BASE_URL=/`, so all calls are relative.
- `PUBLIC_ORIGIN` is the exact browser origin of the Worker. The Worker sends it as `Origin`
  only on `POST /api/v1/auth/carelog/registration`. That origin must be in the Gateway allowlist.
- `GATEWAY_ORIGIN` is an exact HTTP origin with no path (current transport: VPC). The committed value is `http://127.0.0.1:8080`, and the `DEV_GATEWAY` binding selects the private destination. The handler rejects any other scheme (`handleDevEdgeRequest` in `worker/src/dev-edge.ts`, `gateway.protocol !== 'http:'`).
- Raw path guard, for every path. It reads `request.url` as the runtime delivers it, before the URL
  parser runs on it. The request is rejected with JSON 400 if the path contains `%2f`, `%5c` or `%2e`
  (case-insensitive), `;`, `\`, `//`, a `..` segment, or a percent-encoded unreserved character (for
  example `%61uth`). The runtime `Request` already normalizes `..`, `%2e%2e` and `\` before the Worker
  sees them, so the guard catches what survives in that string. It does not prove those were absent
  from the client's original bytes. The forwarded path is derived from the same `request.url`, so the
  path checked is the path forwarded.
- Auth allowlist. The FE calls exactly four auth routes, all `POST`: `/api/v1/auth/login`,
  `/api/v1/auth/refresh`, `/api/v1/auth/logout`, `/api/v1/auth/carelog/registration`
  (verified against `src/integrations/carelog/authPort.ts`). Any other method or path under
  `/api/v1/auth` gets JSON 405 with `Allow: POST` and never reaches the Gateway.
- API namespace casing. `/API/...` and other casings of `/api` are API paths. They get JSON 404 from
  the edge, never the SPA fallback and never the Gateway.
- Forwarded request headers are an allowlist: `accept`, `accept-language`, `authorization`,
  `content-type`, `idempotency-key`. `cf-connecting-ip` becomes `x-forwarded-for`, which
  overwrites any client-supplied value. Cookies and hop-by-hop headers are dropped.
- Request body is capped at 64 KiB. A declared `Content-Length` over the cap, or a streamed body
  that goes over it, gets JSON 413 before anything is forwarded.
- Upstream timeout is `AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)`. The committed DEV value is 30000 ms (`wrangler.jsonc`) so a cold-wake first signup (about 10 to 15 s inside Core) is not cut with a 504. The code default when unset is 10000 ms. Accepted range
  1 to 60000. The signal is attached to the whole upstream fetch, including body streaming. A call that
  has not produced headers in time gets JSON 504. The signal also covers the body after headers arrive, so
  a body that stalls past the timeout is cut mid-stream. The FE then sees a network error (`CarelogNetworkError`),
  not a 504. This is the intended behaviour and must be measured live (checklist 12). The client's request body is
  read before the upstream call and outside this timeout; it is bounded by the 64 KiB cap, not by time.
  Invalid config fails closed with JSON 500.
- Forwarded response headers are `content-type`, `retry-after`, `www-authenticate`. `Set-Cookie`
  and `Location` are dropped. Every `/api` response is `Cache-Control: no-store`.
- Errors stay JSON. An upstream HTML page is replaced with `{status, message}` at the same status.
  A 3xx from upstream becomes 502. An unreachable upstream becomes 502. A 500 with no details is
  returned when the config is invalid. Nothing reaches the SPA fallback.
- `wrangler.jsonc` sets `run_worker_first: true`, so the lowercase API namespace never
  goes to static assets.
- Rate limiting on the Worker uses Cloudflare Rate Limiting bindings (`wrangler.jsonc` `ratelimits`).
  Only the four POST auth paths are counted, before any upstream call, and only after the Origin check.
  The key is the verified client address (`cf-connecting-ip`) plus the path. A limited request gets
  JSON 429 with `Retry-After: 60` and `no-store`. An in-isolate counter is not used: it is not a global limit.
  One binding per budget, because a binding has a single limit and period. Routing is in `authLimiterFor`:

  | Path | Binding | Limit | Namespace ID |
  | --- | --- | --- | --- |
  | `/api/v1/auth/carelog/registration` | `AUTH_SIGNUP_RATE_LIMITER` | 6 per 60 s | literal `1002` |
  | `/api/v1/auth/login` | `AUTH_LOGIN_RATE_LIMITER` | 10 per 60 s | literal `1003` |
  | `/api/v1/auth/refresh`, `/api/v1/auth/logout` | `AUTH_RATE_LIMITER` | 20 per 60 s | protected build variable `AUTH_RATE_LIMIT_NAMESPACE_ID` |

  Why the signup and login IDs are literals while `AUTH_RATE_LIMITER` keeps the build variable: the namespace
  ID is not a credential, so it is committed. The existing variable is not changed, so the cutover does not
  add build variables. The literals must not collide with another rate-limit namespace in the same Cloudflare
  account: a shared ID would share counters. Check this before the first deploy (checklist 9).
- Client identity. IPv4 is keyed by its dotted address. IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is keyed as that IPv4.
  Other IPv6 is keyed by its /64 prefix, since one subscriber can rotate addresses inside it. A missing or
  unparseable `cf-connecting-ip` answers JSON 503 with no upstream call.
- Fail closed. A missing binding answers JSON 500 on its own auth path only. A limiter error or an invalid
  client address answers JSON 503. None of these contacts the Gateway. Other `/api` paths, and the other auth
  paths, are unaffected by a missing binding.
- Scope and residual risk. Counting is per Cloudflare location and approximate, not a global count. It is
  per client identity and path, not per account, so a distributed attack across many addresses or a
  credential-stuffing run against one account is not limited here. Core-side account lockout was not verified
  in this change. The Gateway route `/api/v1/auth/**` has no limiter, so a direct hit on the Gateway host bypasses
  this binding until the ingress item (checklist 4) is verified.
- The Gateway host is also reachable without the Worker. The Gateway has no login or refresh limit:
  `/api/v1/auth/**` routes to Core with no `RequestRateLimiter` (platform-services
  `gateway-app/src/main/resources/application.yml`, `platform-identity-auth` route). Its limiter covers only
  carelog registration and Kakao OAuth, and it needs Redis, which the current DEV infra leaves off by default
  (see Verification). So the Gateway's ingress must be restricted to the Worker only (checklist 4).
  The edge binding does not protect a direct hit on the Gateway host.
- The current DEV entrypoint is `workers.dev` (`workers_dev: true`, `preview_urls: false` in `wrangler.jsonc`).
  When the entrypoint moves to a custom domain, `workers_dev` is set to false and checklist 8 applies.

## Exact values to configure

| Name                                                      | Where                               | Value                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`                                           | Worker var (`wrangler.jsonc` `vars`) | `https://carelog-fe-dev.ranikunlabs.workers.dev` (the current workers.dev entrypoint; no path, no trailing slash). |
| `GATEWAY_ORIGIN`                                          | Worker var (`wrangler.jsonc` `vars`) | `http://127.0.0.1:8080`. Plain HTTP is the only accepted scheme; the VPC binding routes it to the private Gateway. |
| `UPSTREAM_TIMEOUT_MS`                                     | Worker var (`[vars]`)               | `30000` (committed DEV value; code default when unset is `10000`). Whole number, 1 to 60000. Keep it below the Tunnel and Cloudflare idle timeouts.                                                                                                                                                                                                                                                                                                                |
| `PLATFORM_GATEWAY_CARELOG_REGISTRATION_ENABLED`           | Gateway env                         | `true`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `platform.gateway.carelog-registration-allowed-origins`   | Gateway config                      | exactly the `PUBLIC_ORIGIN` value. Env form assumed to be `PLATFORM_GATEWAY_CARELOG_REGISTRATION_ALLOWED_ORIGINS` (Spring relaxed binding). Verify before enabling.                                                                                                                                                                                                                                                           |
| `PLATFORM_GATEWAY_AUTH_URI`                               | Gateway env                         | Platform Core, already `http://<prefix>-core.<namespace>:8081` in `platform-infra` `environments/dev/platform/services.tf:51`                                                                                                                                                                                                                                                                                                 |
| `PLATFORM_GATEWAY_OAUTH_RATE_LIMIT_TRUSTED_PROXY_HOPS`    | Gateway env                         | Must match the real chain Worker to Tunnel to Gateway. Not verified here. See the deploy checklist.                                                                                                                                                                                                                                                                                                                           |
| `AUTH_SIGNUP_RATE_LIMITER` (`ratelimits`, namespace `1002`) | Worker binding                     | `simple`: `limit` 6, `period` 60. Literal namespace ID in `wrangler.jsonc`. A clinic behind one NAT IP shares the per-path budget, so tune it after DEV observation (checklist 9). |
| `AUTH_LOGIN_RATE_LIMITER` (`ratelimits`, namespace `1003`) | Worker binding                     | `simple`: `limit` 10, `period` 60. Literal namespace ID in `wrangler.jsonc`. Same NAT caveat (checklist 9). |
| `AUTH_RATE_LIMITER` (`ratelimits`, refresh and logout)    | Worker binding                      | `simple`: `limit` 20, `period` 60. Namespace ID is the protected Cloudflare Builds variable `AUTH_RATE_LIMIT_NAMESPACE_ID` (numeric), substituted by `deploy:dev`. |
| Build                                                     | CI or local                         | `VITE_CARELOG_API_BASE_URL=/ pnpm build:client` (outputs `dist/`)                                                                                                                                                                                                                                                                                                                                                             |
| Deploy                                                    | repository root                     | `pnpm deploy:dev` on the dev branch in Cloudflare Builds (`WORKERS_CI=1`, `WORKERS_CI_BRANCH=dev`). Requires the protected variables `DEV_GATEWAY_SERVICE_ID` and `AUTH_RATE_LIMIT_NAMESPACE_ID`. Not run here: no Cloudflare account access. |

## 배포 대상 정보 (VPC 전환 전 기록. 아래 항목 중 PUBLIC/GATEWAY_ORIGIN은 현재 값으로 갱신됨)

아래 값은 모두 아직 정해지지 않았다. 실제 값은 배포 환경에서만 설정하고 저장소에 커밋하지 않는다.

- Worker 이름: `carelog-fe-dev`. 루트 `wrangler.jsonc`가 유일한 정의다.
- routes / custom domain: 미정. `routes`는 배포 환경에서 지정하며 호스트명을 커밋하지 않는다.
- `PUBLIC_ORIGIN` (Worker var): `https://carelog-fe-dev.ranikunlabs.workers.dev`로 확정(현재 workers.dev 진입점). 형식은 `https://<host>`이며 경로와 끝 슬래시를 붙이지 않는다.
- `GATEWAY_ORIGIN` (Worker var): `http://127.0.0.1:8080`(VPC 전송). 공개 Gateway 호스트명이 아니다.
- Cloudflare account / zone: 미정.
- Gateway env `PLATFORM_GATEWAY_CARELOG_REGISTRATION_ALLOWED_ORIGINS`: 값은 `PUBLIC_ORIGIN`과 문자 단위로 정확히 같아야 한다(`https://host`, 끝 슬래시 없음). 다르면 등록 요청이 403으로 거부된다.
- Gateway env `PLATFORM_GATEWAY_OAUTH_RATE_LIMIT_TRUSTED_PROXY_HOPS`: cloudflared가 `X-Forwarded-For`를 덧붙이지 않으면 `1`, 덧붙이면 `2`. 값은 추정하지 말고 checklist 3의 실측으로 정한다.

## Deploy checklist (must verify before the DEV URL is shared)

1. Vars are set on the Worker: `GATEWAY_ORIGIN`, `PUBLIC_ORIGIN` (both in `wrangler.jsonc` `vars`). `UPSTREAM_TIMEOUT_MS` is
   either unset or a valid value. A missing or malformed var shows up as 500 JSON on every `/api` call.
   The protected Cloudflare Builds variables `DEV_GATEWAY_SERVICE_ID` and `AUTH_RATE_LIMIT_NAMESPACE_ID` are set.
   `deploy:dev` refuses to run without either.
2. The Gateway allowlist binding name is confirmed, and its value equals `PUBLIC_ORIGIN` exactly.
3. **Trusted proxy hops (must verify).** Send one login from a known public IP through the Worker.
   Read the client address the Gateway logs or uses for rate limiting. It must be that IP, not a
   Cloudflare or Worker address, and not a value the client sent. Only then set
   `PLATFORM_GATEWAY_OAUTH_RATE_LIMIT_TRUSTED_PROXY_HOPS` to the hop count that gives this result.
   The Worker overwrites `x-forwarded-for` with `cf-connecting-ip`, and cloudflared may append to it.
   Verify the actual chain. Do not assume it.
4. **Gateway host ingress (must verify).** Confirm the Gateway's public DEV hostname accepts only the Worker
   (for example a Tunnel or Access policy that admits only the Worker). Send a login directly to that host from
   outside and confirm it is refused. Record which control was used. A Worker-host pass alone is not enough,
   because the Gateway has no login or refresh limit.
5. Spot checks on the deployed Worker: `GET /api/v1/auth/login` returns 405 JSON with `Allow: POST`.
   `GET /API/v1/x` returns 404 JSON. `GET /api/v1/x%2fy` returns 400 JSON. An unknown `/api` path returns JSON 404.
6. `run_worker_first` routing works in the deployed Worker. `/api` and `/api/v1/...` reach the Worker, not assets.
7. The FE build used `VITE_CARELOG_API_BASE_URL=/`, and the `dist/` deployed with the Worker matches it.
8. **Custom domain only (applies at the custom-domain switch, not to the current workers.dev entrypoint).** Set `workers_dev: false` in `wrangler.jsonc`, and a custom domain
   route is set in the deploy environment (no hostname is committed). The `<name>.<subdomain>.workers.dev`
   address returns 404 or is disabled, so the custom domain is the only public entry.
9. **Binding values (must verify).** The `simple` binding accepts period 10 or 60 seconds. The deployed config uses
   limits 6 (signup), 10 (login) and 20 (refresh, logout), all with period 60 (`Retry-After` is fixed at 60).
   Confirm the binding deploys with the protected namespace ID for `AUTH_RATE_LIMITER`, and that namespaces
   `1002` and `1003` are not already used by another Worker or binding in the account.
   Tune the limit only after DEV observation, and record any change here.
10. **Live 429 (must verify).** From one client IP, send more than 10 POSTs to `/api/v1/auth/login` within 60 s
    through the deployed Worker. Confirm 429 JSON with `Retry-After: 60` and `Cache-Control: no-store`.
    Repeat with more than 6 POSTs to `/api/v1/auth/carelog/registration` and more than 20 to `/api/v1/auth/refresh`.
    Each path must return 429 on its own budget, and a non-auth `/api` path from the same IP must not be limited
    by the auth budget. Record the timestamps and status codes.
11. **Preview URL disabled (must verify).** `preview_urls: false` is in `wrangler.jsonc`. The
    `<version>-<name>.<subdomain>.workers.dev` preview address is not reachable publicly, so the custom domain is the only public entry (checklist 8).

12. **workerd abort behaviour (must measure after deploy).** Point one DEV auth path at a Gateway call that stalls
    beyond `UPSTREAM_TIMEOUT_MS`, and record: the status and elapsed time for a stall before headers (expect 504 at about the
    timeout), and what the FE sees for a body that stalls after headers (expect a network error). The unit test only
    checks the 504 mapping in Node; it does not prove the workerd runtime's abort behaviour.

## Verification

- `worker/src/dev-edge.test.ts`: routing and namespace casing, raw path guard, Origin rewrite,
  X-Forwarded-For overwrite, auth POST allowlist and 405s, body cap (413), upstream timeout (504),
  error JSON for 401/404/409/503/530, 502 on unreachable upstream and on non-JSON 2xx, 3xx, 204, 405, forced `no-store`,
  header allowlists, fail-closed config, and the auth rate limit: 429 with `Retry-After`, per-path key, each path
  consulting only its own binding, independent budgets, missing binding 500 for that path only, limiter error 503,
  non-auth paths unaffected, and a test that reads `wrangler.jsonc` and pins the limits 20/10/6 at period 60.
  Status: `worker/src/dev-edge.test.ts` (116 tests in the whole worker suite) passed in an isolated scratch
  vitest harness (v5.1.2), not the repo's pnpm install: `node_modules` in this checkout is empty, and the
  pinned vitest 4.1.10 could not be installed here. A mutation that routes login to `AUTH_RATE_LIMITER` fails 8 tests.
  Run `pnpm test` in CI before merge. The Playwright spec `e2e-same-origin/same-origin-dev.spec.ts` was not run;
  its stub now includes the two new bindings.
- Gateway-side evidence (platform-services at `e6b7ad4`, read-only): the registration and Kakao routes have
  `RequestRateLimiter`, and `OAuthRateLimitFailureClosedFilter` answers 503 when Redis is unavailable. `/api/v1/auth/**`
  has no limiter. In platform-infra `c48c097`, `enable_valkey` defaults to `false`
  (`environments/dev/shared/variables.tf`), and no DEV tfvars example sets it. Live DEV state was not checked.
- The 504 test uses a real `AbortSignal.timeout(50)` and fails at its 2 s limit when the signal wiring is removed
  (mutation-checked). It needs a ref'd timer in the stub to run under vitest; see the comment in the test.
- `e2e-same-origin/same-origin-dev.spec.ts`: a production build with base `/`. Requests go
  through the same Worker handler via route interception, with a stateful mock Gateway. It covers
  signup, password login, reload with refresh, customer and event save, reload, logout,
  JSON 404 on an unknown `/api` path, and a 409 on a duplicate registration.
  The mock stands in for the Gateway. It does not prove the live Gateway or tunnel behaviour.

## Consequences

- Cross-origin CORS is no longer needed for login, refresh, logout or product APIs.
  Registration still goes through the allowlist because the Worker sends the public origin.
- The Worker is a trusted hop for client addresses. The Gateway must trust exactly one
  edge-verified address, so the hop count must be configured to match the real chain.
- The refresh token in `sessionStorage` (ADR 0001) is still readable by page scripts. Same-origin
  does not change that. The Worker only sets `no-store` on API responses. It does not hide tokens from JavaScript.
- The raw path guard and the auth method allowlist are edge policy, not a substitute for Gateway
  authorization. A client can still send any allowed request, so the Gateway must enforce its own checks.

## Cutover and rollback

Before cutover, record two values in the change record: the current deploy command in use, and the active
Worker version ID (from `wrangler versions list` or the Cloudflare dashboard). Rollback depends on the version ID.

Facts about the base commit `eefc024`: its `package.json` has no deploy script, so `deploy:dev` does not exist there.
Its `build` script is the full SSR and prerender build (`pnpm run build`), and the deploy command (`npx wrangler deploy`)
was configured in Cloudflare Builds outside the repository. Its `wrangler.jsonc` sets `workers_dev: false` and
`preview_urls: true`. Confirm the Builds command in the dashboard before cutover and record it.

Cutover order:
1. Confirm the VPC Service and private Gateway path (above).
2. Create the Cloudflare rate-limit namespace and set `AUTH_RATE_LIMIT_NAMESPACE_ID` as a protected Cloudflare Builds
   variable. Namespaces `1002` (signup) and `1003` (login) need no build variable; they are literals in `wrangler.jsonc`. The namespace ID is not treated as a secret: it is not a credential. The deploy script still keeps it out
   of logs as a precaution. Set `DEV_GATEWAY_SERVICE_ID` (already required).
3. Switch the build and deploy commands to `VITE_CARELOG_API_BASE_URL=/ pnpm build:client` and `pnpm deploy:dev`
   on the dev branch. Record the deploy command in use before the switch.
4. Merge. Verify checklist items 1 to 12.

Rollback, in this order:
1. Immediate recovery: in the Cloudflare dashboard, roll the Worker `carelog-fe-dev` back to the recorded previous
   version ID. This restores the previous Worker code without waiting for a repository change.
2. Restore the previous build and deploy commands: `pnpm run build` (the base `build` script) and the Builds deploy
   command recorded before cutover (`npx wrangler deploy` on the base).
   The reverted deploy path does not need `AUTH_RATE_LIMIT_NAMESPACE_ID` or `DEV_GATEWAY_SERVICE_ID`.
3. `git revert` the merge commit so the repository matches the restored deploy path.

Effect of rollback: reverting to the `eefc024` configuration sets `workers_dev: false`, so the workers.dev entrypoint
disappears. Re-enabling it is a deliberate step, not an automatic consequence of the revert.
The rate-limit namespace and variables can stay after rollback; they are harmless.

## Open items

- Confirm the Spring env-binding name for the Gateway registration allowlist and the trusted-hop count against the
  deployed chain (deploy checklist 2 and 3).
- Confirm the VPC Service routes `GATEWAY_ORIGIN` (`http://127.0.0.1:8080` as committed) to the private Gateway listener.
- Tune the binding limits (signup 6, login 10, refresh and logout 20, each per 60 s) after DEV traffic is observed.
  The starting values are not measured.
- Resolved: the DEV entrypoint stays `workers.dev` (`workers_dev: true`), the config in force. The earlier
  "workers_dev disabled" wording described a future custom-domain entrypoint. Checklist 8 and the rollback effect apply
  only at that switch.
- F4: `wrangler` is not pinned through the lockfile. This PR changes no dependencies. Follow-up.
- F5: `GATEWAY_ORIGIN` and the Host header through the VPC path. Measure live (checklist 12 and checklist 5).
- F6: the refresh token in `sessionStorage` (ADR 0001) is accepted for DEV. It is a production gate.
- R5 to R7 and R9: follow-ups from the review. They are not reproduced in this ADR.
- The live path has not been exercised: no Worker deploy and no live DEV Gateway call. Hosted CI runs the unit tests
  and the same-origin Playwright spec on this branch.
