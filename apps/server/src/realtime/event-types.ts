export type EventAudience = 'ALL' | 'PLAYERS' | 'USER';

export interface StoredRoomEvent {
  id: string;
  roomId: string;
  seq: number;
  type: string;
  audience: EventAudience;
  userId: string | null;
  data: unknown;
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

export function toEventEnvelope(event: StoredRoomEvent): RoomEventEnvelope {
  return {
    v: 1,
    roomId: event.roomId,
    seq: event.seq,
    type: event.type,
    audience: event.audience,
    ts: event.createdAt,
    data: event.data,
  };
}

export interface AccessRevokedControl {
  type: 'access.revoked';
  userId: string;
  roomId: string;
  reason: string;
}

export type UserControl = AccessRevokedControl;

export type BusMessage =
  | { kind: 'room.event'; event: StoredRoomEvent }
  | { kind: 'user.control'; control: UserControl };

export interface RealtimePort {
  publishEvents(events: StoredRoomEvent[]): Promise<void>;
  revokeAccess(userId: string, roomId: string, reason: string): Promise<void>;
}

export const NOOP_REALTIME: RealtimePort = {
  async publishEvents() {},
  async revokeAccess() {},
};
