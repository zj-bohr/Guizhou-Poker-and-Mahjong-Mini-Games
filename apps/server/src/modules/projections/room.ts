import { capabilitiesFor, type MemberRole, type RoomCapabilities } from '../../domain/permissions';
import type { RoomStatus } from '../../domain/room-state';

export interface PublicUserView {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
}

export interface RoomMemberView extends PublicUserView {
  role: 'OWNER' | 'PLAYER';
  seatNo: number;
  isReady: boolean;
  joinedAt: string;
}

export interface RoomSpectatorView extends PublicUserView {
  joinedAt: string;
}

export interface RoomViewer {
  userId: string;
  role: MemberRole;
  seatNo: number | null;
}

export interface RoomView {
  id: string;
  code: string;
  status: RoomStatus;
  ownerId: string;
  maxPlayers: number;
  allowSpectators: boolean;
  spectatorLimit: number;
  eventSeq: number;
  lastActivityAt: string;
  createdAt: string;
  viewer: RoomViewer;
  capabilities: RoomCapabilities;
  members: RoomMemberView[];
  spectators: RoomSpectatorView[];
  spectatorCount: number;
}

export interface SnapshotRoomRow {
  id: string;
  code: string;
  status: RoomStatus;
  ownerId: string;
  maxPlayers: number;
  allowSpectators: boolean;
  spectatorLimit: number;
  eventSeq: number;
  lastActivityAt: Date;
  createdAt: Date;
}

export interface SnapshotMemberRow {
  role: MemberRole;
  seatNo: number | null;
  isReady: boolean;
  joinedAt: Date;
  user: {
    id: string;
    nickname: string;
    avatarUrl: string | null;
  };
}

export interface MemberEventView {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
  role: MemberRole;
  seatNo: number | null;
  isReady: boolean;
  joinedAt: string;
}

function toMemberEventView(row: SnapshotMemberRow): MemberEventView {
  return {
    userId: row.user.id,
    nickname: row.user.nickname,
    avatarUrl: row.user.avatarUrl,
    role: row.role,
    seatNo: row.seatNo,
    isReady: row.isReady,
    joinedAt: row.joinedAt.toISOString(),
  };
}

export function toMemberJoinedData(row: SnapshotMemberRow): { member: MemberEventView } {
  return { member: toMemberEventView(row) };
}

/**
 * 房间快照唯一出口：白名单构造，不 spread 数据库行，避免把 openid、审计字段等内部信息带给客户端。
 * 观战者 capabilities 仅保留查看与离开能力（canLeave 为 true，其余均为 false）。
 */
export function toRoomSnapshot(
  room: SnapshotRoomRow,
  activeMembers: SnapshotMemberRow[],
  viewerId: string,
): RoomView | null {
  const viewerRow = activeMembers.find((member) => member.user.id === viewerId);
  if (!viewerRow) return null;

  const members: RoomMemberView[] = activeMembers
    .filter((member) => member.role !== 'SPECTATOR' && member.seatNo !== null)
    .sort((a, b) => {
      const seatDiff = (a.seatNo ?? 0) - (b.seatNo ?? 0);
      return seatDiff !== 0 ? seatDiff : a.joinedAt.getTime() - b.joinedAt.getTime();
    })
    .map((member) => ({
      userId: member.user.id,
      nickname: member.user.nickname,
      avatarUrl: member.user.avatarUrl,
      role: member.role === 'OWNER' ? 'OWNER' : 'PLAYER',
      seatNo: member.seatNo as number,
      isReady: member.isReady,
      joinedAt: member.joinedAt.toISOString(),
    }));

  const spectators: RoomSpectatorView[] = activeMembers
    .filter((member) => member.role === 'SPECTATOR')
    .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())
    .map((member) => ({
      userId: member.user.id,
      nickname: member.user.nickname,
      avatarUrl: member.user.avatarUrl,
      joinedAt: member.joinedAt.toISOString(),
    }));

  const capabilities = capabilitiesFor(viewerRow.role);
  if (viewerRow.role === 'SPECTATOR') {
    // 观战者只能查看与离开，即使后续 capabilitiesFor 扩展也必须保持只读。
    capabilities.canSendText = false;
    capabilities.canManageRoom = false;
    capabilities.canCloseRoom = false;
    capabilities.canShare = false;
    capabilities.canVote = false;
    capabilities.canStartGame = false;
    capabilities.canSendVoice = false;
    capabilities.canApproveVote = false;
    capabilities.canLeave = true;
  }

  return {
    id: room.id,
    code: room.code,
    status: room.status,
    ownerId: room.ownerId,
    maxPlayers: room.maxPlayers,
    allowSpectators: room.allowSpectators,
    spectatorLimit: room.spectatorLimit,
    eventSeq: room.eventSeq,
    lastActivityAt: room.lastActivityAt.toISOString(),
    createdAt: room.createdAt.toISOString(),
    viewer: {
      userId: viewerRow.user.id,
      role: viewerRow.role,
      seatNo: viewerRow.seatNo,
    },
    capabilities,
    members,
    spectators,
    spectatorCount: spectators.length,
  };
}
