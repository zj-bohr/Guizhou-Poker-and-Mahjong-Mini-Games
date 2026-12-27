export type MemberRole = 'OWNER' | 'PLAYER' | 'SPECTATOR';
export type RoomStatus = 'WAITING' | 'PLAYING' | 'SETTLED' | 'CLOSED';
export type WsRole = 'player' | 'spectator';
export type EventAudience = 'ALL' | 'PLAYERS' | 'USER';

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

export interface RoomMemberView {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
  role: 'OWNER' | 'PLAYER';
  seatNo: number;
  isReady: boolean;
  joinedAt: string;
}

export interface RoomSpectatorView {
  userId: string;
  nickname: string;
  avatarUrl: string | null;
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

export interface MessageView {
  id: string;
  seq: number;
  kind: 'TEXT' | 'SYSTEM';
  sender: { userId: string; nickname: string } | null;
  content: string;
  createdAt: string;
}

export interface RoomEventEnvelope {
  v: 1;
  roomId: string;
  seq: number;
  type: string;
  audience: EventAudience;
  ts: string;
  data: unknown;
}

export interface ErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export type ServerFrame =
  | { type: 'hello'; roomId: string; role: WsRole; serverTime: string }
  | { type: 'room.snapshot'; snapshot: RoomView }
  | { type: 'event'; event: RoomEventEnvelope }
  | { type: 'sync.complete'; seq: number }
  | { type: 'pong'; nonce?: string }
  | { type: 'error'; error: ErrorPayload }
  | { type: 'access.revoked'; roomId: string; reason: string };

export type ClientFrame =
  | { type: 'auth'; token: string; roomId: string; role: WsRole; afterSeq?: number }
  | { type: 'ping'; nonce?: string }
  | { type: 'sync'; afterSeq: number };

export interface PublicUser {
  id: string;
  nickname: string;
  avatarUrl: string | null;
}

export interface AuthResult {
  token: string;
  expiresIn: number;
  user: PublicUser;
}

export interface MessagePage {
  messages: MessageView[];
  nextBeforeSeq: number | null;
}

export interface SpectatorListResult {
  spectators: RoomSpectatorView[];
  count: number;
  limit: number;
  allowed: boolean;
}
