# API 与 WebSocket 协议（P0）

## 1. 通用约定

- REST 基础路径：`/api/v1`；健康检查位于根路径 `/healthz`、`/readyz`。
- 认证：`Authorization: Bearer <jwt>`。JWT 有效期默认 7200 秒，payload 只包含 `sub=userId`。
- 请求/响应均为 JSON；错误统一格式：

```json
{
  "error": {
    "code": "ROOM_FULL",
    "message": "房间玩家席位已满",
    "details": {}
  }
}
```

- 所有身份、角色、房间状态均由服务端根据 JWT 与数据库判定；请求体中的 `userId`/`role` 一律忽略。
- 常用错误码：`VALIDATION_ERROR`(400)、`UNAUTHENTICATED`(401)、`FORBIDDEN`(403)、`SPECTATOR_READ_ONLY`(403)、`SPECTATING_DISABLED`(403)、`ROOM_NOT_FOUND`(404)、`ROOM_FULL`(409)、`ROOM_IN_PROGRESS`(409)、`SPECTATOR_FULL`(409)、`ALREADY_MEMBER`(409)、`OWNER_CANNOT_LEAVE`(409)、`ROOM_NOT_WAITING`(409)、`ROOM_CLOSED`(410)、`EMPTY_MESSAGE` / `MESSAGE_TOO_LONG` / `INVALID_MESSAGE_CONTENT` / `CONTENT_REJECTED` / `SPECTATOR_LIMIT_BELOW_CURRENT`(422)、`RATE_LIMITED`(429)、`MODERATION_UNAVAILABLE` / `RATE_LIMITER_UNAVAILABLE`(503)。

## 2. 健康检查

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/healthz` | 存活检查；返回 `{status:"ok", app:"偏刀水家庭娱乐", edition:"体验版", version}` |
| GET | `/readyz` | 就绪检查；检查 MySQL 与 Redis，全部可用返回 200，否则 503，并返回 `checks.database/redis` |

## 3. 认证

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| POST | `/api/v1/auth/login` | `{code}` | 用 `wx.login` 的 code 调 `jscode2session`，按 openid 建/取用户，返回 `{token, expiresIn, user:{id,nickname,avatarUrl}}` |
| POST | `/api/v1/auth/dev-login` | `{devUserKey}` | **仅非生产且 `AUTH_DEV_LOGIN=true` 时注册**；openid 为 `dev:{key}`，用于本地多账号调试 |
| GET | `/api/v1/me` | — | 返回当前用户公开信息 `{user:{id,nickname,avatarUrl}}` |

- `session_key` 不落库、不返回。
- 生产环境配置校验会拒绝 `AUTH_DEV_LOGIN=true` 与缺失的微信凭据。

## 4. 房间

以下接口均需登录。

| 方法 | 路径 | 请求体 / 查询 | 响应 | 说明 |
| --- | --- | --- | --- | --- |
| POST | `/api/v1/rooms` | `{maxPlayers?:2..4, allowSpectators?:boolean, spectatorLimit?:1..32}` | 201 `{room}` | 创建房间；房主占 1 号位；生成唯一 6 位房间号；默认 4 席、允许观战、观战上限 8 |
| POST | `/api/v1/rooms/join` | `{code, mode:"play"\|"spectate"}` | 200 `{room}` | 按房间号原子解析并加入；分享卡片/大厅输入使用此接口 |
| POST | `/api/v1/rooms/:roomId/join` | — | 200 `{room}` | 已知 roomId 时以玩家身份加入（幂等） |
| POST | `/api/v1/rooms/:roomId/spectate` | — | 200 `{room}` | 已知 roomId 时以观战身份加入（幂等） |
| GET | `/api/v1/rooms/:roomId` | — | 200 `{room}` | 按当前用户角色投影的房间快照；非成员 404；已关闭 410 |
| PUT | `/api/v1/rooms/:roomId/settings` | `{allowSpectators?, spectatorLimit?}` | 200 `{room}` | 仅房主、仅 WAITING；小程序 `wx.request` 不支持 PATCH，因此使用 PUT |
| POST | `/api/v1/rooms/:roomId/close` | — | 200 `{roomId, status:"CLOSED"}` | 仅房主、仅 WAITING；关闭后释放房间号；重复调用幂等 |
| POST | `/api/v1/rooms/:roomId/leave` | — | 204 | 玩家（WAITING）与观战者可退出；房主不能直接退出 |
| GET | `/api/v1/rooms/:roomId/spectators` | — | 200 `{spectators, count, limit, allowed}` | 仅房间有效成员可读 |

### 加入规则

- 同一用户在同一房间只能有一个有效身份（房主/玩家/观战者）。
- 以相同身份重复加入是幂等的，不产生新事件。
- 已是其他身份时返回 409 `ALREADY_MEMBER`，提示先离开再切换身份。
- 玩家加入要求房间处于 `WAITING` 且玩家席位未满；否则返回 `ROOM_IN_PROGRESS` 或 `ROOM_FULL`。
- 观战加入要求房间未关闭、`allowSpectators=true` 且有效观战人数小于 `spectatorLimit`；否则返回 `SPECTATING_DISABLED` / `SPECTATOR_FULL` / `ROOM_CLOSED`。
- 通过 `/rooms/join` 按房间号加入时，房间不存在/已关闭统一返回 404 `ROOM_NOT_FOUND`，减少枚举信息泄露。
- 玩家离开后重新加入会获得当前最小空闲座位号。

### 房间设置规则

- 只有房主可调用，且仅 `WAITING` 状态可修改。
- `spectatorLimit` 范围 1–32（受 `SPECTATOR_MAX_LIMIT` 约束）；开启观战时若低于当前有效观战人数，返回 422 `SPECTATOR_LIMIT_BELOW_CURRENT`。
- 将 `allowSpectators` 改为 `false` 时，现有观战者会被移除（写 `REMOVED` 审计）、收到 `access.revoked` 并被断开连接；之后观战加入会被拒绝并写 `REJECTED` 审计。
- 设置变化会写 `room.updated` 事件和一条系统消息。

### 房间快照（`room`）

```json
{
  "id": "uuid",
  "code": "123456",
  "status": "WAITING",
  "ownerId": "uuid",
  "maxPlayers": 4,
  "allowSpectators": true,
  "spectatorLimit": 8,
  "eventSeq": 12,
  "lastActivityAt": "2026-01-01T10:00:00.000Z",
  "createdAt": "2026-01-01T09:00:00.000Z",
  "viewer": { "userId": "uuid", "role": "OWNER", "seatNo": 1 },
  "capabilities": {
    "canSendText": true,
    "canManageRoom": true,
    "canCloseRoom": true,
    "canLeave": false,
    "canShare": true,
    "canVote": false,
    "canStartGame": false,
    "canSendVoice": false,
    "canApproveVote": false
  },
  "members": [
    { "userId": "uuid", "nickname": "玩家-owner", "avatarUrl": null, "role": "OWNER", "seatNo": 1, "isReady": false, "joinedAt": "..." }
  ],
  "spectators": [
    { "userId": "uuid", "nickname": "玩家-carol", "avatarUrl": null, "joinedAt": "..." }
  ],
  "spectatorCount": 1
}
```

- 快照采用白名单构造，不包含 openid、token、内部审计字段或未公开数据。
- 观战者的 `capabilities` 仅 `canLeave=true`，其余全部为 false。
- `capabilities` 仅用于界面展示，每个写接口都会在服务端重新校验权限。

## 5. 消息

| 方法 | 路径 | 请求 / 查询 | 响应 | 说明 |
| --- | --- | --- | --- | --- |
| GET | `/api/v1/rooms/:roomId/messages` | `?limit=1..100&beforeSeq=正整数` | 200 `{messages, nextBeforeSeq}` | 返回时间线（含系统消息），按 `seq` 升序；`nextBeforeSeq=null` 表示没有更早消息 |
| POST | `/api/v1/rooms/:roomId/messages/text` | `{content, clientMsgId}` | 201 `{message}` | 房主/玩家可发送；观战者 403 `SPECTATOR_READ_ONLY`；非成员 404 |

- `content`：去首尾空白，1–200 个 Unicode 码点，拒绝除换行外的控制字符；`clientMsgId`：`[A-Za-z0-9_-]{8,64}`。
- 幂等：同一 `(roomId, senderId, clientMsgId)` 已存在时直接返回原消息，不重复审核、不重复写事件、不重复广播。
- 顺序：参数校验 → 成员/身份预检 → 幂等预检 → Redis 限流 → 内容安全审核 → 事务（房间行锁、重新校验成员与状态、再次幂等检查、写消息与事件）→ 提交后发布事件。
- 审核不通过返回 422 `CONTENT_REJECTED`，不落库、不广播；审核服务异常返回 503 `MODERATION_UNAVAILABLE`。
- 系统消息由加入、离开、观战、设置变化在业务事务内写入，`kind="SYSTEM"`、`sender=null`。

消息视图：

```json
{
  "id": "uuid",
  "seq": 13,
  "kind": "TEXT",
  "sender": { "userId": "uuid", "nickname": "玩家-bob" },
  "content": "大家好",
  "createdAt": "2026-01-01T10:01:00.000Z"
}
```

## 6. WebSocket

### 连接与认证

- 地址：`wss://<host>/ws`（本地 `ws://127.0.0.1:3000/ws`）。**URL 不携带 token**。
- 连接后 `WS_AUTH_TIMEOUT_MS`（默认 5000ms）内发送首帧：

```json
{ "type": "auth", "token": "<jwt>", "roomId": "<roomId>", "role": "player", "afterSeq": 12 }
```

- `role` 只能是 `player` 或 `spectator`，必须与服务端判定的成员身份一致：房主/玩家对应 `player`，观战者对应 `spectator`。
- `afterSeq` 可省略；省略时服务端发送完整快照。
- 认证失败会先发送 `error` 帧，再以对应关闭码断开。

### 服务端帧

| `type` | 负载 | 说明 |
| --- | --- | --- |
| `hello` | `{roomId, role, serverTime}` | 认证通过、频道订阅完成后发送 |
| `room.snapshot` | `{snapshot}` | 完整快照；`snapshot.eventSeq` 为基准序号 |
| `event` | `{event}` | 房间事件信封（见下） |
| `sync.complete` | `{seq}` | 本次同步结束，客户端将已应用序号推进到 `seq` |
| `pong` | `{nonce?}` | 对 `ping` 的响应 |
| `error` | `{error:{code,message}}` | 非致命错误（如 `SYNC_FAILED`）或关闭前的错误说明 |
| `access.revoked` | `{roomId, reason}` | 成员资格被撤销（`LEFT` / `SPECTATOR_DISABLED` / `ROOM_CLOSED`），随后断开 |

事件信封：

```json
{
  "v": 1,
  "roomId": "uuid",
  "seq": 14,
  "type": "message.created",
  "audience": "ALL",
  "ts": "2026-01-01T10:02:00.000Z",
  "data": { "message": { "id": "uuid", "seq": 14, "kind": "TEXT", "sender": {}, "content": "你好", "createdAt": "..." } }
}
```

P0 事件类型与 `data`：

| `type` | `audience` | `data` |
| --- | --- | --- |
| `room.created` | ALL | `{ownerId}`（仅事件日志，通常无在线订阅者） |
| `room.updated` | ALL | `{allowSpectators, spectatorLimit}` |
| `member.joined` | ALL | `{member:{userId,nickname,avatarUrl,role,seatNo,isReady,joinedAt}}` |
| `member.left` | ALL | `{userId, role, seatNo}` |
| `message.created` | ALL | `{message}`（文字或系统消息） |
| `room.closed` | ALL | `{closedAt}` |

`PLAYERS` 与 `USER` 频道/事件已在协议与 Hub 中实现并测试，P0 业务暂不产生此类事件，预留给 P1/P2 的投票与私有牌局数据。

### 客户端帧

| `type` | 负载 | 说明 |
| --- | --- | --- |
| `auth` | `{token, roomId, role, afterSeq?}` | 必须为首帧 |
| `ping` | `{nonce?}` | 应用层心跳；服务端回 `pong` |
| `sync` | `{afterSeq}` | 请求补发 `seq > afterSeq` 的事件；同步进行中重复请求会被忽略 |

### 同步与重连

1. 客户端连接前记录本地 `lastSeq`（首次进入用 REST 快照的 `eventSeq`）。
2. 认证时携带 `afterSeq=lastSeq`。服务端校验游标与补发数量（默认最多 200 条）：
   - 合法：按角色过滤后补发事件，再发 `sync.complete {seq=当前房间序号}`；
   - 非法、超过上限或无 `afterSeq`：发 `room.snapshot`，再发 `sync.complete`。
3. 客户端在 `sync.complete` 前只缓存事件；收到后按序应用，再将 `lastSeq` 推进到 `seq`（包括只发生私有事件、观战者看不到事件的情况）。
4. 在线时若收到 `seq > lastSeq + 1` 的事件：客户端进入同步态、缓存该事件并发送 `sync {afterSeq:lastSeq}`；服务端在同步期间缓冲新事件，同步完成后再冲刷。
5. 心跳：客户端每 20 秒发送 `ping` 并期望 60 秒内有 `pong`；服务端同时发送协议层 ping，并检查连接活跃时间。超时主动断开，客户端按 1s→2s→4s→8s→15s（带 20% 抖动）退避重连。
6. 客户端遇到关闭码 4401/4403/4404/4000 或收到 `access.revoked` 后不再重连，由页面提示并返回大厅。

### 关闭码

| 码 | 含义 |
| --- | --- |
| 4401 | 未认证 / token 无效 / 认证超时 |
| 4403 | 角色不匹配，或访问被撤销（主动离开、观战被关闭） |
| 4404 | 房间不存在、已关闭或不是有效成员 |
| 4000 | 房间已解散（先发送 `room.closed` 事件） |
| 1011 | 服务端内部或实时服务暂不可用 |
| 3001 | 客户端心跳超时主动关闭（会触发重连） |

### 限制

- 单帧上限 `WS_MAX_PAYLOAD_BYTES`（默认 4096 字节）；仅接受上述客户端帧，未知帧返回 `error`。
- 发送缓冲超过 64KB 的慢连接会被服务端断开，由客户端重连后通过 `sync` 补回。
- 连接只读：客户端不能通过 WebSocket 发送消息或执行房间操作，所有写操作走 REST。
