import { execSync } from 'node:child_process';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'mysql://pds:pds@127.0.0.1:3306/pds_test';
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15';

const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
};

console.log('运行集成测试：使用 pds_test 测试库与独立 Redis 逻辑库，不触碰开发数据。');

execSync('npx prisma migrate deploy', { stdio: 'inherit', env });
execSync('npx vitest run -c vitest.integration.config.ts', { stdio: 'inherit', env });
