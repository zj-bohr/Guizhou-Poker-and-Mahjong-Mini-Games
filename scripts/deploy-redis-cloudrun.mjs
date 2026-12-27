#!/usr/bin/env node
/**
 * 在微信云托管内部署一个仅内网访问的 Redis 7 容器服务（pds-redis），
 * 并尽量从 service:list --json 自动提取内网域名写入 deploy/.env.production.local。
 *
 * 用法：
 *   node scripts/deploy-redis-cloudrun.mjs --dry-run
 *   node scripts/deploy-redis-cloudrun.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const envFilePath = resolve(process.cwd(), 'deploy/.env.production.local');

let cliBin = null;
try {
  cliBin = createRequire(import.meta.url).resolve('@wxcloud/cli/bin/run');
} catch {
  cliBin = null;
}

function runCli(cliArgs, capture = false) {
  const command = cliBin ? process.execPath : 'wxcloud';
  const args = cliBin ? [cliBin, ...cliArgs] : cliArgs;
  return spawnSync(command, args, {
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    shell: !cliBin && process.platform === 'win32',
  });
}

function parseEnv(text) {
  const result = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) result[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return result;
}

const env = existsSync(envFilePath) ? parseEnv(readFileSync(envFilePath, 'utf8')) : {};
const envId = env.WX_CLOUD_ENV_ID || process.env.WX_CLOUD_ENV_ID || 'prod-d7gm6t0mx89e9edf4';
const serviceName = env.WX_CLOUD_REDIS_SERVICE || 'pds-redis';
const region = ['--region', 'ap-shanghai'];

console.log('云托管内网 Redis 部署计划：');
console.log(`  环境 ID: ${envId}`);
console.log(`  Redis 服务: ${serviceName}（仅内网访问，端口 6379，实例数 1–1）`);
console.log('  镜像/构建: deploy/redis/Dockerfile');

if (dryRun) {
  console.log('dry-run 校验通过，未执行部署。');
  process.exit(0);
}

function exec(cliArgs, options = {}) {
  console.log(`\n> wxcloud ${cliArgs.join(' ')}`);
  const result = runCli(cliArgs, Boolean(options.capture));
  if (result.status !== 0 && !options.ignoreFailure) {
    console.error(`命令失败（状态码 ${result.status}）。若提示未登录，请先执行：`);
    console.error('  npx wxcloud login --appId <AppID> --privateKey <CLI密钥>');
    process.exit(result.status ?? 1);
  }
  return result;
}

exec(['service:create', '--envId', envId, '--serviceName', serviceName, ...region], {
  ignoreFailure: true,
});

exec([
  'run:deploy',
  '--envId',
  envId,
  '--serviceName',
  serviceName,
  ...region,
  '--targetDir',
  'deploy/redis',
  '--dockerfile',
  'Dockerfile',
  '--containerPort',
  '6379',
  '--releaseType',
  'FULL',
  '--noConfirm',
]);

exec([
  'service:config',
  'update',
  '--envId',
  envId,
  '--serviceName',
  serviceName,
  ...region,
  '--minNum',
  '1',
  '--maxNum',
  '1',
  '--cpu',
  '0.25',
  '--mem',
  '0.5',
  '--noConfirm',
], { ignoreFailure: true });

const listed = exec(['service:list', '--envId', envId, '--serviceName', serviceName, ...region, '--json'], {
  capture: true,
  ignoreFailure: true,
});

function findDomain(value, fromDomainKey = false) {
  if (typeof value === 'string') {
    const candidate = value.trim();
    if (!fromDomainKey || !candidate) return null;
    if (/^(success|ok|fail|error|true|false)$/i.test(candidate)) return null;
    if (!candidate.includes('.') && !candidate.includes(':')) return null;
    return candidate;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findDomain(item, fromDomainKey);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const domainKey = /internaldomain|innerdomain|privatedomain|domain/i.test(key);
      if (domainKey) {
        const found = findDomain(item, true);
        if (found) return found;
      }
    }
    for (const item of Object.values(value)) {
      const found = findDomain(item, false);
      if (found) return found;
    }
  }
  return null;
}

let domain = null;
if (listed.stdout) {
  const text = listed.stdout.trim();
  const start = text.search(/[\[{]/);
  if (start >= 0) {
    try {
      domain = findDomain(JSON.parse(text.slice(start)));
    } catch {
      domain = null;
    }
  }
}

if (domain) {
  const normalized = domain.replace(/^https?:\/\//, '').replace(/:\d+$/, '').replace(/\/.*$/, '');
  const redisUrl = `redis://${normalized}:6379/0`;
  if (existsSync(envFilePath)) {
    const lines = readFileSync(envFilePath, 'utf8').split(/\r?\n/);
    let replaced = false;
    const nextLines = lines.map((line) => {
      if (line.startsWith('REDIS_URL=')) {
        replaced = true;
        return `REDIS_URL=${redisUrl}`;
      }
      return line;
    });
    if (!replaced) nextLines.push(`REDIS_URL=${redisUrl}`);
    writeFileSync(envFilePath, nextLines.join('\n'), 'utf8');
    console.log(`\n已自动把 REDIS_URL 写入 ${envFilePath}`);
  }
  console.log(`内网 Redis 域名：${normalized}`);
} else {
  console.log('\n未能自动解析内网域名。请到云托管控制台 pds-redis 服务详情复制「内网域名」，');
  console.log('并手动写入 deploy/.env.production.local：REDIS_URL=redis://<内网域名>:6379/0');
}
