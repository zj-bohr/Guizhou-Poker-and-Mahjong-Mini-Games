# 偏刀水家庭娱乐（体验版）

熟人房间娱乐微信小程序。当前交付 **P0 基础闭环**：登录、创建/加入房间、6 位房间号、分享卡片、成员实时列表、文字与系统消息、内容安全、只读观战、WebSocket 实时广播与断线补发、观战审计与合规页面。

> 合规提示：偏刀水家庭娱乐（体验版）· 仅供熟人娱乐 · 禁止赌博
>
> 本体验版不接入任何资金相关功能，不做公开匹配大厅、排行榜奖励或真钱交易；不发布正式版。

## 仓库结构

```text
.
├─ apps/
│  ├─ server/                 Node 20 + Fastify 5 + Prisma + MySQL 8 + Redis 7
│  │  ├─ prisma/              schema 与迁移
│  │  ├─ src/                 领域、模块、实时层、基础设施
│  │  ├─ test/                单元测试与集成测试
│  │  ├─ Dockerfile
│  │  └─ .env.example
│  └─ miniprogram/            原生微信小程序 + TypeScript
│     ├─ project.config.json
│     └─ miniprogram/         页面、组件、服务、状态 reducer
├─ docs/                      架构、数据模型、API/WS、状态机、投影与权限、里程碑
├─ deploy/mysql-init/         本地测试库初始化 SQL
├─ docker-compose.yml         MySQL、Redis、后端应用
└─ package.json               npm workspaces
```

文档入口：

- [架构说明](docs/architecture.md)
- [数据模型](docs/data-model.md)
- [API 与 WebSocket 协议](docs/api-and-ws.md)
- [状态机](docs/state-machines.md)
- [权限与视图投影](docs/projections-and-permissions.md)
- [里程碑与验收对照](docs/roadmap.md)

## 环境要求

- Node.js 20+、npm 10+
- Docker 与 Docker Compose（本地 MySQL/Redis；也可使用已有实例）
- 微信开发者工具（调试小程序端）
- 生产/体验版需要：已注册的小程序 AppID/Secret、微信云托管环境、MySQL 8、Redis 7

## 本地运行

### 1. 安装依赖

```bash
npm install
```

### 2. 启动本地 MySQL 与 Redis

```bash
docker compose up -d mysql redis
```

- MySQL：`127.0.0.1:3306`，账号 `pds / pds`，数据库 `pds` 与 `pds_test`（由 `deploy/mysql-init` 初始化）。
- Redis：`127.0.0.1:6379`，本地无密码；测试使用逻辑库 15。

### 3. 配置并启动后端

```bash
cp apps/server/.env.example apps/server/.env
# Windows PowerShell: Copy-Item apps/server/.env.example apps/server/.env
```

按需修改 `apps/server/.env`（本地默认 `AUTH_DEV_LOGIN=true`、`MODERATION_MODE=stub`）。然后：

```bash
npm run db:migrate:deploy -w apps/server
npm run dev:server
```

检查：

```bash
curl http://127.0.0.1:3000/healthz
curl http://127.0.0.1:3000/readyz
```

`/healthz` 应返回应用名“偏刀水家庭娱乐”；`/readyz` 的 `database` 与 `redis` 均应为 `true`。

也可以直接构建并运行完整后端容器：

```bash
docker compose up --build
```

Compose 的 `app` 服务会先执行 `prisma migrate deploy` 再启动 `dist/main.js`；其环境为本地开发模式（开发登录 + stub 审核），不要用于生产。

### 4. 运行小程序端

1. 用微信开发者工具导入目录 `apps/miniprogram`（不是仓库根目录）。
2. `project.config.json` 已预置小程序 AppID `wxaf6d0f1709495df8`（小程序「祁煜对话」；云托管环境所属账号 AppID 为 `wxb38462320970223f`，两者不同）。
3. 后端地址与传输方式见 `apps/miniprogram/miniprogram/config/env.ts`：
   - 默认所有环境（含开发者工具模拟器、预览、体验版）走公网域名 `https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com` / `wss://.../ws` + 真实 `wx.login`，使用已在「开发管理 → 开发设置 → 服务器域名」配置好的合法域名；
   - 如需本机后端联调，把 `USE_LOCAL_BACKEND` 改为 `true`：恢复 `http://127.0.0.1:3000`、`ws://127.0.0.1:3000/ws` 与开发登录。
4. 在开发者工具中用小程序管理员/开发者微信登录，编译后直接在模拟器测试（云端后端、真实微信登录）；也可点「预览」用手机扫码。多账号测试可把其他微信号加为体验成员后使用体验版。
5. 云端后端环境变量 `WX_APPID` / `WX_SECRET` 必须使用小程序 `wxaf6d0f1709495df8` 的凭据（不是公众号凭据），否则 `wx.login` 与 `msgSecCheck` 会失败。

本地开发登录规则：`devUserKey` 仅允许字母、数字、下划线、短横线；同一 key 始终对应同一用户，便于重复测试。生产环境启动校验会拒绝 `AUTH_DEV_LOGIN=true`。

## 测试与质量检查

```bash
# 服务端单元测试（45 个）
npm run test -w apps/server

# 服务端集成测试（19 个，需要本地 MySQL + Redis）
npm run test:integration -w apps/server

# 小程序测试（17 个）
npm run test -w apps/miniprogram

# 类型检查与 ESLint
npm run typecheck
npm run lint
```

集成测试说明：

- 默认连接 `mysql://pds:pds@127.0.0.1:3306/pds_test` 与 `redis://127.0.0.1:6379/15`，不触碰开发库。
- 可通过 `TEST_DATABASE_URL`、`TEST_REDIS_URL` 覆盖；脚本会先执行 `prisma migrate deploy`。
- 覆盖范围：房间生命周期、房间号冲突重试与复用、并发占座/观战上限、观战只读与审计、设置修改、消息审核/幂等/限流/分页、审核期间离开、WebSocket 认证/角色校验/快照/补发/心跳、观战频道隔离、访问撤销、房间解散，以及两个后端实例经 Redis Pub/Sub 的跨进程广播与踢出。

小程序测试覆盖：房间状态 reducer（事件应用、跳号同步、快照过滤、消息合并）、重连退避、时间格式化、品牌文案、页面标题与合规组件引用、UI 禁用词扫描、开发/体验环境开关。

## 环境变量

完整列表见 [`apps/server/.env.example`](apps/server/.env.example)。关键项：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_NAME` | `偏刀水家庭娱乐` | 健康检查与日志中的服务名 |
| `NODE_ENV` | `development` | 生产环境会强制安全校验 |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | 监听地址；云托管要求其他端口时改 `PORT` |
| `RUN_MIGRATIONS_ON_START` | `false` | 容器启动时是否先执行 `prisma migrate deploy`（建议单实例） |
| `DATABASE_URL` | 本地 `pds` | 生产必须显式配置 |
| `REDIS_URL` | 本地 `0` 号库 | 生产必须显式配置；集成测试用 15 号库 |
| `REDIS_PREFIX` | `pds` | Redis 键与频道前缀 |
| `JWT_SECRET` | 本地开发值 | 至少 32 字符；生产禁止示例/默认值 |
| `JWT_TTL_SECONDS` | `7200` | JWT 有效期 |
| `AUTH_DEV_LOGIN` | `false` | 仅非生产可开启；开启后注册 `/auth/dev-login` |
| `WX_APPID` / `WX_SECRET` | 空 | 生产必填；用于登录与内容安全 |
| `MODERATION_MODE` | `stub` | 生产必须为 `wechat`；`stub` 仅本地/测试 |
| `WX_SECCHECK_SCENE` | `2` | `msgSecCheck` 场景值，可按微信要求调整 |
| `ROOM_IDLE_TTL_MINUTES` | `1440` | WAITING 房间空闲关闭时限 |
| `SPECTATOR_DEFAULT_LIMIT` / `SPECTATOR_MAX_LIMIT` | `8` / `32` | 观战默认与最大上限 |
| `MESSAGE_MAX_LENGTH` | `200` | 文字消息最大码点数 |
| `WS_AUTH_TIMEOUT_MS` | `5000` | WebSocket 首帧认证超时 |
| `WS_HEARTBEAT_INTERVAL_MS` / `WS_HEARTBEAT_TIMEOUT_MS` | `20000` / `60000` | 心跳与超时 |
| `WS_SYNC_MAX_EVENTS` | `200` | 单次补发上限，超出改发快照 |

生产环境启动校验（`NODE_ENV=production`）会拒绝：`AUTH_DEV_LOGIN=true`、`MODERATION_MODE=stub`、缺少 `WX_APPID`/`WX_SECRET`、未显式配置 `DATABASE_URL`/`REDIS_URL`、示例 JWT 密钥。

## 部署到微信云托管

本项目按“云托管容器 + 托管/自建 MySQL + Redis”设计，不是微信云开发（不使用云函数/云数据库）。P0 不使用 COS；P1 语音将使用 COS 私有读。

### 当前服务配置（已预置）

- 环境 ID：`prod-d7gm6t0mx89e9edf4`
- 服务名：`express-0yfe`
- 公网域名：`https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com`
- 容器端口：`3000`；Dockerfile：根目录 `Dockerfile`；构建上下文：仓库根目录
- 建议实例数：`1–1`（体验版单实例，避免启动迁移并发）；CPU 0.5 / 内存 1G，可按控制台规格调整
- 健康检查：`/healthz`；就绪检查：`/readyz`

生产环境变量文件：复制 `deploy/cloudrun.env.example` 为 `deploy/.env.production.local`（已被 `.gitignore` 忽略，不提交），填好真实值后可执行：

```bash
npm install --no-save @wxcloud/cli@2.3.3
npx wxcloud login --appId <AppID> --privateKey <CLI密钥>
node scripts/deploy-cloudrun.mjs --dry-run
node scripts/deploy-cloudrun.mjs --yes
```

`CLI密钥` 在云托管控制台「设置 → CLI密钥」由管理员扫码生成；部署脚本不会打印密钥。也可以在控制台绑定 GitHub 仓库 `https://github.com/zj-bohr/Guizhou-Poker-and-Mahjong-Mini-Games.git` 后手动发布。

### 1. 准备基础设施

1. **MySQL 8**：在云托管「MySQL」中开通/使用现有实例，库名 `pds`。新建专用账号（参考 `deploy/cloudrun/mysql-grants.sql`）：
   - 运行时账号 `pds_app`：`SELECT, INSERT, UPDATE, DELETE ON pds.*`；
   - 若使用 `RUN_MIGRATIONS_ON_START=true`，追加 `CREATE, ALTER, DROP, INDEX, REFERENCES`，或另建迁移账号 `pds_migrator` 只用于迁移。
   - 主机填 `%`（仅内网访问时）或云托管所在网段；不要开启公网地址，不要用 root 运行服务。`prisma migrate deploy` 不需要影子数据库。
2. **Redis**：**微信云托管当前不内置 Redis**。有两种方式：
   - 推荐长期方案：用云托管绑定的腾讯云账号在**上海地域**购买云数据库 Redis，然后在云托管控制台「设置 → 私有网络设置 / 资源互联」授权同一 VPC，配置 Redis 内网 IP 到 `REDIS_URL`；
   - 体验版零额外采购方案：在云托管新建一个仅内网访问的 `pds-redis` 服务，上传本仓库 `deploy/redis/`（基于 `redis:7-alpine`），端口 `6379`，实例数 `1–1`，用其内网域名配置 `REDIS_URL=redis://<内网域名>:6379/0`。该容器是临时存储，重启会丢数据，但 P0 的 token 缓存、限流和 Pub/Sub 可由 MySQL 事件日志兜底，适合体验版。
   - 详细控制台路径、MySQL 实例选择与 CLI 步骤见 [微信云托管控制台操作教程](docs/cloudrun-console-tutorial.md)。
3. **云托管服务**：服务 `express-0yfe` 开启公网访问，容器端口 `3000`，健康检查 `/healthz`。

### 2. 构建与部署容器

- 使用仓库根目录作为构建上下文；Dockerfile 位于仓库根目录 `Dockerfile`，云托管源码部署会自动识别。若控制台允许指定 Dockerfile 路径，保持构建上下文为仓库根目录。
- 镜像多阶段构建：构建阶段生成 Prisma Client 与 `dist/`，运行阶段只带生产依赖并以 `node` 用户运行。
- 部署前用生产环境变量执行一次数据库迁移（不要在每个副本启动时并发执行）：

```bash
npm run db:migrate:deploy -w apps/server
```

- 数据库迁移已完成，默认 `RUN_MIGRATIONS_ON_START=false`，容器启动后立刻监听 `/healthz`，避免云托管默认 2 秒健康检查初始延迟把还在跑迁移的容器判为失败。
- 后续 schema 变更需要迁移时，有两种方式：
  - 单独执行一次 `npm run db:migrate:deploy -w apps/server`（或在云托管 Web Shell 执行 `npm run db:migrate:deploy`），保持 `RUN_MIGRATIONS_ON_START=false`；
  - 临时设 `RUN_MIGRATIONS_ON_START=true` 并把云托管「服务设置 → 健康检查初始延迟」调大到 60 秒、实例数设为 1，迁移完成后改回 `false`。
- 如果部署日志出现 `Liveness/Readiness probe failed: dial tcp ...:3000: connect: connection refused`，优先检查启动阶段是否还在执行迁移，或 Node 启动是否报错。

### 3. 生产环境变量

至少配置：

```text
NODE_ENV=production
APP_NAME=偏刀水家庭娱乐
APP_VERSION=0.1.0
PORT=3000
DATABASE_URL=mysql://<user>:<password>@<mysql-host>:3306/pds
REDIS_URL=redis://:<password>@<redis-host>:6379/0
REDIS_PREFIX=pds
JWT_SECRET=<至少 32 字符的随机密钥>
AUTH_DEV_LOGIN=false
WX_APPID=<小程序 AppID>
WX_SECRET=<小程序 AppSecret>
WX_API_BASE=https://api.weixin.qq.com
MODERATION_MODE=wechat
WX_SECCHECK_SCENE=2
```

其余房间/消息/WS 参数按需调整。不要把 `.env` 或密钥打进镜像或提交到仓库。

### 4. WebSocket 长连接确认

- 在云托管服务配置中确认目标环境支持 WebSocket 长连接，并查看平台空闲超时。
- 将 `WS_HEARTBEAT_INTERVAL_MS` 设为明显小于平台空闲超时，`WS_HEARTBEAT_TIMEOUT_MS` 至少为心跳间隔的 2–3 倍。
- 多实例部署时，事件经 Redis Pub/Sub 分发；若平台不支持长连接或会中断连接，需重新评估实时方案，不能假设轮询可替代。

### 5. 小程序端配置与发布体验版

1. 当前小程序 AppID `wxaf6d0f1709495df8` 与云托管环境所属账号（`wxb38462320970223f`）不同，因此使用公网域名模式：`env.ts` 中 `useCloudContainer=false`，并已在小程序后台「开发管理 → 开发设置 → 服务器域名」配置 request 合法域名 `https://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com` 与 socket 合法域名 `wss://express-0yfe-373704-5-1582304032.sh.run.tcloudbase.com`。
2. 云端环境变量 `WX_APPID=wxaf6d0f1709495df8`、`WX_SECRET=<该小程序的 AppSecret>`；不要填成公众号的 AppID/Secret。
3. 如后续把云托管环境迁移到小程序自己的账号下，才可把 `useCloudContainer` 改回 `true` 走私有协议（无需域名）。
4. 在小程序后台「设置 → 功能设置 → 基础库最低版本设置」设为 `2.23.0` 或以上；填写隐私保护指引（登录、昵称/头像（后续）、录音（P1）等）。
5. `apps/miniprogram/project.config.json` 已预置 `wxaf6d0f1709495df8`；用小程序管理员微信登录开发者工具，上传代码并在公众平台设为体验版。
5. 体验版 `envVersion=trial` 不显示开发登录，只走 `wx.login`。
6. 不要把体验版提交为正式版发布（当前范围仅为体验版）。

### 6. 内容安全与隐私

- 生产文字消息走 `msgSecCheck` v2：`access_token` 缓存在 Redis，`risky` / `review` / `87014` 均拒绝，接口异常返回 503 且不落库不广播。请确认云托管出网访问 `api.weixin.qq.com` 正常，并按微信要求处理 IP 白名单或凭据权限。
- 隐私协议页位于 `pages/privacy/privacy`；其中“运营者联系方式”目前为通用表述，提交隐私保护指引前请补充真实联系渠道，并核对实际收集的信息与协议一致。
- 关键页面均显示“偏刀水家庭娱乐（体验版）· 仅供熟人娱乐 · 禁止赌博”；小程序端测试会扫描 UI 文件中的资金/下注类禁用词。

### 7. 上线前冒烟清单

- [ ] `/healthz` 返回应用名；`/readyz` 两项检查为 true。
- [ ] 真实微信账号 `wx.login` 成功，`/me` 正常。
- [ ] 两个账号创建/分享/加入房间，成员实时更新。
- [ ] 发送正常文字消息与命中内容安全规则的消息（拒绝且无广播）。
- [ ] 以 `mode=spectate` 分享进入观战，只读、不占席位、人数上限与关闭观战踢出生效。
- [ ] 断网重连后消息与状态恢复；房主解散后所有连接退出。
- [ ] 云托管实例重启/多实例下 WebSocket 重连正常。
- [ ] 小程序隐私保护指引、基础库最低版本（≥2.23.0）与体验版配置核对完成。

## 合规与安全说明

- 所有页面与分享卡片统一使用“偏刀水家庭娱乐”“偏刀水家庭娱乐 · 熟人房间娱乐”与合规提示；`app.json` 标题与页面标题由测试校验。
- 不提供任何资金相关功能、公开匹配、排行榜奖励或真钱交易；不生成绕过内容安全的代码。
- 服务端权威判定：房间号、席位、观战上限、消息审核与广播全部在服务端完成；观战者所有写操作返回 403/409。
- 观战者永远不接收 `PLAYERS` / `USER` 事件；游戏视图投影（P2 起）必须白名单构造，不泄露手牌与操作候选。
- JWT、openid 不写入日志；Pino 对 `authorization`、`token`、`openid` 等字段脱敏；消息正文不写日志。
- Redis 限流器在 Redis 不可用时失败关闭；内容安全服务不可用时失败关闭。

## 当前限制与下一步

- P0 不包含：玩法投票、语音消息、准备/开始按钮、房主转让、任何麻将/棋牌引擎与对局页面。
- 规则引擎（P2–P4）需要用户提供《贵州麻将与六种棋牌玩法规则》**全文**；当前仅有摘要，不会据摘要臆造细节。
- 房主暂不支持转让，只能解散房间；玩家仅能在 WAITING 状态离开。
- 首次部署前请在有 Docker 守护进程的环境执行 `docker compose up --build`，验证镜像构建与数据库迁移。
- 下一步见 [docs/roadmap.md](docs/roadmap.md)：P1 投票/语音/观战完善 → P2 贵阳捉鸡麻将 → P3 贵州麻将变体 → P4 六种棋牌 → P5 体验版加固。
