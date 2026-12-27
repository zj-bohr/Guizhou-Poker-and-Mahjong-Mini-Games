export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export const Errors = {
  unauthenticated(message = '请先登录'): AppError {
    return new AppError(401, 'UNAUTHENTICATED', message);
  },
  forbidden(message = '没有权限执行该操作'): AppError {
    return new AppError(403, 'FORBIDDEN', message);
  },
  spectatorReadOnly(): AppError {
    return new AppError(403, 'SPECTATOR_READ_ONLY', '观战者仅可查看，不能执行该操作');
  },
  notFound(code = 'NOT_FOUND', message = '资源不存在'): AppError {
    return new AppError(404, code, message);
  },
  roomNotFound(): AppError {
    return new AppError(404, 'ROOM_NOT_FOUND', '房间不存在或已关闭');
  },
  roomClosed(): AppError {
    return new AppError(410, 'ROOM_CLOSED', '房间已关闭');
  },
  roomFull(): AppError {
    return new AppError(409, 'ROOM_FULL', '房间玩家席位已满');
  },
  roomInProgress(): AppError {
    return new AppError(409, 'ROOM_IN_PROGRESS', '对局进行中，暂不能以玩家身份加入');
  },
  roomNotWaiting(): AppError {
    return new AppError(409, 'ROOM_NOT_WAITING', '房间当前状态不支持该操作');
  },
  spectatorDisabled(): AppError {
    return new AppError(403, 'SPECTATING_DISABLED', '房主暂未开放观战');
  },
  spectatorFull(): AppError {
    return new AppError(409, 'SPECTATOR_FULL', '观战人数已满');
  },
  alreadyMember(message = '你已以其他身份在该房间，请先离开后再切换身份'): AppError {
    return new AppError(409, 'ALREADY_MEMBER', message);
  },
  ownerCannotLeave(): AppError {
    return new AppError(409, 'OWNER_CANNOT_LEAVE', '房主不能直接退出，请解散房间');
  },
  cannotLeaveDuringGame(): AppError {
    return new AppError(409, 'CANNOT_LEAVE_DURING_GAME', '对局进行中，玩家暂不能离开');
  },
  spectatorLimitBelowCurrent(current: number): AppError {
    return new AppError(422, 'SPECTATOR_LIMIT_BELOW_CURRENT', `观战上限不能低于当前观战人数（${current} 人）`, {
      current,
    });
  },
  contentRejected(message = '消息未通过内容安全检测，请修改后重试'): AppError {
    return new AppError(422, 'CONTENT_REJECTED', message);
  },
  moderationUnavailable(): AppError {
    return new AppError(503, 'MODERATION_UNAVAILABLE', '内容安全服务暂不可用，请稍后重试');
  },
  rateLimited(retryAfterSeconds: number): AppError {
    return new AppError(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试', { retryAfterSeconds });
  },
  validation(message = '请求参数不正确', details?: unknown): AppError {
    return new AppError(400, 'VALIDATION_ERROR', message, details);
  },
};
