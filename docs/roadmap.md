# 里程碑与验收对照

## P0 基础闭环（已实现）

### 交付内容

- 微信登录（`/auth/login` 调 `jscode2session`）与仅非生产可用的开发登录；游客可看大厅，写操作需登录。
- 创建房间、唯一 6 位房间号、分享卡片（`mode=play` / `mode=spectate`）、按房间号加入、退出、房主解散、成员实时列表。
- 观战基础：以观战者身份加入/退出、只读限制、默认允许观战且上限 8 人、房主开关与上限设置、观战列表与人数、`room_spectators` 审计、`mode=spectate` 分享入口。
- 文字消息与系统消息：持久化、分页、`clientMsgId` 幂等、Redis 限流、内容安全（生产 `msgSecCheck`，本地 stub，失败关闭）。
- WebSocket 房间广播、Redis Pub/Sub 跨实例分发、事件日志补发、心跳与重连、访问撤销与房间解散关闭连接。
- 合规文案、隐私协议页、品牌配置、`Dockerfile`、`docker-compose.yml`、Prisma 迁移、README 与架构文档。
- 自动化测试：服务端 45 个单元测试、19 个集成测试（真实 MySQL 8 + Redis + 真实 WebSocket，含双实例跨进程广播）、小程序 17 个测试（reducer、退避、品牌/合规扫描）。

### 代码位置

| 内容 | 位置 |
| --- | --- |
| 服务端入口与装配 | `apps/server/src/main.ts`、`apps/server/src/app.ts` |
| 房间领域与服务 | `apps/server/src/domain/`、`apps/server/src/modules/rooms/` |
| 消息与内容安全 | `apps/server/src/modules/messages/`、`apps/server/src/modules/moderation/` |
| 实时层 | `apps/server/src/realtime/` |
| 投影与权限 | `apps/server/src/modules/projections/`、`apps/server/src/domain/permissions.ts` |
| 数据库迁移 | `apps/server/prisma/migrations/20261227020933_init/` |
| 小程序页面 | `apps/miniprogram/miniprogram/pages/` |
| 小程序组件 | `apps/miniprogram/miniprogram/components/` |
| 小程序状态与协议 | `apps/miniprogram/miniprogram/stores/room.ts`、`services/room-runtime.ts`、`services/ws.ts` |
| 部署 | `Dockerfile`、`docker-compose.yml`、`deploy/mysql-init/` |
| 文档 | `docs/`、`README.md` |

### P0 与原始计划的差异

- 房间设置接口使用 `PUT` 而非 `PATCH`：微信小程序 `wx.request` 的类型与方法支持不含 PATCH，统一用 PUT 更稳妥。
- WebSocket 认证放在首帧 `auth`，不把 token 放在 URL；`/ws` 仍为同一路径。
- 原 P1 中的观战开关、观战上限、分享观战与观战审计提前在 P0 落地，使“只读观战”从第一版起就是完整可验证的安全边界；P1 继续完善观战体验与游戏状态脱敏。
- P0 不包含玩法投票、语音、准备/开始按钮、房主转让与任何对局逻辑；房间页不显示不可用入口。

### P0 验收对照

| 验收项 | 状态 |
| --- | --- |
| 两个账号创建/分享/加入同一房间，房间号唯一，成员列表实时更新 | 已实现并集成测试覆盖 |
| 文字消息实时到达、持久化、分页；审核不通过不广播；重复提交幂等 | 已实现并测试覆盖 |
| 观战者不占玩家席位、只读、上限/开关/列表/退出/分享入口/审计 | 已实现并测试覆盖 |
| 断线重连通过事件日志补发；非法游标退回快照 | 已实现并测试覆盖 |
| 服务端权威判定，客户端不能伪造身份/角色/观战权限 | 已实现并测试覆盖 |
| 品牌标题、分享标题、合规提示、隐私协议页 | 已实现并由合规测试校验 |
| Dockerfile、环境变量示例、迁移、README、云托管部署说明 | 已提供；部署前需在具备 Docker 守护进程的环境执行构建验证 |
| 真实 `wx.login`、真实 `msgSecCheck`、云托管 WebSocket 长连接 | 代码与 mock 测试已提供，上线前需用真实 AppID/Secret/云环境冒烟 |

## P1 玩法投票、语音与观战完善

- 新增 `rule_sets`、`votes`、`vote_records`、`voice_files` 迁移与模块。
- 投票状态机：`PENDING → WAITING_OWNER → APPROVED/REJECTED`，超时 `EXPIRED`；仅 WAITING 房间、房主/玩家发起与投票、仅房主审批、阈值配置化、同房间单进行中投票；观战者只读。
- 语音：录音组件（1–60 秒）、上传 COS、私有读/短时签名、`mediaCheckAsync` 审核、未通过不广播；观战者不可发语音。
- 观战完善：接入游戏状态投影后的脱敏测试、观战审计查询、观战视角断线恢复体验优化。
- 准备/开始对局基础流程与房主转让（如需要）。

## P2 贵阳捉鸡麻将

- 需要用户提供《贵州麻将与六种棋牌玩法规则》全文（当前仅有摘要）。
- 先输出 RuleSet JSON 与表驱动测试用例，再实现纯 TS 引擎：108 张牌、发牌、摸打、碰/杠/胡判定、豆/鸡结算、庄家轮换、流局查叫、事件回放、结算明细。
- `toPlayerView` / `toSpectatorView` 投影与观战脱敏测试；房间 `WAITING → PLAYING → SETTLED` 状态启用。

## P3 贵州麻将变体

- 遵义缺一门/136 张、安顺番数、毕节责任鸡/热炮、铜仁庄家与豆规则、凯里庄家鸡豆联动、六盘水加倍/乌骨鸡/报听、都匀银豆/四季豆/种豆、三丁拐、兴义血流。
- 以 RuleSet 配置 + 独立模块 + 配置开关逐步启用，不把变体差异硬编码进页面或控制器。

## P4 六种棋牌

- 板子炮、怪噜、炸金花、十点半、接龙、二十四点：各自 RuleSet、状态机、操作校验、结算、测试用例与观战视图。
- 复用事件日志、受众隔离、幂等与重连机制；每个玩法至少一个可运行的最小对局流程。

## P5 体验版加固

- 并发房间与清理任务压测、异常恢复演练、Redis/MySQL 故障降级验证。
- 生产内容安全复核（真实 `msgSecCheck`、语音 `mediaCheckAsync`）、隐私协议与合法域名/隐私保护指引核对。
- 云托管多实例、WebSocket 空闲超时、日志与告警、发布与回滚手册。
- 观战权限与脱敏复核、渗透式越权用例（直接调用所有写接口与 WS 角色伪装）。

## 风险与待提供材料

1. **规则全文缺失**：进入 P2/P4 前必须拿到完整规则文档，否则只能依据摘要，容易臆造细节。
2. **真实凭据与云环境**：AppID/Secret、云托管环境、正式域名、MySQL/Redis 实例需由运营者提供；本地开发登录与 stub 审核不能用于生产。
3. **微信云托管 WebSocket**：需确认目标环境的长连接支持与空闲超时，并据此调整 `WS_HEARTBEAT_INTERVAL_MS` / `WS_HEARTBEAT_TIMEOUT_MS`。
4. **内容安全接口可达性**：`msgSecCheck` 依赖 `access_token` 与出网能力；生产需验证出网与必要的 IP 白名单配置。
5. **跨端协议类型**：小程序与服务端各自维护协议类型，P0 以文档与集成测试约束；后续若协议膨胀，可考虑生成共享类型。
6. **Docker 镜像构建验证**：首次部署前需在具备 Docker 守护进程的环境执行 `docker compose up --build`，验证多阶段镜像构建、Prisma 迁移与容器启动。
