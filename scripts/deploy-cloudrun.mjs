#!/usr/bin/env node
/**
 * 微信云托管生产部署脚本。
 *
 * 使用前：
 *   1. cp deploy/cloudrun.env.example deploy/.env.production.local 并填写真实值；
 *   2. npm install --no-save @wxcloud/cli@2.3.3（或全局安装 @wxcloud/cli）；
 *   3. npx wxcloud login --appId <AppID> --privateKey <CLI 密钥>（管理员在控制台「设置-CLI密钥」生成）。
 *
 * 用法：
 *   node scripts/deploy-cloudrun.mjs --dry-run   # 只校验本地配置，不部署
 *   node scripts/deploy-cloudrun.mjs --yes       # 部署并跳过交互确认
 *   node scripts/deploy-cloudrun.mjs --yes --configure-service  # 仅在需改实例数/规格时加
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const skipConfirm = argv.includes('--yes');
const configureService = argv.includes('--configure-service');
const envFileFlag = argv.indexOf('--env-file');
const envFilePath = resolve(
  process.cwd(),
  envFileFlag >= 0 && argv[envFileFlag + 1] ? argv[envFileFlag + 1] : 'deploy/.env.production.local',
);

if (!existsSync(envFilePath)) {
  console.error(`找不到环境变量文件：${envFilePath}`);
  console.error('请先执行：cp deploy/cloudrun.env.example deploy/.env.production.local，并填写真实值。');
  process.exit(1);
}

function parseEnvFile(text) {
  const result = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

const parsed = parseEnvFile(readFileSync(envFilePath, 'utf8'));

const envId = parsed.WX_CLOUD_ENV_ID || process.env.WX_CLOUD_ENV_ID || 'prod-d7gm6t0mx89e9edf4';
const serviceName =
  parsed.WX_CLOUD_SERVICE_NAME || process.env.WX_CLOUD_SERVICE_NAME || 'express-0yfe';
const containerPort = parsed.PORT || '3000';

const deployEnv = { ...parsed };
delete deployEnv.WX_CLOUD_ENV_ID;
delete deployEnv.WX_CLOUD_SERVICE_NAME;

Object.assign(deployEnv, {
  NODE_ENV: 'production',
  PORT: containerPort,
  AUTH_DEV_LOGIN: 'false',
  MODERATION_MODE: 'wechat',
  RUN_MIGRATIONS_ON_START: deployEnv.RUN_MIGRATIONS_ON_START || 'false',
});

const problems = [];
const placeholder = /(REPLACE_ME|REPLACE_WITH|CHANGE_ME)/i;
for (const key of ['DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'WX_APPID', 'WX_SECRET']) {
  const value = deployEnv[key];
  if (!value) problems.push(`缺少 ${key}`);
  else if (placeholder.test(value)) problems.push(`${key} 仍是占位值`);
}
if (deployEnv.DATABASE_URL && !/^mysql:\/\//.test(deployEnv.DATABASE_URL)) {
  problems.push('DATABASE_URL 必须以 mysql:// 开头');
}
if (deployEnv.REDIS_URL && !/^rediss?:\/\//.test(deployEnv.REDIS_URL)) {
  problems.push('REDIS_URL 必须以 redis:// 或 rediss:// 开头');
}
if (deployEnv.JWT_SECRET && deployEnv.JWT_SECRET.length < 32) {
  problems.push('JWT_SECRET 至少需要 32 个字符');
}
if (problems.length > 0) {
  console.error('部署配置校验失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log('微信云托管部署配置：');
console.log(`  环境 ID: ${envId}`);
console.log(`  服务名: ${serviceName}`);
console.log(`  容器端口: ${containerPort}`);
console.log(`  环境变量: ${Object.keys(deployEnv).sort().join(', ')}`);
console.log(`  配置文件: ${envFilePath}（真实值不会打印）`);

if (dryRun) {
  console.log('dry-run 校验通过，未执行部署。');
  process.exit(0);
}

let cliBin = null;
try {
  const require = createRequire(import.meta.url);
  cliBin = require.resolve('@wxcloud/cli/bin/run');
} catch {
  cliBin = null;
}

function runCli(cliArgs) {
  if (cliBin) {
    return spawnSync(process.execPath, [cliBin, ...cliArgs], { stdio: 'inherit' });
  }
  return spawnSync('wxcloud', cliArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

const envParamsJson = JSON.stringify(deployEnv);
const regionArgs = ['--region', 'ap-shanghai'];

// 默认不先调用 service:config update：它会触发一次服务配置变更任务，
// 紧接着 run:deploy 容易撞上 ResourceInUse。当前服务已是 1–1 / 0.5C / 1G，
// 且 run:deploy 的 --envParamsJson 会在该版本生效并同步到服务设置。
// 只有在确实需要改实例数/规格时才加 --configure-service，并等待配置任务结束后再执行。
if (configureService) {
  const configArgs = [
    'service:config',
    'update',
    '--envId',
    envId,
    '--serviceName',
    serviceName,
    ...regionArgs,
    '--minNum',
    '1',
    '--maxNum',
    '1',
    '--cpu',
    '0.5',
    '--mem',
    '1',
    '--envParamsJson',
    envParamsJson,
    '--noConfirm',
  ];
  const configResult = runCli(configArgs);
  if (configResult.status !== 0) {
    console.warn('更新服务设置失败（可能是未登录或规格参数不被接受），继续尝试部署；可稍后在控制台手动设置实例数与环境变量。');
  }
}

const deployArgs = [
  'run:deploy',
  '--envId',
  envId,
  '--serviceName',
  serviceName,
  ...regionArgs,
  '--targetDir',
  '.',
  '--dockerfile',
  'Dockerfile',
  '--containerPort',
  String(containerPort),
  '--envParamsJson',
  envParamsJson,
  '--releaseType',
  'FULL',
  '--remark',
  `P0 deploy ${new Date().toISOString()}`,
];
if (skipConfirm) deployArgs.push('--noConfirm');

const deployResult = runCli(deployArgs);
if (deployResult.status !== 0) {
  console.error('部署失败。若提示未登录，请先执行：');
  console.error('  npx wxcloud login --appId <AppID> --privateKey <CLI 密钥>');
  process.exit(deployResult.status ?? 1);
}
console.log('部署命令已完成。请访问 /healthz 与 /readyz 验证服务。');
