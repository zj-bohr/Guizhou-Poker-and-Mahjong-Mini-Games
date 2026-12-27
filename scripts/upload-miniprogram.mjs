#!/usr/bin/env node
/**
 * 使用 miniprogram-ci 上传小程序代码（需在「开发管理 → 开发设置 → 小程序代码上传」生成上传密钥）。
 *
 * 用法：
 *   node scripts/upload-miniprogram.mjs 0.1.0 "P0 房间/消息/观战"
 *
 * 密钥默认读取仓库根目录 private.<appid>.key，可用环境变量 MINIPROGRAM_PRIVATE_KEY 覆盖路径。
 * miniprogram-ci 安装在 deploy/.tools（已被 .gitignore 忽略）。
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const version = process.argv[2] || '0.1.0';
const desc = process.argv[3] || 'P0 熟人房间、文字消息、只读观战';
const projectPath = resolve('apps/miniprogram');
const projectConfig = JSON.parse(readFileSync(resolve(projectPath, 'project.config.json'), 'utf8'));
const appid = projectConfig.appid;
const privateKeyPath = resolve(
  process.env.MINIPROGRAM_PRIVATE_KEY || `private.${appid}.key`,
);

if (!existsSync(privateKeyPath)) {
  console.error(`找不到代码上传密钥：${privateKeyPath}`);
  process.exit(1);
}

let ci;
try {
  const require = createRequire(import.meta.url);
  ci = require(resolve('deploy/.tools/node_modules/miniprogram-ci'));
} catch (error) {
  console.error('未找到 miniprogram-ci，请先执行：npm install --prefix deploy/.tools --no-save --no-package-lock miniprogram-ci@2.1.31');
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

console.log(`准备上传小程序代码：appid=${appid} version=${version} project=${projectPath}`);

const project = new ci.Project({
  appid,
  type: 'miniProgram',
  projectPath,
  privateKeyPath,
  ignores: ['node_modules/**/*'],
});

ci.upload({
  project,
  version,
  desc,
  setting: {
    es6: true,
    es7: true,
    minify: true,
    codeProtect: false,
    autoPrefixWXSS: true,
  },
  onProgressUpdate: (info) => {
    if (info && typeof info === 'object' && info._msg) console.log(info._msg);
    else if (typeof info === 'string') console.log(info);
  },
})
  .then((result) => {
    console.log('上传成功：', JSON.stringify(result));
    process.exit(0);
  })
  .catch((error) => {
    console.error('上传失败：', error && error.message ? error.message : error);
    process.exit(1);
  });
