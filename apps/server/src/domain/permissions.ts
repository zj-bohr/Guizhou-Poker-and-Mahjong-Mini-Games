export type MemberRole = 'OWNER' | 'PLAYER' | 'SPECTATOR';
export type WsRole = 'player' | 'spectator';

export interface RoomCapabilities {
  canSendText: boolean;
  canManageRoom: boolean;
  canCloseRoom: boolean;
  canLeave: boolean;
  canShare: boolean;
  canVote: boolean;
  canStartGame: boolean;
  canSendVoice: boolean;
  canApproveVote: boolean;
}

export function isPlayerRole(role: MemberRole): boolean {
  return role === 'OWNER' || role === 'PLAYER';
}

export function canSendText(role: MemberRole): boolean {
  return isPlayerRole(role);
}

export function canManageRoom(role: MemberRole): boolean {
  return role === 'OWNER';
}

export function canLeave(role: MemberRole): boolean {
  return role !== 'OWNER';
}

export function canShare(role: MemberRole): boolean {
  return isPlayerRole(role);
}

export function wsRoleFor(role: MemberRole): WsRole {
  return role === 'SPECTATOR' ? 'spectator' : 'player';
}

export function roleMatchesWsRole(role: MemberRole, wsRole: WsRole): boolean {
  return wsRoleFor(role) === wsRole;
}

export function capabilitiesFor(role: MemberRole): RoomCapabilities {
  return {
    canSendText: canSendText(role),
    canManageRoom: canManageRoom(role),
    canCloseRoom: canManageRoom(role),
    canLeave: canLeave(role),
    canShare: canShare(role),
    // 以下能力在 P0 一律关闭，后续里程碑由服务端按规则开启。
    canVote: false,
    canStartGame: false,
    canSendVoice: false,
    canApproveVote: false,
  };
}
