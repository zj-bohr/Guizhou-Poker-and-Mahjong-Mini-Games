import { Errors } from '../errors';

const CLIENT_MSG_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function hasDisallowedControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (code === 0x0a) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function normalizeMessageContent(raw: string, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw Errors.validation('消息内容格式不正确');
  }
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (normalized.length === 0) {
    throw new AppMessageError('EMPTY_MESSAGE', '消息内容不能为空');
  }
  if (hasDisallowedControlChar(normalized)) {
    throw new AppMessageError('INVALID_MESSAGE_CONTENT', '消息内容包含不支持的控制字符');
  }
  if (Array.from(normalized).length > maxLength) {
    throw new AppMessageError('MESSAGE_TOO_LONG', `消息内容不能超过 ${maxLength} 个字`);
  }
  return normalized;
}

export function normalizeClientMsgId(raw: string): string {
  if (typeof raw !== 'string' || !CLIENT_MSG_ID_PATTERN.test(raw)) {
    throw Errors.validation('clientMsgId 格式不正确');
  }
  return raw;
}

export class AppMessageError extends Error {
  constructor(
    readonly code: 'EMPTY_MESSAGE' | 'INVALID_MESSAGE_CONTENT' | 'MESSAGE_TOO_LONG',
    message: string,
  ) {
    super(message);
    this.name = 'AppMessageError';
  }
}
