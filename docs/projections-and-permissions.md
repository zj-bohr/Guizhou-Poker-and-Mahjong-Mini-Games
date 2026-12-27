# 权限与视图投影

## 1. 角色与能力

服务端判定角色时只信任数据库 `room_members` 中的有效记录（`left_at IS NULL`），不信任客户端声明的角色。

| 能力 | 房主 OWNER | 玩家 PLAYER | 观战者 SPECTATOR |
| --- | --- | --- | --- |
| 查看房间快照、成员、观战列表、消息 | 是 | 是 | 是 |
| 发送文字消息 | 是 | 是 | 否，403 `SPECTATOR_READ_ONLY` |
| 修改观战设置 / 解散房间 | 是 | 否，403 | 否，403 |
| 主动离开房间 | 否，只能解散 | WAITING 可离开 | 任意未关闭状态可离开 |
| 接收 `ALL` 事件 | 是 | 是 | 是 |
| 接收 `PLAYERS` 事件 | 是 | 是 | **否** |
| 接收 `USER` 事件 | 仅发给自己的 | 仅发给自己的 | 仅发给自己的（P0 业务无此类事件） |
| 准备、开始、出牌、碰杠胡、投票、审批、发语音（P1+） | 按规则 | 按规则 | **全部拒绝** |

`room.capabilities` 是服务端按角色生成给界面使用的展示提示（P0 中 `canVote`、`canStartGame`、`canSendVoice`、`canApproveVote` 恒为 false）。每个写接口独立调用权限校验，即使客户端伪造能力字段也无法绕过。

WebSocket 角色映射：`OWNER`/`PLAYER → player`，`SPECTATOR → spectator`。认证时若请求角色与数据库身份不符，直接以 4403 关闭。

## 2. 房间快照投影（P0 已实现）

实现：`apps/server/src/modules/projections/room.ts` 的 `toRoomSnapshot`。所有 REST 快照与 WS 快照都走这一出口。

**白名单构造**：只逐个拷贝允许字段，绝不 `...spread` 数据库对象。输出字段固定为：

- 房间：`id`、`code`、`status`、`ownerId`、`maxPlayers`、`allowSpectators`、`spectatorLimit`、`eventSeq`、`lastActivityAt`、`createdAt`；
- 查看者：`viewer.{userId, role, seatNo}`、`capabilities`；
- 玩家：`members[].{userId, nickname, avatarUrl, role, seatNo, isReady, joinedAt}`；
- 观战者：`spectators[].{userId, nickname, avatarUrl, joinedAt}`、`spectatorCount`。

永不进入快照的内容：`openid`、`session_key`、JWT、`activeCode` 与内部房间号状态、`leftAt`、审核结果/traceId、观战审计明细、内部计数或错误堆栈。单元测试用带哨兵私有字段的输入验证输出不包含 `openid-*`、`session-*`、`internal-sentinel` 等值。

**观战者能力强制**：即使后续 `capabilitiesFor` 扩展，投影中对 `SPECTATOR` 仍显式将发送、管理、解散、分享、投票、开始、语音、审批全部置为 false，只保留 `canLeave=true`。

## 3. 事件受众与频道隔离

| `audience` | 存储 | Redis 频道 | 可接收连接 |
| --- | --- | --- | --- |
| `ALL` | `room_events` | `{prefix}:room:{id}:public` | 玩家与观战者 |
| `PLAYERS` | `room_events` | `{prefix}:room:{id}:members` | 仅 `role=player` 的连接 |
| `USER` | `room_events(user_id=...)` | `{prefix}:user:{userId}` | 仅目标用户且属于该房间的连接 |

- 观战连接只收到 `ALL` 事件；即使同房间存在玩家连接导致实例订阅了 `members` 频道，Hub 分发时仍按连接角色过滤。
- 事件补发（`getSyncData`）使用相同的受众过滤：观战者只查询 `ALL`；玩家查询 `ALL`、`PLAYERS` 与 `userId=自己` 的 `USER` 事件。
- 撤销连接使用 `access.revoked` 控制帧，经用户频道跨实例广播；本实例同时直接撤销，避免依赖 Redis 往返。
- 集成测试通过合成 `PLAYERS`/`USER` 事件验证观战连接收不到，而玩家/目标用户能收到。

## 4. 游戏视图投影（P2 实现，接口先行约定）

P0 没有牌局状态；P2 起每个玩法必须实现以下两个纯函数，并只通过它们向客户端输出游戏状态：

```ts
toPlayerView(state: GameState, userId: string): PlayerGameView
toSpectatorView(state: GameState): SpectatorGameView
```

### 4.1 通用规则

- 两个函数都采用**白名单构造**，先创建新对象再逐字段赋值；禁止对引擎状态做 `JSON.parse(JSON.stringify(state))` 后删除私有字段。
- 客户端永远拿不到其他玩家的手牌、牌堆/牌墙的未公开部分、其他玩家的合法操作候选、服务端随机种子（对局结束后可按需公开用于回放校验）、未公开的结算明细。
- `toPlayerView` 只包含：自己的手牌/操作候选；其他玩家的公开信息（昵称、座位、手牌数量、副露、公开分数、状态）；公共牌桌、公开事件与已公开结算。
- `toSpectatorView` 只包含公开信息：牌桌、牌河/出牌、副露、公开分数、当前玩家、剩余牌数、局数、公开事件、已公开结算。不得包含任何玩家的手牌内容、手牌排序、操作候选、可碰/可杠/可胡提示。
- 合法操作候选只下发给当前行动玩家；其他玩家与观战者不收到。
- 事件与快照使用同一套受众分类：公开状态更新 `ALL`；仅玩家可见的牌局信息 `PLAYERS`；仅某玩家可见的私有视图 `USER`。

### 4.2 贵州麻将（P2）

| 内容 | `toPlayerView` | `toSpectatorView` |
| --- | --- | --- |
| 自己的手牌 | 完整牌面与张数 | 不适用（观战者没有自己的手牌） |
| 其他玩家手牌 | 仅手牌数量/牌背 | 仅手牌数量/牌背 |
| 牌墙剩余张数 | 公开 | 公开 |
| 牌河（弃牌） | 公开 | 公开 |
| 副露（碰/杠） | 公开 | 公开 |
| 自己的合法操作（出牌、碰、杠、胡等） | 下发 | 不下发 |
| 其他玩家的可操作候选 | 不下发 | 不下发 |
| 分数、庄家、局数、鸡/豆公开计数 | 公开部分 | 公开部分 |
| 听牌/查叫明细 | 自己的听牌信息可见；他人未公开信息不下发 | 仅在规则规定公开或结算公开后可见 |
| 未公开结算明细 | 不下发 | 不下发 |

### 4.3 棋牌（P4）

- 板子炮、怪噜、炸金花、接龙、二十四点：观战视图只含公开桌面（已出牌/已亮牌、公共牌、公开操作、公开分数、公开剩余张数），不包含任何玩家手牌、暗牌、秘密队友身份（规则未公开前）、可操作候选与未公开结算。
- 炸金花“比牌”结果按规则只在公开时进入 `ALL` 事件；比牌前的暗牌只进入对应玩家的 `USER` 视图。
- 十点半、二十四点的玩家答题/要牌操作只下发给当前玩家；观战者只能看到公开进度与结果。
- 每个玩法必须提供“带哨兵私有字段的状态 → 投影结果”测试，断言输出 JSON 不包含私有字段名或哨兵值。

## 5. 客户端约束

- 小程序端仅使用服务端下发的 `capabilities` 控制按钮显隐；不把前端校验当作安全边界。
- 观战页没有消息输入框，不展示分享入口；但即使绕过界面直接调用 REST/WS，服务端仍会拒绝。
- 客户端 reducer 在 `sync.complete` 前只缓存事件，避免把补发事件误判为乱序；收到 `access.revoked` 后停止重连并返回大厅。
- 日志与错误响应不包含消息正文、openid、token；生产日志通过 Pino 脱敏配置隐藏 `authorization`、`token`、`openid` 等字段。

## 6. 验证清单

- [x] 观战者调用发文字、改设置、解散、以玩家身份加入均返回 403/409。
- [x] 观战上限与玩家席位在并发加入下不超限。
- [x] 观战者快照不包含 `openid`、`session_key`、审计字段与内部字段。
- [x] 合成 `PLAYERS`/`USER` 事件不会到达观战连接；玩家连接正常收到。
- [x] 关闭观战开关后现有观战者被移除、写审计、收到 `access.revoked` 并断开。
- [x] 离开/被移除后旧连接不能再收到房间事件。
- [x] 断线重连按 `afterSeq` 补发，非法游标退回快照。
- [ ] 游戏视图投影（P2/P4 随各玩法实现并测试）。
