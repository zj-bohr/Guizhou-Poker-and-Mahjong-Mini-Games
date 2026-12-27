# 数据模型

数据库：MySQL 8（`utf8mb4`），ORM：Prisma，迁移目录：`apps/server/prisma/migrations/`。当前 P0 迁移为 `20261227020933_init`。

## 1. P0 表

### users

| 字段 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| id | CHAR(36) | 主键，UUID |
| openid | VARCHAR(128) | 唯一；仅服务端使用，不下发、不写日志 |
| nickname | VARCHAR(64) | 默认“玩家+4 位随机数”；开发登录为“玩家-{key}” |
| avatar_url | VARCHAR(512) | 可空；P0 不提供头像上传 |
| created_at / updated_at | DATETIME(3) | UTC |

### rooms

| 字段 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| id | CHAR(36) | 主键，UUID |
| code | CHAR(6) | 创建时的 6 位房间号 |
| active_code | CHAR(6) | **可空唯一**；创建时等于 code，关闭时置 NULL 释放房间号 |
| owner_id | CHAR(36) | 房主用户 id |
| status | ENUM | `WAITING` / `PLAYING` / `SETTLED` / `CLOSED`；P0 只使用 WAITING、CLOSED |
| max_players | INT | 2–4，默认 4 |
| allow_spectators | BOOL | 默认 true |
| spectator_limit | INT | 1–32，默认 8 |
| event_seq | INT | 房间事件序号，初始 0；由行锁事务递增 |
| last_activity_at | DATETIME(3) | 最近一次房间事件时间，用于空闲清理 |
| closed_at | DATETIME(3) | 可空 |
| created_at / updated_at | DATETIME(3) | UTC |

索引：`(status, last_activity_at)`；`active_code` 唯一索引保证并发建房时房间号不冲突。

### room_members

**成员关系的唯一真相表**：有效成员 = `left_at IS NULL`。

| 字段 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| room_id | CHAR(36) | 复合主键之一 |
| user_id | CHAR(36) | 复合主键之一；同一用户在同一房间只保留一行 |
| role | ENUM | `OWNER` / `PLAYER` / `SPECTATOR` |
| seat_no | INT | 可空；房主占 1 号位，玩家占 1..max_players 的空闲最小号；观战者为 NULL |
| is_ready | BOOL | P0 保留字段，暂未开放准备操作 |
| joined_at | DATETIME(3) | 最近一次加入时间 |
| left_at | DATETIME(3) | 可空；离开时写入，同时清空 seat_no、重置 is_ready |

约束：主键 `(room_id, user_id)`；唯一索引 `(room_id, seat_no)`（MySQL 允许唯一索引中存在多行 NULL，因此多个观战者与离开后的空座位不冲突）。重新加入复用同一行并重置加入时间。

### room_spectators

**观战审计表，不是成员真相表**。当前有效观战者仍以 `room_members.role = SPECTATOR AND left_at IS NULL` 为准。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | CHAR(36) | 主键 |
| room_id | CHAR(36) | 房间 |
| user_id | CHAR(36) | 用户 |
| action | ENUM | `JOINED` / `LEFT` / `REMOVED` / `REJECTED` / `CAP_REACHED` |
| reason | VARCHAR(64) | 可空，如 `DISABLED`、`LIMIT`、`ROOM_CLOSED` |
| created_at | DATETIME(3) | 发生时间 |

- 加入成功写 `JOINED`；主动离开写 `LEFT`；房主关闭观战写 `REMOVED`（`DISABLED`）。
- 观战被关闭拒绝写 `REJECTED`（`DISABLED` / `ROOM_CLOSED`）；人数已满写 `CAP_REACHED`（`LIMIT`）。
- 被拒绝的审计在事务外单独写入，确保拒绝结果本身不会因事务回滚而丢失。

### room_events

房间级事件日志，是 WebSocket 补发的唯一数据源。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | CHAR(36) | 主键 |
| room_id | CHAR(36) | 房间 |
| seq | INT | 房间内单调递增；唯一 `(room_id, seq)` |
| type | VARCHAR(64) | `room.created`、`member.joined`、`member.left`、`room.updated`、`message.created`、`room.closed` 等 |
| audience | ENUM | `ALL` / `PLAYERS` / `USER` |
| user_id | CHAR(36) | 可空；`USER` 事件必填，表示定向接收人 |
| data | JSON | 已按受众构造的事件负载 |
| created_at | DATETIME(3) | 事件时间 |

索引：唯一 `(room_id, seq)`，普通 `(room_id, audience, seq)`。

### messages

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | CHAR(36) | 主键 |
| room_id | CHAR(36) | 房间 |
| seq | INT | 等于对应的 `message.created` 事件序号；唯一 `(room_id, seq)` |
| kind | ENUM | `TEXT` / `SYSTEM` |
| sender_id | CHAR(36) | 可空；系统消息为 NULL |
| content | TEXT | 已通过内容安全检测的文字或服务端生成的系统提示 |
| client_msg_id | VARCHAR(64) | 可空；文字消息幂等键，唯一 `(room_id, sender_id, client_msg_id)` |
| created_at | DATETIME(3) | 发送时间 |

- 审核不通过或审核服务异常的消息不会写入此表。
- 系统消息与文字消息共用同一时间线，保证重连后分页能拿到完整上下文。
- 语音消息在 P1 通过迁移增加 `kind=VOICE`、文件引用、时长等字段。

## 2. 后续迁移表（字段设计先行）

### rule_sets（P1）

`id`、`game_key`、`variant_key`、`version`、`name`、`config` JSON（RuleSet）、`enabled`、`created_at`；唯一 `(game_key, variant_key, version)`。房间在 P1 增加 `rule_set_id`、`rule_set_version`。

### votes（P1）

`id`、`room_id`、`initiator_id`、`category`（MAHJONG/CARD）、`game_key`、`variant_key`、`rule_set_id?`、`status`（PENDING/WAITING_OWNER/APPROVED/REJECTED/EXPIRED）、`deadline_at`、`approval_threshold`、`owner_decided_by?`、`owner_decided_at?`、`created_at`、`updated_at`；索引 `(room_id, status)`。同一房间同时只允许一个进行中投票，由房间行锁 + 查询保证。

### vote_records（P1）

`id`、`vote_id`、`user_id`、`choice`、`created_at`；唯一 `(vote_id, user_id)`。

### voice_files（P1）

`id`、`room_id`、`uploader_id`、`cos_key`、`duration_ms`、`size_bytes`、`mime`、`status`（UPLOADED/CHECKING/APPROVED/REJECTED）、`media_check_trace_id?`、`created_at`；唯一 `cos_key`。消息表增加 `voice_file_id`、`duration_ms`。

### game_sessions（P2+）

`id`、`room_id`、`game_key`、`variant_key`、`rule_set_id`、`rule_set_version`、`seed`、`status`（CREATED/PLAYING/SETTLED/ABORTED）、`round_no`、`dealer_id?`、`state` JSON、`state_version`、`created_at`、`ended_at?`。随机种子可复现，便于回放与测试。

### game_events（P2+）

`id`、`session_id`、`seq`、`type`、`audience`、`user_id?`、`data` JSON、`created_at`；唯一 `(session_id, seq)`。保存规则引擎事件用于回放；房间级推送镜像写入 `room_events`，复用现有 `seq` 同步机制。

### settlements（P2+）

`id`、`session_id`、`room_id`、`round_no`、`summary` JSON、`visibility`、`created_at`。结算明细只在公开后进入观战视图。

## 3. 关键约束与一致性

- **房间号唯一性**：`active_code` 唯一索引 + 建房冲突重试（最多 12 次）。关闭后释放房间号，允许复用。
- **并发席位/观战上限**：所有相关写入先锁 `rooms` 行，再统计有效成员数并插入/更新；集成测试覆盖并发加入。
- **事件序号一致性**：`appendRoomEvent` 在同一事务内递增 `rooms.event_seq` 并写入事件行；事务提交后才发布 Redis。
- **观战人数**：按有效成员（`room_members`）统计，不按在线连接数；断线不自动退出观战。
- **成员删除**：P0 不做物理删除，离开写 `left_at`；房间关闭保留成员与审计记录。
- **清理**：WAITING 房间超过 `ROOM_IDLE_TTL_MINUTES` 无活动时由清理任务关闭；加入时也会惰性关闭。P0 未实现已关闭房间的物理清理任务，后续可按保留策略清理 `room_events`/`messages`。

## 4. 迁移命令

```bash
# 开发：修改 schema 后生成迁移并应用
npm run db:migrate -w apps/server -- --name <migration_name>

# 部署：只应用已有迁移
npm run db:migrate:deploy -w apps/server
```

测试库 `pds_test` 由集成测试脚本自动执行 `prisma migrate deploy`。
