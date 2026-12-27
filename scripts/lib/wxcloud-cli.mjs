import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI_VERSION = '2.3.3';

/**
 * 定位 @wxcloud/cli：
 * 1. 项目 node_modules 中已安装的版本；
 * 2. deploy/.tools 中由本脚本自动安装的版本；
 * 3. 首次运行时用当前 Node 自带的 npm-cli.js 安装到 deploy/.tools（不写入 package.json）。
 */
export function resolveWxcloudCli() {
  const require = createRequire(join(PROJECT_ROOT, 'package.json'));
  try {
    return require.resolve('@wxcloud/cli/bin/run');
  } catch {
    // 继续尝试本地工具目录
  }

  const toolsDir = join(PROJECT_ROOT, 'deploy', '.tools');
  const toolsCli = join(toolsDir, 'node_modules', '@wxcloud', 'cli', 'bin', 'run');
  if (existsSync(toolsCli)) return toolsCli;

  const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (!existsSync(npmCli)) {
    throw new Error(
      '未找到 @wxcloud/cli，且无法定位 npm-cli.js。请手动执行：npm install --no-save @wxcloud/cli@2.3.3',
    );
  }

  console.log('首次运行：正在安装 @wxcloud/cli@2.3.3 到 deploy/.tools（不会提交到仓库）...');
  mkdirSync(toolsDir, { recursive: true });
  const result = spawnSync(
    process.execPath,
    [
      npmCli,
      'install',
      '--prefix',
      toolsDir,
      '--no-save',
      '--no-package-lock',
      '--no-audit',
      '--no-fund',
      `@wxcloud/cli@${CLI_VERSION}`,
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0 || !existsSync(toolsCli)) {
    throw new Error('安装 @wxcloud/cli 失败，请检查网络后重试。');
  }
  return toolsCli;
}

export function runWxcloud(cliArgs, options = {}) {
  const cliBin = options.cliBin ?? resolveWxcloudCli();
  return spawnSync(process.execPath, [cliBin, ...cliArgs], {
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  });
}
