# 架构说明

## 1. 总体结构

```text
微信小程序（原生 TS） ──HTTPS REST──►  Fastify 容器（微信云托管 / 本地 Node 20）
        │                                   │
        └────────WSS /ws（只读推送）────────┤
                                            ├─ MySQL 8（Prisma，权威状态 + 事件日志）
                                            ├─ Redis 7（Pub/Sub、限流、access_token 缓存）
                                            └─ 微信接口（jscode2session、msgSecCheck）
```

- 小程序端只负责渲染与提交用户意图，不保存任何权威状态。
- 后端是唯一权威：成员身份、席位、观战人数、消息审核与广播、事件序号均由服务端计算。
- **写操作走 REST，WebSocket 只做服务端推送与同步**。这样鉴权、幂等、事务和错误码集中在一处，避免在 WS 帧里重复实现一套规则。
- 小程序端与后端各自维护一份品牌配置（`apps/miniprogram/miniprogram/config/brand.ts`、`apps/server/src/config/brand.ts`），避免为少量常量引入跨端构建依赖；合规测试校验两端文案。

## 2. 服务端模块

| 路径 | 职责 |
| --- | --- |
| `src/app.ts` | 依赖装配、Fastify 实例、错误处理、路由注册、WS 挂载、清理任务、优雅关闭 |
| `src/config/env.ts` | 环境变量 Zod 校验；生产环境拒绝开发登录、stub 审核、示例密钥与缺失的基础设施配置 |
| `src/domain/` | 纯领域逻辑：房间状态迁移、权限矩阵、6 位房间号、消息文本规范化 |
| `src/modules/auth/` | 微信 `jscode2session`、开发登录（仅非生产）、JWT 签发与校验 |
| `src/modules/rooms/` | 房间生命周期、成员/观战席位、房间行锁、观战审计、超时清理、同步数据读取 |
| `src/modules/messages/` | 文字/系统消息写入、幂等、分页、限流前置与审核后复核 |
| `src/modules/moderation/` | `ContentModerator` 接口、微信 `msgSecCheck` 适配器、仅开发可用的 stub |
| `src/modules/projections/` | 房间快照与消息视图的白名单投影 |
| `src/realtime/` | 事件日志追加、Redis 发布/订阅、WS Hub、访问撤销 |
| `src/infra/` | Prisma、Redis、限流器 |

## 3. 写路径：房间行锁 + 事件日志

所有改变房间状态的操作都遵循同一模式：

1. 鉴权得到 `userId`（不信任请求体中的任何身份字段）。
2. 校验输入、限流（涉及外部审核时先完成审核）。
3. 开启 MySQL 事务，`SELECT id FROM rooms WHERE id = ? FOR UPDATE` 锁定房间行。
4. 在锁内重新读取成员身份、房间状态、人数/席位/上限。
5. 修改业务表，同时调用 `appendRoomEvent`：
   - `rooms.event_seq = event_seq + 1` 并刷新 `last_activity_at`；
   - 写入 `room_events(room_id, seq, type, audience, data)`。
6. 提交事务后再发布 Redis 事件。发布失败只记录日志，不回滚已提交的数据；客户端可用 `sync` 从事件日志补回。

房间行锁把同一房间内的加入、离开、观战上限、设置修改与消息发送串行化，因此不会出现超卖席位或超过观战上限。不同房间互不阻塞。

### 事件序号

- `seq` 在每个房间内单调递增，无全局顺序要求。
- 客户端记录已应用的最大 `seq`。直播事件 `seq == lastSeq + 1` 时直接应用；`seq <= lastSeq` 丢弃；`seq > lastSeq + 1` 进入同步态并发送 `sync`。
- 服务端补发时按角色过滤 `audience`，最多返回 `WS_SYNC_MAX_EVENTS` 条；超出上限或游标非法时直接返回完整快照。

## 4. Redis 频道与隔离

| 频道 | 订阅条件 | 接收连接 |
| --- | --- | --- |
| `{prefix}:room:{roomId}:public` | 房间内有任意本地连接 | 玩家与观战者 |
| `{prefix}:room:{roomId}:members` | 房间内有本地玩家连接 | 仅玩家连接（`PLAYERS` 事件） |
| `{prefix}:user:{userId}` | 用户有本地连接 | 该用户的连接（`USER` 事件与 `access.revoked` 控制帧） |

- 实例可能因为同房间有玩家连接而订阅 `members` 频道，但分发时按连接角色过滤，观战连接不会收到 `PLAYERS` / `USER` 事件。
- 补发查询同样按角色过滤：观战者只能查询 `audience = ALL`；玩家可以查询 `ALL`、`PLAYERS` 以及 `userId = 自己` 的 `USER` 事件。
- `USER` 事件通过用户频道定向投递，不进入房间公共频道。
- Redis 必须是私有网络访问；`PLAYERS`/`USER` 事件可能包含私有牌局数据，不能暴露给不可信网络。

## 5. WebSocket 生命周期

```text
客户端连接 /ws
  └─ 5 秒内发送首帧 { type: "auth", token, roomId, role, afterSeq? }
       ├─ 校验 JWT → 校验房间有效成员与角色（以数据库为准）
       ├─ 订阅相关 Redis 频道（先订阅，后同步，期间到达的事件按连接缓冲）
       ├─ 发送 hello
       ├─ 有 afterSeq：从事件日志补发 → sync.complete { seq }
       └─ 无 afterSeq / 游标非法 / 补发超限：room.snapshot → sync.complete { seq }
  └─ 在线期间：event 帧；ping/pong；服务端协议层 ping + 应用层 ping 双重保活
```

- Token 不放在 URL 中，避免进入访问日志。
- 服务端发送 `sync.complete` 后才会冲刷同步期间缓冲的实时事件；客户端在收到 `sync.complete` 前只缓存事件，不应用。
- 离开房间、被移出观战或房间解散时，本实例立即撤销本地连接，并通过用户频道通知其他实例关闭对应连接。
- 认证超时、角色不匹配、非成员、游标错误分别使用 4401/4403/4404/4000 等关闭码，客户端遇到策略关闭码不再重连。

## 6. 内容安全

- 文字消息在落库前调用 `ContentModerator.checkText`：
  - 生产环境：`WeChatContentModerator`，使用 `msgSecCheck` v2，`access_token` 缓存在 Redis，失效时刷新一次；
  - `pass` 通过；`risky`、`review` 与 `errcode=87014` 均拒绝；
  - 网络错误、响应缺字段、token 获取失败均按失败关闭返回 503，不落库、不广播。
- 本地/测试使用 `StubContentModerator`，内容包含 `[blocked]` 或 `[拒绝]` 时拒绝。生产环境启动校验强制 `MODERATION_MODE=wechat`，不会误用 stub。
- 审核通过后，事务内会再次校验成员身份与房间状态，防止“审核期间用户已离开/房间已解散”仍发送成功。
- 服务端不记录消息正文；日志只记录房间、用户、事件类型与审核 traceId。

## 7. 可靠性与降级

| 故障 | 行为 |
| --- | --- |
| Redis 发布失败 | 写操作仍成功；日志记录错误；客户端重连/跳号时从 MySQL 事件日志补回 |
| Redis 不可用 | `/readyz` 返回 503；限流器失败关闭返回 503；实时推送不可用 |
| MySQL 不可用 | 写操作失败；`/readyz` 返回 503 |
| 内容安全服务不可用 | 文字消息返回 503，不落库不广播 |
| 实例崩溃 | WS 自动重连并按 `afterSeq` 补发；事件日志保留在 MySQL |
| WAITING 房间超时 | 每分钟清理任务关闭超过空闲时限的房间；加入时也会惰性关闭 |

## 8. 后续扩展点

- **投票（P1）**：新增 `votes`/`vote_records` 与投票服务，沿用房间行锁与 `room_events` 广播；观战者只读查看。
- **语音（P1）**：`voice_files` + COS 私有读 + `mediaCheckAsync`；消息表扩展 `kind=VOICE` 与文件引用，未通过审核不广播。
- **规则引擎（P2–P4）**：`packages` 内的纯 TS 引擎或 `src/games/<game>/`，输入 `GameState + Action`，输出新状态与事件；引擎不依赖 Fastify/Prisma。
- **游戏视图投影**：`toPlayerView(state, userId)` 与 `toSpectatorView(state)` 采用白名单构造；`PLAYERS`/`USER` 事件通过现有频道隔离，观战者只能收到公开投影。
- **文件存储**：语音使用 COS 私有读与短时签名 URL；P0 不需要 COS。
