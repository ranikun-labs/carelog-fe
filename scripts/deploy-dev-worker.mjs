import { spawn } from 'node:child_process';
import { mkdtemp, open, readFile, rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serviceId = process.env.DEV_GATEWAY_SERVICE_ID ?? '';
const rateLimitNamespaceId = process.env.AUTH_RATE_LIMIT_NAMESPACE_ID ?? '';
const checkOnly = process.argv.slice(2).length === 1 && process.argv[2] === '--check';
if (process.argv.length > 2 && !checkOnly) {
  console.error('Usage: node scripts/deploy-dev-worker.mjs [--check]');
  process.exit(1);
}
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(serviceId)) {
  console.error('DEV_GATEWAY_SERVICE_ID must be a UUID supplied as a protected build variable.');
  process.exit(1);
}
if (!/^[1-9][0-9]{0,15}$/.test(rateLimitNamespaceId)) {
  console.error('AUTH_RATE_LIMIT_NAMESPACE_ID must be a numeric rate-limit namespace ID supplied as a protected build variable.');
  process.exit(1);
}
// Each placeholder must occur exactly once in the template; values are substituted in order.
const substitutions = [
  ['__DEV_GATEWAY_SERVICE_ID__', serviceId],
  ['__AUTH_RATE_LIMIT_NAMESPACE_ID__', rateLimitNamespaceId],
];

if (!checkOnly && (process.env.WORKERS_CI !== '1' || process.env.WORKERS_CI_BRANCH !== 'dev')) {
  console.error('DEV deployment requires the dev branch in Cloudflare Builds.');
  process.exit(1);
}

if (!checkOnly && process.platform === 'win32') {
  console.error('DEV deployment requires POSIX process groups.');
  process.exit(1);
}

const generated = path.join(root, `.wrangler-dev-generated-${process.pid}.jsonc`);
let configCreated = false;
let logDir;
let child;
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted = true;
    if (child?.pid) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') {
          console.error('Unable to signal the deploy process group.');
          process.exitCode = 1;
        }
      }
    }
  });
}
try {
  let rendered = await readFile(path.join(root, 'wrangler.jsonc'), 'utf8');
  for (const [placeholder, value] of substitutions) {
    if (rendered.split(placeholder).length !== 2)
      throw new Error('Invalid Wrangler template placeholder.');
    rendered = rendered.replace(placeholder, value);
  }
  const configFile = await open(generated, 'wx', 0o600);
  configCreated = true;
  try {
    await configFile.writeFile(rendered);
  } finally {
    await configFile.close();
  }
  if (interrupted) throw new Error('Interrupted.');
  if (checkOnly) {
    console.log('DEV VPC binding configuration generated successfully.');
  } else {
    logDir = await mkdtemp(path.join(os.tmpdir(), 'carelog-wrangler-'));
    if (interrupted) throw new Error('Interrupted.');
    const childEnv = {
      ...process.env,
      WRANGLER_LOG_PATH: logDir,
      WRANGLER_LOG_SANITIZE: 'true',
      WRANGLER_WRITE_LOGS: 'false',
      WRANGLER_SEND_ERROR_REPORTS: 'false',
    };
    delete childEnv.DEV_GATEWAY_SERVICE_ID;
    delete childEnv.AUTH_RATE_LIMIT_NAMESPACE_ID;
    delete childEnv.WRANGLER_OUTPUT_FILE_PATH;
    delete childEnv.WRANGLER_OUTPUT_FILE_DIRECTORY;
    const result = await new Promise((resolve, reject) => {
      child = spawn('npx', ['--yes', 'wrangler@4.169.0', 'deploy', '--config', generated], {
        cwd: root,
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, output }));
    });
    // Wrangler may print binding details. Never emit the protected IDs.
    let output = result.output;
    for (const [, value] of substitutions) {
      // Short values are too common to redact usefully and would mangle unrelated output.
      if (value.length < 6) continue;
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      output = output.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
    }
    process.stdout.write(output);
    if (interrupted || result.code !== 0) process.exitCode = 1;
  }
} catch {
  console.error('Unable to prepare or run the DEV Worker deployment.');
  process.exitCode = 1;
} finally {
  if (configCreated) {
    try {
      await unlink(generated);
    } catch {
      console.error('Unable to remove generated DEV Worker configuration.');
      process.exitCode = 1;
    }
  }
  if (logDir) {
    try {
      await rm(logDir, { recursive: true });
    } catch {
      console.error('Unable to remove private Wrangler logs.');
      process.exitCode = 1;
    }
  }
}
