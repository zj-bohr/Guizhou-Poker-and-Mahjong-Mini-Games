# 状态机

## 1. 房间状态机

```text
WAITING ──(P2 起：开始对局)──► PLAYING ──(结算)──► SETTLED
   │                              │                   │
   │                              │                   ├─(下一局)──► PLAYING
   │                              │                   └─(回到等待)─► WAITING
   └──────────────(解散 / 空闲超时)──────────────► CLOSED ◄──────────┘
```

| 迁移 | 触发 | P0 是否开放 |
| --- | --- | --- |
| `WAITING → PLAYING` | 房主开始对局（P2+，需满足准备/人数/RuleSet 条件） | 否 |
| `WAITING → CLOSED` | 房主解散；WAITING 超过 `ROOM_IDLE_TTL_MINUTES` 无活动 | 是 |
| `PLAYING → SETTLED` | 规则引擎结算（P2+） | 否 |
| `SETTLED → WAITING` | 下一局前回到等待（P2+） | 否 |
| `SETTLED → PLAYING` | 连续下一局（P2+） | 否 |
| `PLAYING / SETTLED → CLOSED` | 后续里程碑定义异常终止策略 | 否 |
| `CLOSED → *` | 终态，不可恢复 | — |

实现位置：`apps/server/src/domain/room-state.ts`（迁移表与 `isRoomExpired`）、`room-service.ts`（P0 只暴露解散与超时关闭）。P0 服务端在关闭房间时还会清空 `active_code`，使房间号可复用。

### 房间内操作与状态

| 操作 | WAITING | PLAYING（未来） | SETTLED（未来） | CLOSED |
| --- | --- | --- | --- | --- |
| 玩家加入 | 允许（有空位） | 拒绝 `ROOM_IN_PROGRESS` | 拒绝 | 404/410 |
| 观战加入 | 允许（开关开启且未满） | 允许（同左） | 允许（同左） | 拒绝 |
| 发送文字 | 允许（房主/玩家） | 允许（房主/玩家） | 允许（房主/玩家） | 拒绝 |
| 修改观战设置 | 允许（仅房主） | 拒绝 `ROOM_NOT_WAITING` | 拒绝 | 拒绝 |
| 玩家离开 | 允许 | 拒绝 `CANNOT_LEAVE_DURING_GAME` | 按后续规则 | 拒绝 |
| 观战离开 | 允许 | 允许 | 允许 | 拒绝 |
| 房主解散 | 允许 | P0 拒绝；后续定义 | P0 拒绝 | 幂等返回关闭 |
| 发起玩法投票（P1） | 允许（房主/玩家） | 拒绝 | 拒绝 | 拒绝 |

### 空闲清理

- 每次房间事件都会刷新 `last_activity_at`。
- 清理任务按 `ROOM_CLEANUP_INTERVAL_SECONDS` 周期查找 `status=WAITING AND last_activity_at <= now - TTL` 的房间，逐个加锁后再次确认并关闭，写 `room.closed` 事件。
- 加入房间时也会检查过期：过期则在同一事务内关闭、提交事件，然后按入口返回 404（按房间号）或 410（按 roomId）。

## 2. 成员与观战生命周期

```text
（无成员记录）
     │ 首次以玩家/观战者加入
     ▼
有效成员（left_at IS NULL）
     ├─ 玩家/房主：role ∈ {OWNER, PLAYER}，占用 seat_no
     └─ 观战者：role = SPECTATOR，seat_no = NULL，不占玩家席位
     │
     ├─ 主动离开（玩家仅 WAITING；观战任意未关闭状态）──► left_at 写入，座位释放；观战写 LEFT 审计
     ├─ 房主关闭观战（仅观战者）──────────────────────► left_at 写入；写 REMOVED(DISABLED) 审计；定向撤销连接
     └─ 房间解散/超时 ──────────────────────────────► 房间 CLOSED；连接收到 room.closed 后关闭
```

- 同一 `(room_id, user_id)` 只有一行；离开后重新加入复用该行，重置 `joined_at`，玩家重新分配最小空闲座位。
- 断线不等于离开：有效成员与观战人数按数据库成员记录统计，不按 WebSocket 连接数统计。
- 观战被拒绝不创建成员记录，只写 `REJECTED` 或 `CAP_REACHED` 审计。
- 观战人数上限、允许观战开关只在房主修改时变化；并发加入通过房间行锁串行校验，不会超限。

## 3. 玩法更改投票（P1 设计）

```text
PENDING ──(达到阈值，提交房主)──► WAITING_OWNER ──(房主同意)──► APPROVED
   │                                  │
   ├─(超时)──► EXPIRED                ├─(房主拒绝)──► REJECTED
   └─(发起人撤回/房间关闭，待定)       └─(超时)──► EXPIRED
```

- 仅 `WAITING` 房间可发起；房主或玩家成员可发起与投票；观战者只能只读查看；仅房主可审批。
- 同一房间同一时间只允许一个进行中的投票（状态为 `PENDING` 或 `WAITING_OWNER`），由房间行锁内查询保证。
- 流程：选择大类“麻将/棋牌” → 选择具体玩法 → 生成投票 → 玩家投票 → 达到配置阈值 → 房主审批 → 同意后更新房间 `rule_set_id` 并广播；拒绝或超时则失败。
- 审批通过只更新 RuleSet，不直接开始对局；发起、投票、审批、过期都会写 `room_events` 与系统消息。
- 投票状态、选项、票数、截止时间、发起人、审批结果全部由服务端记录。

## 4. 对局会话（P2+ 设计）

- 每个 RuleSet 独立引擎：纯函数 `apply(state, action) → { state, events }`；服务端生成可复现随机种子并校验回合、权限、合法操作。
- 会话状态：`CREATED → PLAYING → SETTLED`，异常时可 `ABORTED`；每局结束写 `settlements`。
- 引擎事件写入 `game_events(session_id, seq, ...)` 用于回放；面向房间的公开/私有投影写入 `room_events` 复用现有 `seq` 同步。
- 事件按受众划分：公开牌桌/公开事件 `ALL`；仅玩家可见的牌局事件 `PLAYERS`；仅某玩家可见的手牌与操作候选 `USER`。观战者只订阅/接收 `ALL`，并由 `toSpectatorView` 白名单投影。
- 麻将与六种棋牌的 RuleSet JSON、状态机和表驱动测试在 P2–P4 按规则文档落地；当前 P0 不实现具体玩法。

## 5. 不变量

1. `CLOSED` 是房间终态，任何写操作都不能使其恢复。
2. 有效玩家数 ≤ `max_players`；有效观战数 ≤ `spectator_limit`；玩家座位号在 1..`max_players` 内唯一。
3. 房主始终是 `OWNER` 且占 1 号位；P0 不支持房主转让，房主不能离开，只能解散。
4. 观战者永远没有写权限，且永远不会收到 `PLAYERS` / `USER` 事件。
5. 每次房间变更在同一事务内获得唯一递增 `seq`；事件日志是重连恢复的最终依据。
6. 未通过内容安全检测的文字不写入数据库、不产生事件、不广播。
