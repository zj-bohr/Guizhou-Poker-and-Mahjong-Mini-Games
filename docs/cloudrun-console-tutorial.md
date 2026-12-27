# 微信云托管控制台操作教程（偏刀水家庭娱乐 P0）

配套服务信息：

- 环境 ID：`prod-d7gm6t0mx89e9edf4`
- 后端服务名：`express-0yfe`
- 公网域名：`https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com`
- 后端容器端口：`3000`
- 代码仓库：`https://github.com/zj-bohr/Guizhou-Poker-and-Mahjong-Mini-Games.git`
- 根目录 `Dockerfile`

官方参考：

- MySQL 账号与网络信息：https://developers.weixin.qq.com/miniprogram/dev/wxcloudrun/src/guide/mysql
- 内网调用 Redis / 服务间内网调用：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloudrun/src/practice/redis.html
- 微信云托管 CLI：https://cloud.weixin.qq.com/cli/guide
- 自定义 Node.js 部署（端口与 Dockerfile）：https://developers.weixin.qq.com/minigame/dev/wxcloudrun/src/quickstart/custom/node

## 1. 在哪里找环境 ID、服务名、公网域名、端口

| 信息 | 控制台位置 | 当前值 |
| --- | --- | --- |
| 环境 ID | 云托管控制台左上角环境切换，或「设置 → 环境设置」 | `prod-d7gm6t0mx89e9edf4` |
| 服务名 | 「服务管理 → 服务列表」中的服务名称 | `express-0yfe` |
| 公网域名 | 服务 `express-0yfe` →「公网域名访问」 | `https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com` |
| 容器端口 | 「部署发布 → 新建版本」或「服务设置」里的「端口」 | `3000` |
| 健康检查 | 「服务设置」 | `/healthz` |
| CLI 密钥 | 「设置 → CLI密钥」，管理员扫码生成 | 不写入仓库 |

## 2. MySQL 登录时选哪个实例

你截图的对话框是腾讯云数据库管理（DMC）登录框：类型 MySQL、地域「华东地区（上海）」、实例「请选择实例」、账号 `root`、密码。

选择方法：

1. 先打开**微信云托管控制台 → 左侧「MySQL」**，在「网络信息」里找到内网地址（例如 `xxx.mysql.tencentcdb.com:3306`）或实例 ID。
2. 回到截图中的「实例」下拉框，选择内网地址/实例 ID 与云托管 MySQL 页面一致的那一项。如果下拉框里只有一个 MySQL 实例，就选它。
3. 账号先填 `root` 仅用于建库、建账号；**你之前贴出的 root 密码已暴露，请先在「MySQL → 账号管理 → 重置密码」修改**。
4. 如果实例下拉为空或看不到对应实例：说明当前登录的腾讯云账号不是微信云托管绑定的账号。请从微信云托管「费用中心 → 充值与账单」进入腾讯云，或用「小程序公众号」方式扫码登录对应账号。
5. 云托管 MySQL 是 Serverless 架构，首次登录可能报错并自动激活，稍等一会儿再试一次即可（官方 MySQL 文档有说明）。
6. 如果报 `ERROR 1045 (28000): Access denied for user 'root'@'169.254.128.1' (using password: YES)`：
   - `169.254.128.1` 是 DMC 代理的内网地址，通常不是要手动加白名单的对象；1045 基本是**密码不对**或**选错实例/腾讯云账号**；
   - 回到**微信云托管控制台 → MySQL → 账号管理**，对 `root` 点「重置密码」，使用新密码（此前在聊天中暴露过的密码必须废弃）；
   - 从同一个微信云托管 MySQL 页面点「数据库管理」进入 DMC，不要从腾讯云其它 MySQL 实例列表自行选择；若仍需选择实例，选与「网络信息」内网地址一致的实例；
   - 重置密码后等待 1–2 分钟再试，确认密码没有首尾空格；若仍失败，截图实例 ID 与报错信息排查是否进错腾讯云账号。
7. 建好 `pds_app` 专用账号后，后续应用连接不要用 root；`DATABASE_URL` 使用内网地址 + `pds_app` + 库名 `pds`。

### 「新建账号」表单逐项填写

先用 root 在 DMC SQL 窗口创建数据库（如果还没有）：

```sql
CREATE DATABASE IF NOT EXISTS pds CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

然后回到「MySQL → 账号管理 → 新建账号」：

| 字段 | 填写 |
| --- | --- |
| 账号名 | `pds_app` |
| 主机 | `%`（不开放数据库公网地址时，仅云托管内网可访问；若以后开启公网地址，应改为云托管内网网段） |
| 权限范围 | 优先选「对象级特权 / 指定数据库」→ `pds`；若控制台只有全局权限，则选全局 |
| 权限项（勾选） | `SELECT`、`INSERT`、`UPDATE`、`DELETE`、`CREATE`、`ALTER`、`DROP`、`INDEX`、`REFERENCES`（迁移需要建表/改表权限；如另有 `LOCK TABLES` 也可一并勾选）。当前数据库已迁移完成，默认 `RUN_MIGRATIONS_ON_START=false`，这些 DDL 权限留作后续迁移备用 |
| 密码 | 自己生成 8–64 位强密码，至少包含大写字母、小写字母、数字、符号中的任意三种；**不要发到聊天或提交仓库** |
| 确认密码 | 与上面一致 |
| 备注 | `偏刀水家庭娱乐后端应用` |

创建成功后，把密码填入本地 `deploy/.env.production.local` 的 `DATABASE_URL`：

```text
DATABASE_URL=mysql://pds_app:<你设置的密码>@<云托管MySQL内网地址>:3306/pds
```

注意：若「内网地址」已包含 `:3306`，URL 中不要再重复写端口。

更多最小权限方案见 `deploy/cloudrun/mysql-grants.sql`：运行时账号只给 DML，另建 `pds_migrator` 给 DDL 并关闭 `RUN_MIGRATIONS_ON_START`。

## 3. 没有预算买云数据库 Redis 时：用云托管内网 Redis 服务

微信云托管不内置 Redis，但官方支持在云托管里新建一个**仅内网访问**的 Redis 容器服务，按云托管自身资源计费（新用户有免费额度），不需要单独购买腾讯云 Redis。

限制：容器临时存储无持久化，Redis 重启/重新部署会清空数据。对本项目的 P0 体验版可接受：JWT token 缓存会重新获取，限流计数会重置，WebSocket 事件可由 MySQL `room_events` 补发。**长期正式使用仍建议购买腾讯云 Redis。**

### 控制台方式

1. 「服务管理 → 服务列表 → 新建服务」，服务名填 `pds-redis`，**关闭公网访问**，开启内网访问。
2. 进入 `pds-redis` →「部署发布 → 新建版本」：
   - 选择「手动上传代码包」，上传本仓库的 `deploy/redis/` 文件夹（只包含 `Dockerfile`）；
   - 端口填 `6379`；
   - 实例数设 `1–1`，规格 `0.25 CPU / 0.5G`（或最小规格）；
   - 发布。
3. 发布完成后，在 `pds-redis` 服务详情里复制**内网域名**，例如 `pds-redis-xxxx.inner...`。
4. 填到本地 `deploy/.env.production.local`：

```text
REDIS_URL=redis://<pds-redis的内网域名>:6379/0
```

不需要密码（服务不开放公网）。然后回到 `express-0yfe` 部署后端即可。

### CLI 方式（登录 CLI 后，推荐）

```bash
node scripts/deploy-redis-cloudrun.mjs --dry-run
node scripts/deploy-redis-cloudrun.mjs
```

脚本会创建 `pds-redis`（关闭公网）、部署 `deploy/redis/Dockerfile`（端口 6379）、设置实例数 `1–1` 与最小规格，并尝试从 `service:list --json` 自动提取内网域名写入 `deploy/.env.production.local` 的 `REDIS_URL`。若未能自动解析，按控制台提示复制内网域名手动填写：

```bash
npx wxcloud service:create --envId prod-d7gm6t0mx89e9edf4 --serviceName pds-redis
npx wxcloud run:deploy --envId prod-d7gm6t0mx89e9edf4 --serviceName pds-redis --targetDir deploy/redis --dockerfile Dockerfile --containerPort 6379 --releaseType FULL --noConfirm
npx wxcloud service:config update --envId prod-d7gm6t0mx89e9edf4 --serviceName pds-redis --minNum 1 --maxNum 1 --cpu 0.25 --mem 0.5 --noConfirm
```

然后在控制台复制 `pds-redis` 的内网域名填入 `REDIS_URL`。

## 4. 一键部署后端（完成上面 2、3 后）

1. 在本地 `deploy/.env.production.local` 填好 `DATABASE_URL`、`REDIS_URL`、`WX_APPID`、`WX_SECRET`（`JWT_SECRET` 已自动生成）。
2. 在控制台「设置 → CLI密钥」生成 AppID 与私钥，然后本地登录：

```bash
npm install --no-save @wxcloud/cli@2.3.3
npx wxcloud login --appId <AppID> --privateKey <CLI私钥>
node scripts/deploy-cloudrun.mjs --dry-run
node scripts/deploy-cloudrun.mjs --yes
```

3. 验证：

```bash
curl https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com/healthz
curl https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com/readyz
```

`/healthz` 应返回 `app: 偏刀水家庭娱乐`，`/readyz` 的 `database`、`redis` 都应为 `true`。

### 部署排障：Liveness / Readiness probe failed

如果日志出现 `Liveness probe failed: dial tcp ...:3000: connect: connection refused`，说明健康检查时容器还没监听 3000 端口：

- 若启动日志停在 `prisma migrate deploy`，说明启动阶段执行迁移超过了云托管默认的 2 秒健康检查初始延迟。数据库只需迁移一次；把 `RUN_MIGRATIONS_ON_START=false` 后重新部署即可立刻启动 Node。若确实需要启动时迁移，把「服务设置 → 健康检查初始延迟」调到 60 秒。
- 若日志出现 Node 启动错误（如环境变量校验失败），按错误修正 `deploy/.env.production.local` 后重新部署。
- 若报 `ResourceInUse`，先在「操作记录」等待或取消仍在运行的发布任务，再重新执行部署脚本。

## 5. 小程序后台仍需你点击的操作

1. 当前小程序 AppID 为 `wxaf6d0f1709495df8`，云托管环境所属账号为 `wxb38462320970223f`，两者不同，因此使用公网域名模式：`env.ts` 中 `useCloudContainer=false`，并在「开发管理 → 开发设置 → 服务器域名」配置 request 合法域名 `https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com` 与 socket 合法域名 `wss://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com`。
2. 云端环境变量 `WX_APPID` / `WX_SECRET` 使用小程序 `wxaf6d0f1709495df8` 的凭据，不要填成公众号的 AppID/Secret。
3. 小程序后台「设置 → 功能设置 → 基础库最低版本设置」设为 `2.23.0` 或以上。
4. 小程序后台「管理 → 成员管理 → 体验成员」添加 2–3 个测试微信号。
5. 填写「设置 → 服务内容声明 → 用户隐私保护指引」。
6. `apps/miniprogram/project.config.json` 已预置 AppID `wxaf6d0f1709495df8`。
7. 用小程序管理员微信登录微信开发者工具，导入 `apps/miniprogram`，上传代码并在公众平台「管理 → 版本管理 → 开发版本」设为体验版（不要发布正式版）。
8. 如果扫码后总进入公众号后台，说明当前登录的是公众号账号：请用注册小程序的邮箱 `2838461487@qq.com` 在无痕窗口登录 `https://mp.weixin.qq.com` 的小程序入口，或在小程序后台确认管理员微信。
