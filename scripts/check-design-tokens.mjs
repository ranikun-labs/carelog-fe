// 제품의 색·글자·간격 값(src/styles/globals.css)이 공통 디자인 기준과 새로 어긋나는지 검사한다(RPL-454).
// 사용: node scripts/check-design-tokens.mjs
// 비교 규칙과 알려진 차이 목록은 공개 저장소 design-system의 고정 커밋에 있는 것을 그대로 쓴다.
// 종료 코드: 0 = 새 차이 없음, 1 = 값이 어긋남, 2 = 검사하지 못함(네트워크, 고정 커밋 없음, 검사기 오류).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = 'https://github.com/ranikun-labs/design-system';
// 기준을 올릴 때는 design-system main의 전체 커밋 SHA로 바꾼다.
const COMMIT = '662623c4694e27f54058c35eb8406c21b9abe3a3';
const CSS = fileURLToPath(new URL('../src/styles/globals.css', import.meta.url));
const SELF = fileURLToPath(import.meta.url);

function fail(code, title, detail) {
  console.error(`${title}\n${detail}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=design tokens::${title}`);
  return code;
}

function fetchDesignSystem(dir) {
  const git = (...args) =>
    spawnSync('git', ['-C', dir, '-c', 'credential.helper=', ...args], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    });
  let step = git('init', '--quiet');
  if (step.status === 0) step = git('fetch', '--quiet', '--depth=1', REPO, COMMIT);
  if (step.status === 0) step = git('checkout', '--quiet', 'FETCH_HEAD');
  if (step.status === 0) return null;
  return step.stderr?.trim() || step.error?.message || `git 종료 코드 ${step.status}`;
}

function main() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'design-system-')));
  try {
    const error = fetchDesignSystem(dir);
    if (error) {
      const missing = /not our ref|couldn't find remote ref/.test(error);
      return fail(
        2,
        missing
          ? `검사하지 못함: 고정한 커밋 ${COMMIT}이 design-system에 없다. 값 차이가 아니다.`
          : '검사하지 못함: design-system을 받지 못했다(네트워크 등). 값 차이가 아니다.',
        error,
      );
    }
    // 받은 코드는 환경 변수(토큰 포함) 없이, 받은 폴더와 이 파일·CSS만 읽을 수 있게 실행한다.
    const child = spawnSync(
      process.execPath,
      ['--permission', ...[`${dir}/*`, CSS, SELF].map((p) => `--allow-fs-read=${p}`), SELF, dir],
      { env: {}, stdio: 'inherit', timeout: 60_000 },
    );
    if (child.status === 0) return 0;
    if (child.status === 1)
      return fail(
        1,
        '값이 어긋남: 제품 값이 공통 디자인 기준과 새로 다르거나 알려진 차이 목록과 맞지 않는다.',
        '제품 값을 기준에 맞추거나, 의도한 차이면 design-system의 scripts/theme-equivalence.allow.json을 고친 뒤 이 파일의 COMMIT을 올린다.',
      );
    return fail(
      2,
      '검사하지 못함: 검사기가 결과를 내지 못했다(위 오류 참고). 값 차이가 아니다.',
      child.error?.message ?? `종료 코드 ${child.status}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function compare(dir) {
  try {
    const { check, loadPolicy } = await import(
      pathToFileURL(join(dir, 'scripts/theme-equivalence.mjs')).href
    );
    const policy = loadPolicy(join(dir, 'scripts/theme-equivalence.allow.json'));
    const css = readFileSync(CSS, 'utf8');
    let failed = false;
    for (const mode of ['light', 'dark']) {
      const r = check({ product: 'carelog', mode, css, policy });
      console.log(
        `${mode}: 비교 ${r.compared}, 알려진 차이 ${r.allowed.length}, 실패 ${r.failures.length}`,
      );
      for (const failure of r.failures) console.log(`  - ${failure}`);
      if (r.failures.length > 0) failed = true;
    }
    return failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    return 2;
  }
}

process.exitCode = process.argv[2] ? await compare(process.argv[2]) : main();
