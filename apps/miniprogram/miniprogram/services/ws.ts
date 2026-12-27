import { getEnvConfig } from '../config/env';
import type { ClientFrame, ServerFrame, WsRole } from '../types/protocol';
import { nextReconnectDelay } from '../utils/backoff';

export type WsStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface RoomSocketOptions {
  roomId: string;
  role: WsRole;
  token: string;
  getAfterSeq: () => number | undefined;
  onFrame: (frame: ServerFrame) => void;
  onStatus: (status: WsStatus) => void;
}

const PING_INTERVAL_MS = 20_000;
const PONG_TIMEOUT_MS = 60_000;
const POLICY_CLOSE_CODES = [4401, 4403, 4404, 4000];

export class RoomSocket {
  private socket: WechatMiniprogram.SocketTask | null = null;
  private connecting = false;
  private stopped = false;
  private noReconnect = false;
  private authenticated = false;
  private attempt = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPongAt = 0;

  constructor(private readonly options: RoomSocketOptions) {}

  start(): void {
    if (this.socket || this.connecting) return;
    this.stopped = false;
    this.noReconnect = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.noReconnect = true;
    this.connecting = false;
    this.authenticated = false;
    this.clearTimers();
    const task = this.socket;
    this.socket = null;
    if (task) {
      try {
        task.close({ code: 1000, reason: 'client stop' });
      } catch {
        // 忽略关闭异常。
      }
    }
    this.emitStatus('closed');
  }

  /** 小程序回到前台时调用：如果连接已断开且未在重连计时中，立即重连。 */
  ensureConnected(): void {
    if (this.stopped || this.noReconnect) return;
    if (this.socket || this.connecting) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.connect();
  }

  isConnected(): boolean {
    return this.authenticated && this.socket !== null;
  }

  send(frame: ClientFrame): boolean {
    if (!this.authenticated || !this.socket) return false;
    try {
      this.socket.send({ data: JSON.stringify(frame) });
      return true;
    } catch {
      return false;
    }
  }

  sync(afterSeq: number): boolean {
    return this.send({ type: 'sync', afterSeq });
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.noReconnect || this.socket || this.connecting) return;
    this.connecting = true;
    this.emitStatus(this.attempt > 0 ? 'reconnecting' : 'connecting');

    const env = getEnvConfig();
    try {
      let task: WechatMiniprogram.SocketTask;
      if (env.useCloudContainer) {
        // 微信云托管私有协议：无需配置 socket 合法域名。
        const result = await wx.cloud.connectContainer({
          config: { env: env.cloudEnvId },
          service: env.cloudServiceName,
          path: '/ws',
        });
        task = result.socketTask;
      } else {
        task = wx.connectSocket({ url: env.wsBaseUrl });
      }
      this.connecting = false;
      if (this.stopped || this.noReconnect || this.socket) {
        try {
          task.close({ code: 1000, reason: 'client stop' });
        } catch {
          // 忽略关闭异常。
        }
        return;
      }
      this.attachTask(task);
    } catch {
      this.connecting = false;
      if (this.stopped || this.noReconnect) return;
      this.emitStatus('reconnecting');
      this.scheduleReconnect();
    }
  }

  private attachTask(task: WechatMiniprogram.SocketTask): void {
    this.socket = task;

    task.onOpen(() => {
      if (this.socket !== task || this.stopped || this.noReconnect) return;
      this.sendAuth(task);
    });
    task.onMessage((result) => {
      if (this.socket !== task) return;
      this.handleMessage(result.data);
    });
    task.onClose((result) => {
      if (this.socket !== task) return;
      this.handleDisconnect(result.code, result.reason);
    });
    task.onError(() => {
      if (this.socket !== task) return;
      this.handleDisconnect();
    });
  }

  private sendAuth(task: WechatMiniprogram.SocketTask): void {
    const afterSeq = this.options.getAfterSeq();
    const frame: ClientFrame = {
      type: 'auth',
      token: this.options.token,
      roomId: this.options.roomId,
      role: this.options.role,
      ...(typeof afterSeq === 'number' && afterSeq > 0 ? { afterSeq } : {}),
    };
    try {
      task.send({ data: JSON.stringify(frame) });
    } catch {
      this.handleDisconnect();
    }
  }

  private handleMessage(raw: string | ArrayBuffer): void {
    if (typeof raw !== 'string') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const type = (parsed as { type?: unknown }).type;
    if (typeof type !== 'string') return;
    const frame = parsed as ServerFrame;

    if (frame.type === 'hello') {
      this.authenticated = true;
      this.attempt = 0;
      this.lastPongAt = Date.now();
      this.startPing();
      this.emitStatus('connected');
    } else if (frame.type === 'pong') {
      this.lastPongAt = Date.now();
    } else if (frame.type === 'access.revoked') {
      this.noReconnect = true;
    }

    this.options.onFrame(frame);
  }

  private handleDisconnect(code?: number, _reason?: string): void {
    this.socket = null;
    this.connecting = false;
    this.authenticated = false;
    this.clearPing();
    if (this.stopped) return;

    if (this.noReconnect || (typeof code === 'number' && POLICY_CLOSE_CODES.includes(code))) {
      this.noReconnect = true;
      this.emitStatus('closed');
      return;
    }

    this.emitStatus('reconnecting');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.noReconnect || this.reconnectTimer) return;
    const delay = nextReconnectDelay(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && !this.noReconnect) void this.connect();
    }, delay);
  }

  private startPing(): void {
    this.clearPing();
    this.pingTimer = setInterval(() => {
      if (!this.authenticated) return;
      if (Date.now() - this.lastPongAt > PONG_TIMEOUT_MS) {
        const task = this.socket;
        if (task) {
          try {
            task.close({ code: 3001, reason: 'heartbeat timeout' });
          } catch {
            // onClose/onError 会触发重连。
          }
        }
        return;
      }
      this.send({ type: 'ping', nonce: String(Date.now()) });
    }, PING_INTERVAL_MS);
  }

  private clearPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private emitStatus(status: WsStatus): void {
    this.options.onStatus(status);
  }
}
